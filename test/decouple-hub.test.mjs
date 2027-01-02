import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createIdentity, listenBridge, matchToken } from '../desktop/bridge.mjs';
import { registerNativeMcp } from '../desktop/native-mcp.mjs';
import { Scheduler } from '../desktop/scheduler.mjs';
import { Store } from '../desktop/store.mjs';
import { ProgressHub } from '../server/hub.mjs';
import { createPreviewStore } from '../server/preview-builder.mjs';
import { startHttpServer } from '../server/http.mjs';
import { createTrioDockService } from '../server/service.mjs';

test('ProgressHub tracks checkins, task claims, file conflicts, progress reports, handoffs, and staleness', t => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  let notifications = 0;
  const hub = new ProgressHub(store, { changed: () => { notifications += 1; } });

  const codex = hub.checkin({ agent: 'codex' }, {
    agentId: 'codex-1',
    name: 'Codex Backend',
    role: 'backend',
    workspace: 'D:\\Myscript\\TrioDock',
    currentAction: 'Initializing server',
  });
  assert.equal(codex.status, 'working');

  const first = hub.claimTask({ agent: 'codex' }, {
    agentId: 'codex-1',
    title: 'Refactor HTTP layer',
    workspace: 'D:\\Myscript\\TrioDock',
    targetFiles: ['server/http.mjs', 'server/service.mjs'],
    currentAction: 'Splitting routes',
  });
  assert.equal(first.conflicts.length, 0);

  const second = hub.claimTask({ agent: 'antigravity' }, {
    agentId: 'agy-1',
    title: 'Audit HTTP security',
    workspace: 'D:\\Myscript\\TrioDock',
    targetFiles: ['server\\http.mjs'],
    currentAction: 'Checking CORS',
  });
  assert.equal(second.conflicts.length, 1);
  assert.equal(second.conflicts[0].taskId, first.task.id);
  assert.deepEqual(second.conflicts[0].files, ['server/http.mjs']);

  const reported = hub.reportProgress({ agent: 'codex' }, {
    taskId: first.task.id,
    agentId: 'codex-1',
    action: 'Added SSE keepalive',
    progress: 65,
    artifacts: ['server/http.mjs'],
  });
  assert.equal(reported.task.progress, 65);
  assert.deepEqual(reported.task.artifacts, ['server/http.mjs']);

  const handedOff = hub.finishTask({ agent: 'codex' }, {
    taskId: first.task.id,
    agentId: 'codex-1',
    status: 'handoff',
    summary: 'HTTP ready for UI integration',
    handoffTo: 'antigravity',
  });
  assert.equal(handedOff.task.status, 'handoff');
  assert.equal(handedOff.task.handoffTo, 'antigravity');

  const done = hub.finishTask({ agent: 'antigravity' }, {
    taskId: second.task.id,
    agentId: 'agy-1',
    status: 'done',
    summary: 'Security audit passed',
  });
  assert.equal(done.task.status, 'done');
  assert.equal(done.task.progress, 100);

  // Simulate stale heartbeat > 31 minutes ago
  const oldIso = new Date(Date.now() - 31 * 60_000).toISOString();
  store.db.prepare('UPDATE hub_agents SET last_seen_at = ?, status = ? WHERE id = ?').run(oldIso, 'working', 'codex-1');
  const snap = hub.snapshot();
  const staleCodex = snap.agents.find(a => a.id === 'codex-1');
  assert.equal(staleCodex.status, 'offline');
  assert.equal(staleCodex.stale, true);

  const cleared = hub.clearOfflineAgents();
  assert.equal(cleared.removed, 1);
  assert.ok(notifications >= 6);
});

test('HTTP server decouples web API, preview sandbox, auth, origin protection, and Hub REST routes', async t => {
  const store = new Store(':memory:');
  const distDir = await mkdtemp(join(tmpdir(), 'triodock-web-dist-'));
  t.after(async () => {
    store.db.close();
    await rm(distDir, { recursive: true, force: true });
  });
  await writeFile(join(distDir, 'index.html'), '<!doctype html><title>TrioDock Web</title>');

  const events = new EventEmitter();
  const hub = new ProgressHub(store, { changed: () => events.emit('changed') });
  const preview = createPreviewStore({
    scheme: 'http',
    baseUrl: '',
    distDir: new URL('./', pathToFileURL(distDir).href + '/'),
  });
  const token = 'a'.repeat(64);
  const service = {
    events,
    hub,
    getOrCreateWebToken: () => token,
    async invoke(action, ...args) {
      if (action === 'snapshot') return { hub: hub.snapshot(), mode: 'server' };
      if (action === 'hubCreateTask') return hub.createTask(args[0]);
      if (action === 'hubSnapshot') return hub.snapshot(args[0]);
      throw new Error(`unexpected action: ${action}`);
    },
  };

  const server = await startHttpServer({ service, preview, distDir, host: '127.0.0.1', port: 0, token });
  t.after(() => server.close());

  // Health endpoint is public
  const health = await fetch(`${server.url}/api/health`).then(r => r.json());
  assert.equal(health.ok, true);

  // Unauthenticated API call is rejected
  const unauth = await fetch(`${server.url}/api/invoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'snapshot', args: [] }),
  });
  assert.equal(unauth.status, 401);

  // Cross-origin request is rejected
  const badOrigin = await fetch(`${server.url}/api/health`, {
    headers: { Origin: 'https://evil.example.com' },
  });
  assert.equal(badOrigin.status, 403);

  // Query token exchanges into HttpOnly cookie
  const landing = await fetch(`${server.url}/?token=${token}`, { redirect: 'manual' });
  assert.equal(landing.status, 302);
  const cookie = landing.headers.get('set-cookie');
  assert.ok(cookie?.includes('HttpOnly'));
  const cookieHeader = cookie.split(';')[0];

  // Invoke creates hub task and snapshot sees it
  const createRes = await fetch(`${server.url}/api/invoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
    body: JSON.stringify({ action: 'hubCreateTask', args: [{ title: 'Web board task', priority: 'high' }] }),
  }).then(r => r.json());
  assert.equal(createRes.value.title, 'Web board task');

  const hubRes = await fetch(`${server.url}/api/hub`, {
    headers: { Authorization: `Bearer ${token}` },
  }).then(r => r.json());
  assert.equal(hubRes.value.tasks.length, 1);

  // Direct Hub REST check-in ignores spoofed client identity and forces principal = 'user'
  const checkinRes = await fetch(`${server.url}/api/hub/agent_checkin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-triodock-token': token },
    body: JSON.stringify({ client: 'claude', name: 'Claude Desktop', currentAction: 'Reviewing PR' }),
  }).then(r => r.json());
  assert.equal(checkinRes.value.client, 'user');

  // Query-string token is rejected on /api/events
  const badEvents = await fetch(`${server.url}/api/events?token=${token}`);
  assert.equal(badEvents.status, 401);

  // Preview endpoint renders sandboxed HTML with CSP
  const previewRes = await fetch(`${server.url}/api/invoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action: 'preview', args: ['html', '<p>Hello Preview</p>'] }),
  }).then(r => r.json());
  assert.match(previewRes.value, /^\/preview\//);
  const rendered = await fetch(`${server.url}${previewRes.value}`);
  assert.equal(rendered.status, 200);
  assert.match(rendered.headers.get('content-security-policy') || '', /sandbox allow-scripts/);
  assert.match(await rendered.text(), /Hello Preview/);

  await fetch(`${server.url}/api/invoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action: 'releasePreview', args: [previewRes.value] }),
  });
  const gone = await fetch(`${server.url}${previewRes.value}`);
  assert.equal(gone.status, 404);

  // Static index.html works
  const indexHtml = await fetch(`${server.url}/`).then(r => r.text());
  assert.match(indexHtml, /TrioDock Web/);
});

test('MCP stdio tools can check in, claim tasks, report progress, and hand off via ProgressHub', async t => {
  const store = new Store(':memory:');
  const hub = new ProgressHub(store, { changed() {} });
  const scheduler = new Scheduler(store, {
    hub, changed() {}, commands: () => ({}), taskMcp() {}, releaseMcp() {}, claudeKey: () => '',
  });
  const token = createIdentity();
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\triodock-hub-test-${randomUUID()}` : join(tmpdir(), `${randomUUID()}.sock`);
  const stop = await listenBridge(pipe, received => matchToken(token, received) && { agent: 'codex' }, (...args) => scheduler.dispatch(...args));
  const client = new Client({ name: 'triodock-hub-test', version: '1.0.0' });
  t.after(async () => {
    await client.close();
    stop();
    store.db.close();
  });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../desktop/mcp.mjs', import.meta.url))],
    env: { TRIODOCK_PIPE: pipe, TRIODOCK_MCP_TOKEN: token, TRIODOCK_MCP_AGENT: 'codex' },
  }));

  const call = async (name, args) => {
    const res = await client.callTool({ name, arguments: args });
    assert.ok(!res.isError, res.content?.[0]?.text);
    return JSON.parse(res.content[0].text);
  };

  const agent = await call('agent_checkin', { agentId: 'codex-e2e', name: 'Codex E2E', role: '后端', workspace: 'D:\\demo', currentAction: '准备开工' });
  assert.equal(agent.id, 'codex-e2e');

  const claimed = await call('claim_task', { agentId: 'codex-e2e', title: '实现登录接口', workspace: 'D:\\demo', targetFiles: ['src/auth.ts'] });
  assert.equal(claimed.task.status, 'in_progress');
  assert.deepEqual(claimed.conflicts, []);

  const progress = await call('report_progress', { taskId: claimed.task.id, agentId: 'codex-e2e', action: '编写 JWT 中间件', progress: 80 });
  assert.equal(progress.task.progress, 80);

  const list = await call('list_hub_tasks', { workspace: 'D:\\demo' });
  assert.equal(list.tasks.length, 1);
  assert.equal(list.agents.length, 1);

  const finished = await call('finish_task', { taskId: claimed.task.id, agentId: 'codex-e2e', status: 'handoff', summary: '接口完成，请补测试', handoffTo: 'antigravity' });
  assert.equal(finished.task.status, 'handoff');
  assert.equal(finished.task.handoffTo, 'antigravity');
  assert.match(client.getInstructions() || '', /agent_checkin/);
});

test('registerNativeMcp auto-configures Claude Code CLI and auto-refreshes stale TrioDock entries', async t => {
  const home = await mkdtemp(join(tmpdir(), 'triodock-auto-mcp-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(home, '.codex'), { recursive: true });
  await mkdir(join(home, '.gemini', 'config'), { recursive: true });

  const claudeCodeFile = join(home, '.claude.json');
  const codexFile = join(home, '.codex', 'config.toml');
  const agyFile = join(home, '.gemini', 'config', 'mcp_config.json');

  await writeFile(claudeCodeFile, JSON.stringify({ mcpServers: { keenable: { command: 'keep-me' } } }, null, 2));
  await writeFile(codexFile, [
    '# keep comment',
    '[mcp_servers.other]',
    'command = "keep"',
    '',
    '[mcp_servers.triodock]',
    'command = "D:\\\\Old\\\\electron.exe"',
    'args = ["D:\\\\Old\\\\desktop\\\\mcp.mjs"]',
    '',
    '[mcp_servers.triodock.env]',
    'TRIODOCK_PIPE = "\\\\\\\\.\\\\pipe\\\\triodock-old"',
    'TRIODOCK_MCP_TOKEN = "old-token"',
    'TRIODOCK_MCP_AGENT = "codex"',
    '',
    '[projects."demo"]',
    'trust_level = "trusted"',
    '',
  ].join('\n'));
  await writeFile(agyFile, JSON.stringify({ mcpServers: { triodock: { command: 'foreign-tool' } } }, null, 2));

  const newConfig = agent => ({
    command: 'D:\\New\\electron.exe',
    args: ['D:\\New\\desktop\\mcp.mjs'],
    env: { TRIODOCK_PIPE: '\\\\.\\pipe\\triodock-new', TRIODOCK_MCP_TOKEN: 'new-' + agent, TRIODOCK_MCP_AGENT: agent },
  });

  const result = await registerNativeMcp({
    home,
    appData: join(home, 'Roaming'),
    localAppData: join(home, 'Local'),
    installed: { claude: false, claudeCode: true, codex: true, antigravity: true },
    config: newConfig,
  });

  assert.deepEqual(result, { claude: 'unavailable', claudeCode: 'added', codex: 'updated', antigravity: 'conflict' });

  const claudeJson = JSON.parse(await readFile(claudeCodeFile, 'utf8'));
  assert.deepEqual(claudeJson.mcpServers.keenable, { command: 'keep-me' });
  assert.deepEqual(claudeJson.mcpServers.triodock, newConfig('claude'));

  const codexText = await readFile(codexFile, 'utf8');
  assert.match(codexText, /# keep comment/);
  assert.match(codexText, /\[mcp_servers\.other\]/);
  assert.match(codexText, /\[projects\."demo"\]/);
  assert.match(codexText, /D:\\\\New\\\\electron\.exe/);
  assert.doesNotMatch(codexText, /triodock-old/);
  assert.match(codexText, /triodock-new/);

  const agyJson = JSON.parse(await readFile(agyFile, 'utf8'));
  assert.deepEqual(agyJson.mcpServers.triodock, { command: 'foreign-tool' });
});

test('listWorkspaceFiles uses BFS so root and shallow files are found even behind deep folders', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'triodock-bfs-')));
  const dataDir = await mkdtemp(join(tmpdir(), 'triodock-bfs-data-'));
  const tempDir = await mkdtemp(join(tmpdir(), 'triodock-bfs-tmp-'));
  const wsDir = join(root, 'repo');
  await mkdir(join(wsDir, 'a-deep', 'l1', 'l2', 'l3', 'l4'), { recursive: true });
  await mkdir(join(wsDir, 'src'), { recursive: true });
  await writeFile(join(wsDir, 'README.md'), 'hi');
  await writeFile(join(wsDir, '.DS_Store'), '');
  await writeFile(join(wsDir, 'Thumbs.db'), '');
  await writeFile(join(wsDir, 'src', 'index.js'), 'export const x = 1;');
  for (let i = 0; i < 40; i++) {
    await writeFile(join(wsDir, 'a-deep', 'l1', 'l2', 'l3', 'l4', `f${String(i).padStart(2, '0')}.txt`), 'x');
  }
  const service = createTrioDockService({
    dataDir,
    tempDir,
    autoDiscover: false,
    env: { ...process.env, TRIODOCK_NATIVE_HISTORY_HOME: join(root, 'empty-home') },
    platform: { pickDirectory: async () => wsDir },
  });
  await service.start();
  t.after(async () => {
    await service.stop();
    await rm(root, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
    await rm(tempDir, { recursive: true, force: true });
  });
  const ws = await service.invoke('pickWorkspace', 'codebuddy');
  const files = await service.invoke('listWorkspaceFiles', ws.id, '');
  const paths = files.map(f => f.path);
  assert.ok(paths.includes('README.md'), `expected README.md in ${paths.join(', ')}`);
  assert.ok(paths.includes('src/index.js'), `expected src/index.js in ${paths.join(', ')}`);
  assert.ok(!paths.includes('.DS_Store'));
  assert.ok(!paths.includes('Thumbs.db'));
  assert.ok(paths.indexOf('README.md') < paths.indexOf('a-deep/l1/l2/l3/l4/f00.txt'));
});

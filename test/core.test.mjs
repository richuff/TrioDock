import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createIdentity, listenBridge, matchToken } from '../desktop/bridge.mjs';
import { codexEnvironment } from '../desktop/codex-profile.mjs';
import { findExecutors, openClaudeDraft } from '../desktop/discovery.mjs';
import { registerNativeMcp } from '../desktop/native-mcp.mjs';
import { Scheduler } from '../desktop/scheduler.mjs';
import { Store } from '../desktop/store.mjs';

test('Codex execution requires a private profile and does not inherit the desktop database or auth', () => {
  const profile = join(tmpdir(), 'triodock-runner');
  const inherited = { CODEX_HOME: join(tmpdir(), 'official-client'), CODEX_SQLITE_HOME: join(tmpdir(), 'official-database'),
    CODEX_THREAD_ID: 'other-client-thread', OPENAI_API_KEY: 'other-client-token', PATH: 'system-path' };
  assert.throws(() => codexEnvironment(undefined, inherited), /未配置/);
  assert.throws(() => codexEnvironment(inherited.CODEX_HOME, inherited), /独立/);
  assert.deepEqual(codexEnvironment(profile, inherited), { CODEX_HOME: profile, CODEX_SQLITE_HOME: profile, PATH: 'system-path' });
});

test('Windows discovery finds registered paths and bundled Codex, and prefers a valid manual choice', { skip: process.platform !== 'win32' }, async () => {
  const root = tmpdir();
  const bin = join(root, 'user PATH');
  const bundle = join(root, 'Appx', 'codex.exe');
  const custom = join(root, 'custom', 'claude.exe');
  const installed = new Set([bundle, custom, join(bin, 'agy.exe'), join(bin, 'claude.exe')]);
  const entries = await findExecutors({ claude: { cli: custom }, codex: { cli: join(root, 'removed', 'codex.exe') } }, {
    paths: [`"${bin}"`], codex: [bundle], desktop: { codex: true, claude: true },
  }, { Path: '' }, path => installed.has(path));
  assert.equal(entries.claude.cli, custom);
  assert.equal(entries.antigravity.cli, join(bin, 'agy.exe'));
  assert.equal(entries.codex.cli, bundle);
  assert.equal(entries.codex.desktop, 'ChatGPT 桌面端');
});

test('native MCP initialization merges each client config, backs up originals and preserves conflicts', async t => {
  const home = await mkdtemp(join(tmpdir(), 'triodock-mcp-config-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const appData = join(home, 'Roaming');
  const localAppData = join(home, 'Local');
  const claudeDirectory = join(localAppData, 'Claude-Data', 'claude_package');
  const agyDirectory = join(home, '.gemini', 'config');
  const codexDirectory = join(home, '.codex');
  await Promise.all([claudeDirectory, agyDirectory, codexDirectory].map(folder => mkdir(folder, { recursive: true })));
  const claude = join(claudeDirectory, 'claude_desktop_config.json');
  const antigravity = join(agyDirectory, 'mcp_config.json');
  const codex = join(codexDirectory, 'config.toml');
  const originalJson = JSON.stringify({ setting: true, mcpServers: { other: { command: 'existing' } } });
  const conflictingJson = JSON.stringify({ mcpServers: { triodock: { command: 'another-bridge' } } });
  const originalToml = '# Preserve the comment\n["mcp_servers".other]\ncommand = "existing"\n';
  await Promise.all([writeFile(claude, originalJson), writeFile(antigravity, conflictingJson), writeFile(codex, originalToml)]);
  const config = agent => ({ command: process.execPath, args: ['server.mjs'], env: {
    TRIODOCK_PIPE: 'test-pipe', TRIODOCK_MCP_TOKEN: 'test-' + agent, TRIODOCK_MCP_AGENT: agent,
  } });
  const options = { home, appData, localAppData, appId: 'Claude_Package!Claude', config,
    installed: { claude: true, codex: true, antigravity: true } };
  assert.deepEqual(await registerNativeMcp(options), { claude: 'added', codex: 'added', antigravity: 'conflict' });
  assert.deepEqual(JSON.parse(await readFile(claude, 'utf8')), { setting: true,
    mcpServers: { other: { command: 'existing' }, triodock: config('claude') } });
  assert.equal(await readFile(claude + '.triodock.bak', 'utf8'), originalJson);
  assert.equal(await readFile(antigravity, 'utf8'), conflictingJson);
  const newToml = await readFile(codex, 'utf8');
  assert.ok(newToml.startsWith(originalToml));
  assert.match(newToml, /TRIODOCK_MCP_AGENT = "codex"/);
  assert.deepEqual(await registerNativeMcp(options), { claude: 'registered', codex: 'registered', antigravity: 'conflict' });
  assert.equal(await readFile(codex, 'utf8'), newToml);
});

test('Claude Desktop drafts use official links and fall back to paste for long or existing chats', async () => {
  let opened, copied;
  const desktop = { open: async url => { opened = new URL(url); }, copy: text => { copied = text; } };
  const prompt = '测试 & 文本\n保留换行';
  assert.equal(await openClaudeDraft(prompt, undefined, desktop, 'win32'), 'prefilled');
  assert.equal(opened.protocol, 'claude:');
  assert.equal(opened.host, 'claude.ai');
  assert.equal(opened.pathname, '/new');
  assert.equal(opened.searchParams.get('q'), prompt);
  assert.equal(copied, undefined);
  const conversationId = randomUUID();
  assert.equal(await openClaudeDraft(prompt, conversationId, desktop, 'win32'), 'copied');
  assert.equal(opened.pathname, '/chat/' + conversationId);
  assert.equal(copied, prompt);
  const long = '长'.repeat(1000);
  assert.equal(await openClaudeDraft(long, undefined, desktop, 'win32'), 'copied');
  assert.equal(opened.pathname, '/new');
  assert.equal(opened.search, '');
  assert.equal(copied, long);
});

function prepare(t) {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const workspaceId = randomUUID();
  store.set('workspaces', [{ id: workspaceId, path: tmpdir(), name: 'triodock-test', shared: ['claude', 'codex'] }]);
  const scheduler = new Scheduler(store, {
    changed() {}, commands: () => ({}), taskMcp() {}, releaseMcp() {}, claudeKey: () => '',
  });
  return { store, workspaceId, scheduler };
}

test('MCP transport enforces project sharing, deduplicates dispatch, and returns manual results', async t => {
  const { store, workspaceId, scheduler } = prepare(t);
  const token = createIdentity();
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\triodock-test-${randomUUID()}` : join(tmpdir(), `${randomUUID()}.sock`);
  const stop = await listenBridge(pipe, received => matchToken(token, received) && { agent: 'codex' }, (...args) => scheduler.dispatch(...args));
  const client = new Client({ name: 'triodock-test', version: '1.0.0' });
  t.after(async () => { await client.close(); stop(); });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL('../desktop/mcp.mjs', import.meta.url))],
    env: { TRIODOCK_PIPE: pipe, TRIODOCK_MCP_TOKEN: token, TRIODOCK_MCP_AGENT: 'codex' },
  }));
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), [
    'agent_checkin', 'browser_click', 'browser_close_tab', 'browser_detach', 'browser_eval',
    'browser_get_text', 'browser_list_tabs', 'browser_navigate', 'browser_new_tab', 'browser_press_key',
    'browser_screenshot', 'browser_scroll', 'browser_snapshot', 'browser_status', 'browser_switch_tab',
    'browser_type', 'cancel_task', 'claim_task',
    'computer_active_context', 'computer_bring_to_front', 'computer_call', 'computer_click',
    'computer_drag', 'computer_get_desktop_state', 'computer_get_window_state', 'computer_hover',
    'computer_launch_app', 'computer_list_apps', 'computer_list_windows', 'computer_press_key',
    'computer_scroll', 'computer_set_value', 'computer_status', 'computer_type_text',
    'delegate_task', 'delegate_to_antigravity',
    'delegate_to_claude', 'delegate_to_codebuddy', 'delegate_to_deepseek', 'delegate_to_opencode', 'finish_task',
    'get_link_open_mode', 'list_hub_tasks', 'list_workspaces', 'open_browser_url',
    'report_progress', 'sidebar_browser_click', 'sidebar_browser_eval', 'sidebar_browser_hover',
    'sidebar_browser_press_key', 'sidebar_browser_screenshot', 'sidebar_browser_scroll',
    'sidebar_browser_snapshot', 'sidebar_browser_type',
    'ssh_exec', 'ssh_health_check', 'ssh_history', 'ssh_list_servers',
    'ssh_session_close', 'ssh_session_start', 'ssh_status', 'ssh_test',
    'task_result', 'task_status',
  ].sort());
  const call = async (name, args) => (await client.callTool({ name, arguments: args })).content[0].text;
  assert.deepEqual(JSON.parse(await call('list_workspaces', {})), [{ id: workspaceId, name: 'triodock-test' }]);
  const request = { agent: 'claude', workspaceId, title: 'Summarize', prompt: 'Summarize a note', requestId: 'repeat' };
  const first = JSON.parse(await call('delegate_task', request));
  assert.equal(first.state, 'manual');
  assert.deepEqual(JSON.parse(await call('delegate_task', request)), first);
  const { agent, ...direct } = request;
  assert.deepEqual(JSON.parse(await call('delegate_to_claude', direct)), first);
  assert.equal(store.jobs().length, 1);
  await assert.rejects(scheduler.dispatch({ agent: 'claude' }, 'task_result', { id: first.id }), /无法访问/);
  scheduler.finishManual(first.id, 'summary');
  assert.equal(JSON.parse(await call('task_result', { id: first.id })).output, 'summary');
  store.set('workspaces', [{ ...scheduler.workspace(workspaceId), shared: [] }]);
  assert.deepEqual(JSON.parse(await call('list_workspaces', {})), []);
  assert.match(await call('task_result', { id: first.id }), /无法访问/);
});

test('delegated writing requires approval on creation and after retry', t => {
  const { store, workspaceId, scheduler } = prepare(t);
  const task = scheduler.submit({ agent: 'codex', workspaceId, title: 'Fix', prompt: 'Fix a bug', write: true }, { agent: 'claude' });
  assert.equal(task.state, 'permission');
  assert.equal(scheduler.workers.size, 0);
  scheduler.approve(task.id, false);
  assert.equal(store.job(task.id).state, 'canceled');
  scheduler.retry(task.id);
  assert.equal(store.job(task.id).state, 'permission');
  assert.equal(scheduler.workers.size, 0);
});

test('in-app Claude tasks require configured execution and do not produce a manual window handoff', t => {
  const { store, workspaceId, scheduler } = prepare(t);
  scheduler.commands = () => ({ claude: 'claude-executable' });
  const task = { agent: 'claude', workspaceId, title: 'Summarize', prompt: 'Summarize a note' };
  assert.throws(() => scheduler.submit(task, undefined, { requireAutomatic: true }), /配置.*执行器/);
  assert.equal(store.jobs().length, 0);
});

test('Codex continuation keeps the thread and worktree and waits for the current Codex worker', t => {
  const { store, workspaceId, scheduler } = prepare(t);
  scheduler.commands = () => ({ codex: 'fixture' });
  const parent = store.create({ agent: 'codex', workspaceId, state: 'done', sessionId: 'thread-offline',
    cwd: 'original-worktree', write: true, isolated: true, baseCommit: 'original-base' });
  scheduler.workers.set('busy', { job: { agent: 'codex', workspaceId: randomUUID() } });
  const followUp = scheduler.continueCodex(parent.id, 'Explain the result');
  assert.equal(followUp.parentId, parent.id);
  assert.equal(followUp.resumeSessionId, parent.sessionId);
  assert.equal(followUp.cwd, parent.cwd);
  assert.equal(followUp.baseCommit, parent.baseCommit);
  assert.equal(followUp.isolated, true);
  assert.equal(store.job(followUp.id).state, 'queued');
  assert.equal(scheduler.workers.size, 1);
});

test('handoff uses the same worktree and records its parent in the same transaction', t => {
  const { store, workspaceId, scheduler } = prepare(t);
  const job = store.create({ workspaceId, agent: 'codex', title: 'Fix', depth: 0, state: 'running', followUp: true, cwd: 'shared-worktree', isolated: true });
  scheduler.finish(job, 'done', 'src/main.js');
  assert.equal(store.job(job.id).state, 'done');
  const child = store.jobs().find(entry => entry.parentId === job.id);
  assert.equal(child.agent, 'antigravity');
  assert.equal(child.cwd, job.cwd);
  assert.match(child.prompt, /src\/main\.js/);
  assert.ok(store.events(job.id).some(event => event.kind === 'handoff'));
});

test('recovered tasks have interrupted status and their stale approvals are cleared', t => {
  const { store } = prepare(t);
  const job = store.create({ state: 'approval', approval: { command: 'git status' } });
  new Scheduler(store, { changed() {} });
  assert.equal(store.job(job.id).state, 'interrupted');
  assert.equal(store.job(job.id).approval, null);
});

test('disabled delegation routes apply to MCP and inline handoffs', t => {
  const {store, workspaceId, scheduler} = prepare(t);
  store.set('preferences',{disabledRoutes:['codex>claude']});
  const request = {agent:'claude', workspaceId, title:'Review', prompt:'Review'};
  assert.throws(()=>scheduler.submit(request,{agent:'codex'}),/接力方向/);
  scheduler.commands=()=>({claude:'fixture'});
  scheduler.claudeKey=()=>'fixture';
  assert.throws(()=>scheduler.startHandoff({agent:'codex',target:'claude',workspaceId,instruction:'Review',requestId:randomUUID()}),/接力方向/);
  assert.equal(store.jobs().length,0);
});

test('a model change on the next turn preserves the original thread and permission', t => {
  const {store,workspaceId,scheduler}=prepare(t);
  scheduler.commands=()=>({codex:'fixture'});
  const parent=store.create({agent:'codex',workspaceId,state:'done',sessionId:'thread-fixture',modelId:'old',effort:'low',write:false,cwd:'project'});
  scheduler.workers.set('held',{job:{agent:'codex',workspaceId}});
  const next=scheduler.continueAgent(parent.id,'Explain',undefined,{modelId:'new',effort:'high'});
  assert.deepEqual([next.modelId,next.effort,next.resumeSessionId,next.write],['new','high','thread-fixture',false]);
});


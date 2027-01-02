import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { extractCodeBuddyTurnCost, runCodeBuddy } from '../desktop/adapters/codebuddy.mjs';
import { runOpenCode } from '../desktop/adapters/opencode.mjs';
import { codebuddySupportedModels, findExecutors, readCodeBuddyModelInfo } from '../desktop/discovery.mjs';
import { mergeNativeHistory, readNativeHistory, scanNativeHistory } from '../desktop/native-history.mjs';
import { opencodeMcpConfig, registerNativeMcp } from '../desktop/native-mcp.mjs';
import { ProtocolStream } from '../desktop/out/runtime/protocol.js';
import { Scheduler } from '../desktop/scheduler.mjs';
import { Store } from '../desktop/store.mjs';

test('readCodeBuddyModelInfo returns local default model without leaking secrets', async t => {
  const home = await mkdtemp(join(tmpdir(), 'triodock-cb-models-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, '.codebuddy'), { recursive: true });
  await writeFile(join(home, '.codebuddy', 'settings.json'), JSON.stringify({
    model: 'hy4.1-flash',
    env: { SECRET_API_KEY: 'do-not-expose' },
    availableModels: ['custom-model-x'],
  }));
  const info = await readCodeBuddyModelInfo({ home });
  assert.equal(info.defaultModelId, 'hy4.1-flash');
  assert.equal(info.models[0].id, 'hy4.1-flash');
  assert.equal(info.models[0].isDefault, true);
  assert.ok(info.models.length >= codebuddySupportedModels.length + 1);
  assert.ok(info.models.some(model => model.id === 'custom-model-x'));
  assert.ok(!JSON.stringify(info).includes('do-not-expose'));
});

test('findExecutors discovers native opencode.exe and codebuddy JS entry', { skip: process.platform !== 'win32' }, async () => {
  const bin = join(tmpdir(), 'npm-global');
  const ocExe = join(bin, 'node_modules/@opencode/cli/bin/opencode.exe');
  const cbBin = join(bin, 'node_modules/@tencent-ai/codebuddy-code/bin/codebuddy');
  const installed = new Set([ocExe, cbBin]);
  const found = await findExecutors({}, { paths: [bin] }, { Path: '' }, path => installed.has(path));
  assert.equal(found.opencode.cli, ocExe);
  assert.equal(found.codebuddy.cli, cbBin);
});

test('registerNativeMcp writes OpenCode v2 mcp.servers and CodeBuddy mcp.json and auto-refreshes stale entries', async t => {
  const home = await mkdtemp(join(tmpdir(), 'triodock-oc-cb-mcp-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const ocDir = join(home, '.config', 'opencode');
  const cbDir = join(home, '.codebuddy');
  await Promise.all([mkdir(ocDir, { recursive: true }), mkdir(cbDir, { recursive: true })]);
  await writeFile(join(ocDir, 'opencode.json'), JSON.stringify({
    mcp: {
      servers: {
        other: { type: 'local', command: ['node', 'other.js'] },
        triodock: {
          type: 'local',
          command: ['old-node.exe', 'D:\\old\\desktop\\mcp.mjs'],
          environment: { TRIODOCK_PIPE: '\\\\.\\pipe\\old', TRIODOCK_MCP_TOKEN: 'old-token', TRIODOCK_MCP_AGENT: 'opencode' },
        },
      },
    },
  }));
  await writeFile(join(cbDir, 'mcp.json'), JSON.stringify({ mcpServers: { existing: { command: 'x' } } }));
  const config = agent => ({
    command: 'D:\\new\\node.exe',
    args: ['D:\\new\\desktop\\mcp.mjs'],
    env: { TRIODOCK_PIPE: '\\\\.\\pipe\\new', TRIODOCK_MCP_TOKEN: 'tok-' + agent, TRIODOCK_MCP_AGENT: agent },
  });
  const result = await registerNativeMcp({
    home,
    appData: join(home, 'Roaming'),
    localAppData: join(home, 'Local'),
    installed: { claude: false, codex: false, antigravity: false, opencode: true, codebuddy: true },
    config,
  });
  assert.equal(result.opencode, 'updated');
  assert.equal(result.codebuddy, 'added');
  const ocJson = JSON.parse(await readFile(join(ocDir, 'opencode.json'), 'utf8'));
  assert.deepEqual(ocJson.mcp.servers.other, { type: 'local', command: ['node', 'other.js'] });
  assert.deepEqual(ocJson.mcp.servers.triodock, opencodeMcpConfig(config('opencode')));
  const cbJson = JSON.parse(await readFile(join(cbDir, 'mcp.json'), 'utf8'));
  assert.deepEqual(cbJson.mcpServers.existing, { command: 'x' });
  assert.deepEqual(cbJson.mcpServers.triodock, config('codebuddy'));
});

test('ProtocolStream.opencode parses text, reasoning, tool_use, and error frames', () => {
  const ops = [];
  const stream = new ProtocolStream(op => ops.push(op));
  stream.opencode({ type: 'text', sessionID: 'ses_1', part: { id: 'p1', text: 'hello' } });
  stream.opencode({ type: 'reasoning', sessionID: 'ses_1', part: { id: 'r1', text: 'thinking' } });
  stream.opencode({ type: 'tool_use', sessionID: 'ses_1', part: { id: 't1', callID: 'c1', tool: 'shell', state: { status: 'completed', input: { command: 'ls' }, output: 'ok' } } });
  stream.opencode({ type: 'error', sessionID: 'ses_1', error: { message: 'rate limited' } });
  assert.ok(ops.some(op => op.op === 'put' && op.block?.kind === 'message'));
  assert.ok(ops.some(op => op.op === 'append' && op.text === 'hello'));
  assert.ok(ops.some(op => op.op === 'put' && op.block?.kind === 'summary'));
  assert.ok(ops.some(op => op.op === 'put' && op.block?.kind === 'tool' && op.block?.name === 'shell'));
  assert.ok(ops.some(op => op.op === 'put' && op.block?.kind === 'notice' && op.block?.content?.text === 'rate limited'));
});

test('native-history imports and reads OpenCode SQLite and CodeBuddy JSONL conversations', async t => {
  const home = await mkdtemp(join(tmpdir(), 'triodock-oc-cb-history-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const projectDir = join(home, 'demo-proj');
  const ocDir = join(home, '.local', 'share', 'opencode');
  const cbDir = join(home, '.codebuddy', 'projects', 'demo');
  await Promise.all([
    mkdir(projectDir, { recursive: true }),
    mkdir(ocDir, { recursive: true }),
    mkdir(cbDir, { recursive: true }),
  ]);

  const db = new DatabaseSync(join(ocDir, 'opencode.db'));
  db.exec(`
    CREATE TABLE project (id TEXT, worktree TEXT, name TEXT);
    CREATE TABLE session_v2 (id TEXT, project_id TEXT, parent_id TEXT, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER);
    CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, data TEXT);
    CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, data TEXT);
  `);
  db.prepare('INSERT INTO project VALUES (?,?,?)').run('p1', projectDir, 'Demo');
  db.prepare('INSERT INTO session_v2 VALUES (?,?,?,?,?,?,?,?)').run('ses_demo_1', 'p1', null, projectDir, 'OpenCode Feature', 1700000000000, 1700000005000, null);
  db.prepare('INSERT INTO session_message VALUES (?,?,?,?,?)').run('m1', 'ses_demo_1', 'user', 1, JSON.stringify({ metadata: { displayText: 'Hi OpenCode' }, text: 'Hi OpenCode' }));
  db.prepare('INSERT INTO session_message VALUES (?,?,?,?,?)').run('m2', 'ses_demo_1', 'assistant', 2, JSON.stringify({ content: [] }));
  db.prepare('INSERT INTO session_part VALUES (?,?,?,?,?)').run('m2', 'ses_demo_1', 0, 'text', JSON.stringify({ type: 'text', text: 'Hello from OpenCode!' }));
  db.close();

  const cbLog = join(cbDir, '01a2a72f-1252-787e-8fa2-912550ba5976.jsonl');
  await writeFile(cbLog, [
    JSON.stringify({ id: 'u1', type: 'message', role: 'user', sessionId: '01a2a72f-1252-787e-8fa2-912550ba5976', cwd: projectDir, timestamp: 1700000000000, content: [{ type: 'input_text', text: 'Hi CodeBuddy' }] }),
    JSON.stringify({ id: 'a1', type: 'message', role: 'assistant', sessionId: '01a2a72f-1252-787e-8fa2-912550ba5976', cwd: projectDir, timestamp: 1700000001000, content: [{ type: 'output_text', text: 'Hello from CodeBuddy!' }] }),
  ].join('\n') + '\n');

  const scanned = await scanNativeHistory({
    home,
    codexRoot: join(home, '.codex'),
    opencodeRoot: ocDir,
    codebuddyRoot: join(home, '.codebuddy'),
  });
  const merged = await mergeNativeHistory(scanned, { home, workspaces: [], previous: [], uuid: randomUUID });
  const ocChat = merged.chats.find(chat => chat.agent === 'opencode');
  const cbChat = merged.chats.find(chat => chat.agent === 'codebuddy');
  assert.ok(ocChat && cbChat);
  assert.equal(ocChat.title, 'OpenCode Feature');
  assert.equal(cbChat.title, 'Hi CodeBuddy');

  const ocHistory = await readNativeHistory(ocChat);
  const cbHistory = await readNativeHistory(cbChat);
  assert.deepEqual(ocHistory.items, [
    { role: 'user', text: 'Hi OpenCode' },
    { role: 'assistant', text: 'Hello from OpenCode!' },
  ]);
  assert.deepEqual(cbHistory.items, [
    { role: 'user', text: 'Hi CodeBuddy' },
    { role: 'assistant', text: 'Hello from CodeBuddy!' },
  ]);
});

test('runOpenCode uses native ACP with per-task MCP, plan read-only, approval routing, and model/effort selection', async () => {
  const sent = [];
  const configCalls = [];
  let ocSession;
  let ocTransport;
  let ocApprovalCalled = false;
  let deniedReadOnlyTool = false;

  const ocOut = await runOpenCode('D:\\opencode.exe', {
    cwd: tmpdir(), prompt: 'ping', write: false, modelId: 'opencode/big-pickle', effort: 'high',
  }, {
    launch: (_file, args, opts) => {
      assert.deepEqual(args, ['acp']);
      let resolveDone;
      const done = new Promise(resolve => { resolveDone = resolve; });
      return {
        done,
        send(msg) {
          sent.push(msg);
          if (msg.method === 'initialize') {
            queueMicrotask(() => opts.onMessage({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }));
          } else if (msg.method === 'session/new') {
            assert.equal(msg.params.mcpServers[0].name, 'triodock');
            queueMicrotask(() => opts.onMessage({
              jsonrpc: '2.0', id: msg.id, result: {
                sessionId: 'ses_acp_1',
                configOptions: [
                  { id: 'mode', category: 'mode', currentValue: 'build', options: [{ value: 'build' }, { value: 'plan' }] },
                  { id: 'model', category: 'model', currentValue: 'opencode/other', options: [{ value: 'opencode/big-pickle' }] },
                  { id: 'effort', category: 'thought_level', currentValue: 'default', options: [{ value: 'low' }, { value: 'high' }] },
                ],
              },
            }));
          } else if (msg.method === 'session/set_config_option') {
            configCalls.push([msg.params.configId, msg.params.value]);
            queueMicrotask(() => opts.onMessage({ jsonrpc: '2.0', id: msg.id, result: {} }));
          } else if (msg.method === 'session/prompt') {
            queueMicrotask(() => {
              // Simulated edit request in read-only mode must be auto-denied without failing turn
              opts.onMessage({
                jsonrpc: '2.0', id: 99, method: 'session/request_permission',
                params: {
                  sessionId: 'ses_acp_1',
                  toolCall: { kind: 'edit', title: 'Write file' },
                  options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }],
                },
              });
              opts.onMessage({
                jsonrpc: '2.0', method: 'session/update',
                params: { sessionId: 'ses_acp_1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'pong' } } },
              });
              opts.onMessage({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
            });
          } else if (msg.id === 99 && msg.result?.outcome?.optionId === 'reject') {
            deniedReadOnlyTool = true;
          }
        },
        end() { resolveDone({ code: 0, diagnostic: '' }); },
        stop() { resolveDone({ code: 0, diagnostic: '' }); },
      };
    },
    stream: { text() {}, put() {}, opencode() {} },
    session: id => { ocSession = id; },
    resumeSupport: (_ok, transport) => { ocTransport = transport; },
    approval: () => { ocApprovalCalled = true; },
    output() {},
    log() {},
    cancel() {},
  }, { command: 'D:\\node.exe', args: ['mcp.mjs'], env: { TRIODOCK_PIPE: 'p', TRIODOCK_MCP_TOKEN: 't' } });

  assert.equal(ocOut, 'pong');
  assert.equal(ocSession, 'ses_acp_1');
  assert.equal(ocTransport, 'acp');
  assert.equal(deniedReadOnlyTool, true);
  assert.equal(ocApprovalCalled, false);
  assert.deepEqual(configCalls, [
    ['mode', 'plan'],
    ['model', 'opencode/big-pickle'],
    ['effort', 'high'],
  ]);
});

test('runCodeBuddy handles JS entry launch cleanly and requires success result', async () => {

  let cbCommand;
  let cbArgs;
  let cbSession;
  const prevClaudeDir = process.env.CLAUDE_CONFIG_DIR;
  let cbOut;
  try {
    delete process.env.CLAUDE_CONFIG_DIR;
    cbOut = await runCodeBuddy('D:\\npm-global\\node_modules\\@tencent-ai\\codebuddy-code\\bin\\codebuddy', {
      cwd: tmpdir(), prompt: 'hi', write: true, review: 'auto', modelId: 'hy4.1-flash',
    }, {
      nodePath: 'D:\\node.exe',
      packagedRuntime: false,
      launch: (cmd, args, opts) => {
        cbCommand = cmd;
        cbArgs = args;
        assert.equal(opts.env.CLAUDE_CONFIG_DIR, undefined);
        queueMicrotask(() => {
          opts.onMessage({ type: 'system', subtype: 'init', session_id: 'cb-1' });
          opts.onMessage({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'world' } } });
          opts.onMessage({ type: 'result', subtype: 'success', is_error: false, result: 'world' });
        });
        return {
          done: Promise.resolve({ code: 0, diagnostic: '' }),
          send() {},
          end() {},
          stop() {},
        };
      },
      stream: { claude() {} },
      session: id => { cbSession = id; },
      output() {},
      log() {},
      cancel() {},
    });
  } finally {
    if (prevClaudeDir !== undefined) process.env.CLAUDE_CONFIG_DIR = prevClaudeDir;
  }
  assert.equal(cbCommand, 'D:\\node.exe');
  assert.equal(cbArgs[0], 'D:\\npm-global\\node_modules\\@tencent-ai\\codebuddy-code\\bin\\codebuddy');
  assert.ok(cbArgs.includes('--permission-mode') && cbArgs.includes('acceptEdits'));
  assert.equal(cbArgs[cbArgs.indexOf('--max-turns') + 1], '500');
  assert.equal(cbSession, 'cb-1');
  assert.equal(cbOut, 'world');
});

test('runCodeBuddy marks session resumable on init even when hitting error_max_turns', async () => {
  let resumeCalled = null;
  let costRecorded = null;
  await assert.rejects(
    runCodeBuddy('D:\\npm-global\\node_modules\\@tencent-ai\\codebuddy-code\\bin\\codebuddy', {
      cwd: tmpdir(), prompt: 'refactor', write: true, review: 'full-access', policy: { access: 'full-access' },
    }, {
      nodePath: 'D:\\node.exe',
      launch: (_cmd, _args, opts) => {
        queueMicrotask(() => {
          opts.onMessage({ type: 'system', subtype: 'init', session_id: 'cb-max-1' });
          opts.onMessage({
            type: 'result', subtype: 'error_max_turns', is_error: true, errors: ['Max turns (500) exceeded'],
            _meta: { 'codebuddy.ai/turnUsage': { total: { credits: 0.5, creditStatus: 'known', usage: { input_tokens: 1000, output_tokens: 200 } } } },
          });
        });
        return { done: Promise.resolve({ code: 0, diagnostic: '' }), send() {}, end() {}, stop() {} };
      },
      stream: { claude() {} },
      session() {},
      resumeSupport: (ok, transport) => { resumeCalled = { ok, transport }; },
      cost: value => { costRecorded = value; },
      output() {},
      log() {},
      cancel() {},
    }),
    /已达到单轮最大工具步数上限（Max turns \(500\) exceeded）/,
  );
  assert.deepEqual(resumeCalled, { ok: true, transport: 'stream-json' });
  assert.equal(costRecorded?.credits, 0.5);
});

test('CodeBuddy continueAgent starts a fresh seeded session when upgrading from read-only to write', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'triodock-cb-upgrade-')));
  const store = new Store(':memory:');
  const workspaceId = randomUUID();
  store.set('workspaces', [{ id: workspaceId, path: dir, name: 'cb-upgrade', shared: [] }]);
  const launches = [];
  let seq = 0;
  const scheduler = new Scheduler(store, {
    changed() {},
    commands: () => ({ codebuddy: 'D:\\npm-global\\node_modules\\@tencent-ai\\codebuddy-code\\bin\\codebuddy' }),
    taskMcp() {},
    releaseMcp() {},
    claudeKey: () => '',
    launch: (_cmd, args, opts) => {
      const sent = [];
      const sid = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : `cb-fresh-${++seq}`;
      launches.push({ args, sent });
      queueMicrotask(() => {
        opts.onMessage({ type: 'system', subtype: 'init', session_id: sid });
        opts.onMessage({ type: 'result', subtype: 'success', is_error: false, result: `ok:${sid}` });
      });
      return { done: Promise.resolve({ code: 0, diagnostic: '' }), send: m => sent.push(m), end() {}, stop() {} };
    },
  });
  t.after(async () => { await scheduler.stopAll(); store.db.close(); await rm(dir, { recursive: true, force: true }); });

  const waitDone = async id => {
    for (let i = 0; i < 60; i++) {
      const cur = store.job(id);
      if (cur && ['done', 'failed'].includes(cur.state)) return cur;
      await new Promise(r => setTimeout(r, 15));
    }
    throw new Error('timeout waiting for job ' + id);
  };

  // Turn 1: read-only session S1 (poisoned with --tools Read,Glob,Grep)
  const j1 = scheduler.submit({ agent: 'codebuddy', workspaceId, title: 't1', prompt: 'inspect', write: false });
  const d1 = await waitDone(j1.id);
  assert.equal(d1.state, 'done');
  assert.ok(launches[0].args.includes('--tools') && launches[0].args.includes('Read,Glob,Grep'));

  // Turn 2: upgrade to full-access -> must NOT resume S1, must seed context and pass upgrade note
  const j2 = scheduler.continueAgent(d1.id, 'write file now', 'codebuddy', { write: true, review: 'full-access' });
  const d2 = await waitDone(j2.id);
  assert.equal(d2.state, 'done');
  assert.equal(d2.permissionUpgraded, true);
  assert.equal(d2.resumeSessionId, undefined);
  assert.ok(launches[1].args.includes('bypassPermissions'));
  assert.ok(!launches[1].args.includes('--resume'));
  assert.ok(!launches[1].args.includes('--tools'));
  assert.match(launches[1].sent[0]?.message?.content || '', /Write \/ Edit \/ Bash \/ PowerShell/);
  assert.match(launches[1].sent[0]?.message?.content || '', /inspect/);

  // Turn 3: subsequent full-access turn MUST reuse the new healthy session S2
  const j3 = scheduler.continueAgent(d2.id, 'keep editing', 'codebuddy', { write: true, review: 'full-access' });
  const d3 = await waitDone(j3.id);
  assert.equal(d3.state, 'done');
  assert.equal(d3.permissionUpgraded, undefined);
  assert.equal(d3.resumeSessionId, d2.sessionId);
  assert.ok(launches[2].args.includes('--resume') && launches[2].args.includes(d2.sessionId));
  assert.ok(launches[2].args.includes('bypassPermissions'));

  // Turn 4: toggle back to read-only (poisons S2), then Turn 5 upgrades again -> must open fresh S3
  const j4 = scheduler.continueAgent(d3.id, 'just read', 'codebuddy', { write: false, review: 'request-review' });
  const d4 = await waitDone(j4.id);
  assert.equal(d4.state, 'done');
  const j5 = scheduler.continueAgent(d4.id, 'write again', 'codebuddy', { write: true, review: 'full-access' });
  const d5 = await waitDone(j5.id);
  assert.equal(d5.state, 'done');
  assert.equal(d5.permissionUpgraded, true);
  assert.ok(!launches[4].args.includes('--resume'));
  assert.notEqual(d5.sessionId, d2.sessionId);

  // Turn 6: failed writable CodeBuddy turn with sessionId and resumable: undefined MUST still resume on continueAgent
  const legacyWritable = store.create({
    agent: 'codebuddy', workspaceId, conversationId: 'conv-legacy-cb', title: 'legacy', prompt: 'start',
    cwd: dir, write: true, review: 'full-access',
    policy: { access: 'full-access', review: 'full-access', commands: 'unrestricted', network: 'allow' },
    state: 'failed', sessionId: 'cb-legacy-writable-1', error: 'Max turns (30) exceeded',
  });
  const j6 = scheduler.continueAgent(legacyWritable.id, 'continue legacy', 'codebuddy', { write: true, review: 'full-access' });
  const d6 = await waitDone(j6.id);
  assert.equal(d6.state, 'done');
  assert.equal(d6.resumeSessionId, 'cb-legacy-writable-1');
  assert.equal(d6.permissionUpgraded, undefined);
  assert.ok(launches[5].args.includes('--resume') && launches[5].args.includes('cb-legacy-writable-1'));
});

test('extractCodeBuddyTurnCost reads exact per-turn credits and persists via context.cost', async () => {
  const paid = extractCodeBuddyTurnCost({
    duration_ms: 4250,
    usage: { input_tokens: 12000, output_tokens: 450, cache_read_input_tokens: 800 },
    modelUsage: { 'glm-5.4': {} },
    _meta: {
      'codebuddy.ai/turnUsage': { total: { credits: 1.23456, creditStatus: 'known', usage: { input_tokens: 12000, output_tokens: 450, cache_read_input_tokens: 800 } } },
      'codebuddy.ai/sessionCost': { total: { credits: 5.5, hasCredits: true } },
    },
  }, false);
  assert.deepEqual(paid, {
    credits: 1.2346,
    creditStatus: 'known',
    sessionCredits: 5.5,
    inputTokens: 12000,
    outputTokens: 450,
    cacheReadTokens: 800,
    inputIncludesCache: true,
    durationMs: 4250,
    model: 'glm-5.4',
  });

  const unknownResumed = extractCodeBuddyTurnCost({
    _meta: {
      'codebuddy.ai/turnUsage': { total: { credits: null, creditStatus: 'unknown', usage: { input_tokens: 10, output_tokens: 5 } } },
      'codebuddy.ai/sessionCost': { total: { credits: 9.9, hasCredits: true } },
    },
  }, false);
  assert.equal(unknownResumed.credits, null);
  assert.equal(unknownResumed.sessionCredits, 9.9);

  let recorded = null;
  await runCodeBuddy('D:\\npm-global\\node_modules\\@tencent-ai\\codebuddy-code\\bin\\codebuddy', {
    cwd: tmpdir(), prompt: 'hi', write: false,
  }, {
    nodePath: 'D:\\node.exe',
    launch: (_cmd, _args, opts) => {
      queueMicrotask(() => {
        opts.onMessage({ type: 'system', subtype: 'init', session_id: 'cb-cost-1' });
        opts.onMessage({
          type: 'result', subtype: 'success', is_error: false, result: 'ok', duration_ms: 1200,
          _meta: { 'codebuddy.ai/turnUsage': { total: { credits: 0, creditStatus: 'known', usage: { input_tokens: 700, output_tokens: 12 } } } },
        });
      });
      return { done: Promise.resolve({ code: 0, diagnostic: '' }), send() {}, end() {}, stop() {} };
    },
    stream: { claude() {} },
    session() {},
    output() {},
    log() {},
    cancel() {},
    cost: value => { recorded = value; },
  });
  assert.equal(recorded.credits, 0);
  assert.equal(recorded.inputTokens, 700);
  assert.equal(recorded.outputTokens, 12);

  // /compact echoes cumulative session tokens and bogus 600188364ms duration — must be dropped.
  const compactEcho = extractCodeBuddyTurnCost({
    duration_ms: 600188364.4162598,
    duration_api_ms: 0,
    usage: { input_tokens: 47187694, output_tokens: 80126 },
    modelUsage: {},
  }, false, { isCompact: true, wallMs: 5840 });
  assert.equal(compactEcho, null);

  // Bogus duration_ms on a real turn falls back to measured wallMs.
  const badDuration = extractCodeBuddyTurnCost({
    duration_ms: 600188364,
    usage: { input_tokens: 500, output_tokens: 50 },
    modelUsage: { 'hy4.1-flash-free': {} },
    _meta: { 'codebuddy.ai/turnUsage': { total: { credits: 0, creditStatus: 'known', usage: { input_tokens: 500, output_tokens: 50 } } } },
  }, false, { wallMs: 3200 });
  assert.equal(badDuration.durationMs, 3200);
});

test('scheduler preserves resumeTransport and allows downgrading full-access to read-only', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'triodock-sched-fix-')));
  const store = new Store(':memory:');
  const workspaceId = randomUUID();
  store.set('workspaces', [{ id: workspaceId, path: dir, name: 'sched-fix', shared: [] }]);
  const scheduler = new Scheduler(store, {
    changed() {},
    commands: () => ({ opencode: 'opencode.exe', codebuddy: 'codebuddy' }),
    taskMcp() {},
    releaseMcp() {},
    claudeKey: () => '',
    launch: () => ({
      done: new Promise(() => {}),
      send() {},
      end() {},
      stop() {},
    }),
  });
  t.after(async () => { await scheduler.stopAll(); store.db.close(); await rm(dir, { recursive: true, force: true }); });

  const imported = scheduler.submit(
    { agent: 'opencode', workspaceId, title: 'oc', prompt: 'hi', write: true, review: 'full-access' },
    undefined,
    { deferStart: true, resumeSessionId: 'ses_123', resumeTransport: 'acp' },
  );
  assert.equal(imported.resumeTransport, 'acp');

  store.save({ ...imported, state: 'done', sessionId: 'ses_123', resumable: true, output: 'done' });
  const downgraded = scheduler.continueAgent(imported.id, 'read only now', 'opencode', { write: false });
  assert.equal(downgraded.write, false);
  assert.equal(downgraded.policy.access, 'read-only');
  assert.equal(downgraded.policy.review, 'request-review');
});

test('runOpenCode rejects resumeSessionId when loadSession is unsupported', async () => {
  await assert.rejects(
    runOpenCode('C:\\tools\\opencode.exe', {
      cwd: tmpdir(), prompt: 'hi', write: false, resumeSessionId: 'ses_old',
    }, {
      launch: (_cmd, _args, opts) => {
        return {
          done: new Promise(() => {}),
          send(msg) {
            if (msg.method === 'initialize') {
              queueMicrotask(() => opts.onMessage({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } }));
            }
          },
          end() {},
          stop() {},
        };
      },
      stream: { text() {}, put() {}, opencode() {} },
      session() {},
      resumeSupport() {},
      approval() {},
      output() {},
      log() {},
      cancel() {},
    }),
    /无法恢复指定会话/,
  );
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { runCodeBuddy } from '../desktop/adapters/codebuddy.mjs';
import { runOpenCode } from '../desktop/adapters/opencode.mjs';
import { codebuddySupportedModels, findExecutors, readCodeBuddyModelInfo } from '../desktop/discovery.mjs';
import { mergeNativeHistory, readNativeHistory, scanNativeHistory } from '../desktop/native-history.mjs';
import { opencodeMcpConfig, registerNativeMcp } from '../desktop/native-mcp.mjs';
import { ProtocolStream } from '../desktop/out/runtime/protocol.js';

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
  assert.equal(cbSession, 'cb-1');
  assert.equal(cbOut, 'world');
});

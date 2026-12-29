import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveDeepSeekOptionValue, resolveSystemNodeExecutable, runDeepSeek } from '../desktop/adapters/deepseek.mjs';
import { readDeepSeekModelInfo } from '../desktop/discovery.mjs';
import { detectSelfDelegation, hasDelegationIntent, normalizeEngineAlias } from '../desktop/delegation.mjs';

function makeMockLauncher(handler) {
  return (_file, args, hooks) => {
    let resolveDone;
    const done = new Promise(resolve => { resolveDone = resolve; });
    const sent = [];
    const proc = {
      done,
      send(msg) {
        sent.push(msg);
        queueMicrotask(() => handler(msg, hooks, sent, () => resolveDone({ code: 0, signal: null, diagnostic: '' })));
      },
      end() { resolveDone({ code: 0, signal: null, diagnostic: '' }); },
      async stop() { resolveDone({ code: 0, signal: null, diagnostic: '' }); },
    };
    proc.args = args;
    return proc;
  };
}

test('deepseek aliases and delegation intent work cleanly', () => {
  assert.equal(normalizeEngineAlias('deepseek'), 'deepseek');
  assert.equal(normalizeEngineAlias('DeepSeek Harness'), 'deepseek');
  assert.equal(normalizeEngineAlias('dsh'), 'deepseek');
  assert.equal(hasDelegationIntent('@deepseek 帮我审查这段代码'), true);
  assert.equal(hasDelegationIntent('把任务交给 DeepSeek Harness 处理'), true);
  assert.ok(detectSelfDelegation('@dsh 修复 bug', 'deepseek')?.matched);
});

test('runDeepSeek uses session/new, session/set_config_option, streams output and closes cleanly', async () => {
  const methods = [];
  let savedSession = '';
  let streamed = '';
  let closed = false;
  const output = await runDeepSeek(
    'D:\\npm-global\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js',
    { cwd: 'D:\\Myscript', prompt: 'hi', write: false, modelId: 'deepseek-v4-pro', effort: 'high' },
    {
      nodePath: process.execPath,
      session(id) { savedSession = id; },
      resumeSupport(ok, transport) { assert.equal(ok, true); assert.equal(transport, 'acp'); },
      output(val) { streamed = val; },
      log() {},
      approval() { throw new Error('should not ask approval in read-only mode'); },
      stream: { text() {}, put() {} },
      cancel() {},
      launch: makeMockLauncher((msg, hooks) => {
        if (msg.method) methods.push(msg.method);
        if (msg.method === 'initialize') {
          hooks.onMessage({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } },
            },
          });
        } else if (msg.method === 'session/new') {
          assert.equal(msg.params.mcpServers[0].name, 'triodock');
          hooks.onMessage({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              sessionId: 'dsh-sess-1',
              configOptions: [
                { id: 'model', category: 'model', currentValue: 'workbuddy/deepseek-v4.1-flash', options: [{ value: 'workbuddy/deepseek-v4.1-flash' }, { value: 'deepseek-official/deepseek-v4-pro' }] },
                { id: 'reasoning_effort', category: 'thought_level', currentValue: 'medium', options: [{ value: 'medium' }, { value: 'high' }] },
              ],
            },
          });
        } else if (msg.method === 'session/set_config_option') {
          hooks.onMessage({ jsonrpc: '2.0', id: msg.id, result: { configOptions: [] } });
        } else if (msg.method === 'session/prompt') {
          hooks.onMessage({
            jsonrpc: '2.0',
            method: 'session/update',
            params: { sessionId: 'dsh-sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello from dsh' } } },
          });
          hooks.onMessage({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
        } else if (msg.method === 'session/close') {
          closed = true;
          hooks.onMessage({ jsonrpc: '2.0', id: msg.id, result: {} });
        }
      }),
    },
    { command: process.execPath, args: ['mcp.mjs'], env: { TRIODOCK_MCP_TOKEN: 't' } },
  );
  assert.equal(savedSession, 'dsh-sess-1');
  assert.equal(output, 'hello from dsh');
  assert.equal(streamed, 'hello from dsh');
  assert.equal(closed, true);
  assert.deepEqual(methods, ['initialize', 'session/new', 'session/set_config_option', 'session/set_config_option', 'session/prompt', 'session/close']);
});

test('runDeepSeek uses session/resume when resumeSessionId is provided', async () => {
  const seen = [];
  let permissionOutcome = null;
  const output = await runDeepSeek(
    'D:\\npm-global\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js',
    { cwd: 'D:\\Myscript', prompt: 'follow up', write: true, resumeSessionId: 'dsh-prev', policy: { access: 'full-access' } },
    {
      nodePath: process.execPath,
      session() {},
      output() {},
      log() {},
      approval() { throw new Error('full-access should auto-approve'); },
      stream: { text() {}, put() {} },
      cancel() {},
      launch: makeMockLauncher((msg, hooks) => {
        if (msg.method) seen.push(msg.method);
        if (!msg.method && msg.id === 99) permissionOutcome = msg.result?.outcome;
        if (msg.method === 'initialize') {
          hooks.onMessage({
            jsonrpc: '2.0',
            id: msg.id,
            result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } },
          });
        } else if (msg.method === 'session/resume') {
          assert.equal(msg.params.sessionId, 'dsh-prev');
          hooks.onMessage({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'dsh-prev', configOptions: [] } });
        } else if (msg.method === 'session/prompt') {
          hooks.onMessage({
            jsonrpc: '2.0',
            id: 99,
            method: 'session/request_permission',
            params: { sessionId: 'dsh-prev', toolCall: { kind: 'edit', title: 'Edit file' }, options: [{ kind: 'allow_once', optionId: 'a1' }, { kind: 'reject_once', optionId: 'r1' }] },
          });
          hooks.onMessage({
            jsonrpc: '2.0',
            method: 'session/update',
            params: { sessionId: 'dsh-prev', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'resumed ok' } } },
          });
          hooks.onMessage({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
        }
      }),
    },
  );
  assert.equal(output, 'resumed ok');
  assert.deepEqual(permissionOutcome, { outcome: 'selected', optionId: 'a1' });
  assert.deepEqual(seen, ['initialize', 'session/resume', 'session/prompt']);
});

test('resolveDeepSeekOptionValue matches ACP JSON-tuple model values and off/none effort', () => {
  const modelOpt = {
    id: 'model',
    category: 'model',
    currentValue: '["deepseek-official","deepseek-v4-flash"]',
    options: [
      {
        group: 'deepseek-account',
        name: 'DeepSeek Account',
        options: [
          { value: '["deepseek-account","deepseek-flash"]', name: 'DeepSeek-V4.1-Flash' },
          { value: '["deepseek-account","deepseek-v4-pro"]', name: 'DeepSeek-V4-Pro' },
        ],
      },
      {
        group: 'yc',
        name: 'YC',
        options: [
          { value: '["yc","deepseek-v4.1-flash"]', name: 'deepseek-v4.1-flash' },
        ],
      },
      {
        group: 'va',
        name: 'va',
        options: [
          { value: '["va","deepseek/deepseek-v4.1-flash:free"]', name: 'deepseek/deepseek-v4.1-flash:free' },
        ],
      },
    ],
  };
  assert.equal(resolveDeepSeekOptionValue(modelOpt, 'yc/deepseek-v4.1-flash'), '["yc","deepseek-v4.1-flash"]');
  assert.equal(resolveDeepSeekOptionValue(modelOpt, 'va/deepseek/deepseek-v4.1-flash:free'), '["va","deepseek/deepseek-v4.1-flash:free"]');
  assert.equal(resolveDeepSeekOptionValue(modelOpt, 'deepseek-v4-pro'), '["deepseek-account","deepseek-v4-pro"]');
  assert.equal(resolveDeepSeekOptionValue(modelOpt, '["yc","deepseek-v4.1-flash"]'), '["yc","deepseek-v4.1-flash"]');
  assert.equal(resolveDeepSeekOptionValue(modelOpt, 'nonexistent/model'), null);

  const effortOpt = {
    id: 'reasoning_effort',
    category: 'thought_level',
    currentValue: 'high',
    options: [{ value: 'off' }, { value: 'low' }, { value: 'high' }, { value: 'max' }],
  };
  assert.equal(resolveDeepSeekOptionValue(effortOpt, 'off'), 'off');
  assert.equal(resolveDeepSeekOptionValue(effortOpt, 'none'), 'off');
  assert.equal(resolveDeepSeekOptionValue(effortOpt, 'max'), 'max');
});

test('runDeepSeek avoids Electron runtime and strips ELECTRON_RUN_AS_NODE when launching dsh', async () => {
  const prevElectronEnv = process.env.ELECTRON_RUN_AS_NODE;
  process.env.ELECTRON_RUN_AS_NODE = '1';
  let launchedCommand = '';
  let launchedEnv = null;
  try {
    const resolved = resolveSystemNodeExecutable({ preferred: 'D:\\TrioDock\\TrioDock.exe', packagedRuntime: true });
    assert.equal(/triodock\.exe$/i.test(resolved), false);
    assert.equal(/electron\.exe$/i.test(resolved), false);

    await runDeepSeek(
      'D:\\npm-global\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js',
      { cwd: 'D:\\Myscript', prompt: 'hi', write: false },
      {
        nodePath: 'D:\\TrioDock\\TrioDock.exe',
        systemNodePath: process.execPath,
        packagedRuntime: true,
        session() {},
        output() {},
        log() {},
        approval() {},
        stream: { text() {}, put() {} },
        cancel() {},
        launch: (file, args, hooks) => {
          launchedCommand = file;
          launchedEnv = hooks.env;
          return makeMockLauncher((msg, h) => {
            if (msg.method === 'initialize') {
              h.onMessage({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: {} } } });
            } else if (msg.method === 'session/new') {
              h.onMessage({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1', configOptions: [] } });
            } else if (msg.method === 'session/prompt') {
              h.onMessage({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
            }
          })(file, args, hooks);
        },
      },
    );
    assert.equal(launchedCommand, process.execPath);
    assert.equal('ELECTRON_RUN_AS_NODE' in launchedEnv, false);
  } finally {
    if (prevElectronEnv === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
    else process.env.ELECTRON_RUN_AS_NODE = prevElectronEnv;
  }
});

test('readDeepSeekModelInfo returns fallback catalog even when DSH_HOME is missing', async () => {
  const info = await readDeepSeekModelInfo({ env: { DSH_HOME: 'Z:\\__missing_dsh_home__' } });
  assert.ok(Array.isArray(info.models) && info.models.length >= 3);
});

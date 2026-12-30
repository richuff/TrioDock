import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import {
  deleteDeepSeekProvider,
  fetchDeepSeekProviderModels,
  getDeepSeekProvidersSnapshot,
  isDatabricksBaseUrl,
  saveDeepSeekProvider,
  setDeepSeekDefaultModel,
  syncDeepSeekProvidersToAcp,
} from '../desktop/deepseek-providers.mjs';
import { createDeepSeekWarmPool, extractDeepSeekRpcErrorMessage, runDeepSeek } from '../desktop/adapters/deepseek.mjs';
import { readDeepSeekModelInfo } from '../desktop/discovery.mjs';
import { mergeNativeHistory, readNativeHistory, scanNativeHistory } from '../desktop/native-history.mjs';
import { collectContextStats } from '../desktop/context-stats.mjs';

function makeTempDshHome() {
  const root = mkdtempSync(join(tmpdir(), 'triodock-dsh-test-'));
  mkdirSync(join(root, 'profiles', 'web'), { recursive: true });
  mkdirSync(join(root, 'profiles', 'acp'), { recursive: true });
  return root;
}

test('DeepSeek provider CRUD, Web->ACP sync, secret masking, and !!js preservation', async () => {
  const dshHome = makeTempDshHome();
  try {
    writeFileSync(join(dshHome, '.credentials.yaml'), [
      'version: 1',
      'records:',
      '  deepseek-account-platform/default:',
      '    kind: bearer',
      '    payload:',
      '      token: secret-account-tok',
      'refs:',
      '  YC_API_KEY: sk-yc-1234567890',
      '',
    ].join('\n'), 'utf8');

    writeFileSync(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), [
      '- id: custom-js-entry',
      '  name: "@deepseek-ai/test"',
      '  disabled: !!js "!ctx.get(\'flag\')"',
      '- id: dsh-connect-workbuddy',
      '  name: dsh-connect-workbuddy',
      '  config:',
      '    enabled: true',
      '- id: agent-default-model',
      '  name: "@deepseek-ai/dsh-agent-default-model"',
      '  config:',
      '    provider: workbuddy',
      '    model: deepseek-v4.1-flash',
      '- id: llm-pi-ai',
      '  name: "@deepseek-ai/dsh-llm-pi-ai"',
      '  config:',
      '    providers:',
      '      yc:',
      '        displayName: YC',
      '        apiKeyEnv: YC_API_KEY',
      '        api: openai-completions',
      '        baseURL: http://127.0.0.1:5559/v1',
      '        compat:',
      '          supportsStore: false',
      '        models:',
      '          - id: deepseek-v4.1-flash',
      '            name: deepseek-v4.1-flash',
      '',
    ].join('\n'), 'utf8');

    writeFileSync(join(dshHome, 'profiles', 'acp', 'cordis.patch.yml'), '[]\n', 'utf8');

    const env = { DSH_HOME: dshHome };
    const snap0 = await getDeepSeekProvidersSnapshot({ env });
    assert.equal(snap0.providers.length, 1);
    assert.equal(snap0.providers[0].id, 'yc');
    assert.equal(snap0.providers[0].inWeb, true);
    assert.equal(snap0.providers[0].inAcp, false);
    assert.equal(snap0.providers[0].hasApiKey, true);
    assert.equal(snap0.providers[0].apiKeyPreview, 'sk-***90');
    assert.equal(JSON.stringify(snap0).includes('sk-yc-1234567890'), false);
    assert.equal(JSON.stringify(snap0).includes('secret-account-tok'), false);
    assert.equal(snap0.unsyncedWebProviders.length, 1);

    // Sync Web -> ACP without leaking dsh-connect-workbuddy or web-only workbuddy default
    const snapSynced = await syncDeepSeekProvidersToAcp({ env });
    assert.equal(snapSynced.syncedCount, 1);
    assert.equal(snapSynced.unsyncedWebProviders.length, 0);
    const acpRaw = readFileSync(join(dshHome, 'profiles', 'acp', 'cordis.patch.yml'), 'utf8');
    assert.equal(acpRaw.includes('dsh-connect-workbuddy'), false);
    assert.equal(acpRaw.includes('workbuddy'), false);
    assert.equal(acpRaw.includes('yc:'), true);

    // Add a new custom provider with API key and set as default
    const snapAdded = await saveDeepSeekProvider({
      id: 'openrouter',
      displayName: 'OpenRouter',
      api: 'openai-completions',
      baseURL: 'https://openrouter.ai/api/v1/',
      apiKeyEnv: 'OPENROUTER_API_KEY',
      apiKey: 'sk-or-v1-supersecretkey99',
      models: [
        { id: 'deepseek/deepseek-chat', name: 'DeepSeek Chat', contextWindow: 131072 },
      ],
      setAsDefault: true,
      defaultModelId: 'deepseek/deepseek-chat',
    }, { env });

    assert.equal(snapAdded.providers.length, 2);
    const orProv = snapAdded.providers.find(p => p.id === 'openrouter');
    assert.ok(orProv);
    assert.equal(orProv.baseURL, 'https://openrouter.ai/api/v1');
    assert.equal(orProv.hasApiKey, true);
    assert.equal(orProv.apiKeyPreview, 'sk-***99');
    assert.equal(orProv.inAcp, true);
    assert.equal(orProv.inWeb, true);
    assert.equal(snapAdded.defaultModel.provider, 'openrouter');
    assert.equal(snapAdded.defaultModel.model, 'deepseek/deepseek-chat');

    // Verify !!js and records survived untouched
    const webRawAfter = readFileSync(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), 'utf8');
    assert.equal(webRawAfter.includes('!<tag:yaml.org,2002:js>') || webRawAfter.includes('!!js'), true);
    assert.equal(webRawAfter.includes('dsh-connect-workbuddy'), true);
    const credsAfter = readFileSync(join(dshHome, '.credentials.yaml'), 'utf8');
    assert.equal(credsAfter.includes('secret-account-tok'), true);
    assert.equal(credsAfter.includes('OPENROUTER_API_KEY'), true);

    // Verify editing YC preserves unknown advanced field `compat`
    await saveDeepSeekProvider({
      id: 'yc',
      displayName: 'YC Updated',
      api: 'openai-completions',
      baseURL: 'http://127.0.0.1:5559/v1',
      apiKeyEnv: 'YC_API_KEY',
      models: [{ id: 'deepseek-v4.1-flash', name: 'deepseek-v4.1-flash' }],
    }, { env });
    const webRawAfterEdit = readFileSync(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), 'utf8');
    assert.equal(webRawAfterEdit.includes('supportsStore: false'), true);

    // Model discovery reflects custom provider/model IDs and default
    const modelInfo = await readDeepSeekModelInfo({ env });
    assert.equal(modelInfo.defaultModelId, 'openrouter/deepseek/deepseek-chat');
    assert.ok(modelInfo.models.some(m => m.id === 'openrouter/deepseek/deepseek-chat' && m.isDefault));
    assert.ok(modelInfo.models.some(m => m.id === 'yc/deepseek-v4.1-flash'));

    // Set default to built-in account model
    const snapDef = await setDeepSeekDefaultModel({ provider: 'deepseek-account', model: 'deepseek-v4-pro' }, { env });
    assert.equal(snapDef.defaultModel.provider, 'deepseek-account');
    assert.equal(snapDef.defaultModel.model, 'deepseek-v4-pro');

    // Delete openrouter + credential
    const snapDel = await deleteDeepSeekProvider('openrouter', { removeCredential: true, env });
    assert.equal(snapDel.providers.length, 1);
    const credsFinal = readFileSync(join(dshHome, '.credentials.yaml'), 'utf8');
    assert.equal(credsFinal.includes('OPENROUTER_API_KEY'), false);
    assert.equal(credsFinal.includes('YC_API_KEY'), true);
  } finally {
    rmSync(dshHome, { recursive: true, force: true });
  }
});

test('fetchDeepSeekProviderModels parses OpenAI and Anthropic responses using stored credential', async () => {
  const dshHome = makeTempDshHome();
  try {
    writeFileSync(join(dshHome, '.credentials.yaml'), 'version: 1\nrefs:\n  TEST_KEY: sk-test-abc\n', 'utf8');
    const calls = [];
    const fakeFetch = async (url, init) => {
      calls.push({ url, headers: init.headers });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          data: [
            { id: 'model-a', context_length: 128000 },
            { id: 'model-b', display_name: 'Model B' },
          ],
        }),
      };
    };

    const res1 = await fetchDeepSeekProviderModels({
      baseURL: 'https://example.test/v1',
      api: 'openai-completions',
      apiKeyEnv: 'TEST_KEY',
    }, { env: { DSH_HOME: dshHome }, fetchImpl: fakeFetch });

    assert.equal(res1.ok, true);
    assert.equal(res1.models.length, 2);
    assert.equal(res1.models[0].contextWindow, 128000);
    assert.equal(calls[0].url, 'https://example.test/v1/models');
    assert.equal(calls[0].headers.Authorization, 'Bearer sk-test-abc');

    const res2 = await fetchDeepSeekProviderModels({
      baseURL: 'https://anthropic.test',
      api: 'anthropic-messages',
      apiKey: 'sk-ant-inline',
    }, { env: { DSH_HOME: dshHome }, fetchImpl: fakeFetch });

    assert.equal(res2.ok, true);
    assert.equal(calls[1].url, 'https://anthropic.test/v1/models');
    assert.equal(calls[1].headers['x-api-key'], 'sk-ant-inline');
    assert.equal(calls[1].headers['anthropic-version'], '2023-06-01');
  } finally {
    rmSync(dshHome, { recursive: true, force: true });
  }
});

test('Databricks provider auto-normalizes URL, injects compat/defaults, and fetches serving endpoints', async () => {
  const dshHome = makeTempDshHome();
  try {
    assert.equal(isDatabricksBaseUrl('https://dbc-demo.cloud.databricks.com'), true);
    assert.equal(isDatabricksBaseUrl('https://adb-123.azuredatabricks.net/serving-endpoints'), true);
    assert.equal(isDatabricksBaseUrl('https://api.openai.com/v1'), false);

    // Save with bare workspace domain & no explicit defaults -> auto-normalizes & writes compat
    const snap = await saveDeepSeekProvider({
      id: 'databricks',
      displayName: 'Databricks',
      api: 'openai-completions',
      baseURL: 'https://dbc-demo.cloud.databricks.com/',
      apiKeyEnv: 'DATABRICKS_API_KEY',
      apiKey: 'dapi-test-secret-0123456789',
      models: [{ id: 'databricks-gpt-oss-120b', name: 'databricks-gpt-oss-120b' }],
    }, { env: { DSH_HOME: dshHome } });

    const dbProv = snap.providers.find(p => p.id === 'databricks');
    assert.ok(dbProv);
    assert.equal(dbProv.baseURL, 'https://dbc-demo.cloud.databricks.com/serving-endpoints');
    assert.equal(dbProv.defaultContextWindow, 128000);
    assert.equal(dbProv.defaultMaxTokens, 8192);
    assert.equal(dbProv.hasApiKey, true);

    const acpYaml = readFileSync(join(dshHome, 'profiles', 'acp', 'cordis.patch.yml'), 'utf8');
    assert.equal(acpYaml.includes('supportsStore: false'), true);
    assert.equal(acpYaml.includes('supportsDeveloperRole: false'), true);
    assert.equal(acpYaml.includes('defaultMaxTokens: 8192'), true);

    // Fetch models queries /api/2.0/serving-endpoints and filters READY chat endpoints
    const calls = [];
    const fakeFetch = async (url, init) => {
      calls.push({ url, headers: init.headers });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          endpoints: [
            { name: 'databricks-gpt-oss-120b', task: 'llm/v1/chat', state: { ready: 'READY' } },
            { name: 'databricks-qwen35-122b-a10b', task: 'llm/v1/chat', state: { ready: 'READY' } },
            { name: 'databricks-bge-large-en', task: 'llm/v1/embeddings', state: { ready: 'READY' } },
            { name: 'databricks-pending-chat', task: 'llm/v1/chat', state: { ready: 'NOT_READY' } },
          ],
        }),
      };
    };

    const fetched = await fetchDeepSeekProviderModels({
      baseURL: 'https://dbc-demo.cloud.databricks.com/serving-endpoints',
      api: 'openai-completions',
      apiKeyEnv: 'DATABRICKS_API_KEY',
    }, { env: { DSH_HOME: dshHome }, fetchImpl: fakeFetch });

    assert.equal(fetched.ok, true);
    assert.equal(calls[0].url, 'https://dbc-demo.cloud.databricks.com/api/2.0/serving-endpoints');
    assert.equal(calls[0].headers.Authorization, 'Bearer dapi-test-secret-0123456789');
    assert.deepEqual(fetched.models.map(m => m.id), ['databricks-gpt-oss-120b', 'databricks-qwen35-122b-a10b']);
    assert.equal(fetched.models[0].contextWindow, 128000);
    assert.equal(fetched.models[0].maxTokens, 8192);

    // Explicit compat toggles work for arbitrary OpenAI-compatible gateways
    const snapCompat = await saveDeepSeekProvider({
      id: 'my-relay',
      displayName: 'My Relay',
      api: 'openai-completions',
      baseURL: 'https://relay.example.com/v1',
      compat: { supportsStore: false, supportsDeveloperRole: false },
      models: [{ id: 'relay-model', name: 'relay-model' }],
    }, { env: { DSH_HOME: dshHome } });
    const relay1 = snapCompat.providers.find(p => p.id === 'my-relay');
    assert.equal(relay1?.compat?.supportsStore, false);
    assert.equal(relay1?.compat?.supportsDeveloperRole, false);

    // Turning flags back on clears them cleanly from compat
    const snapCompatCleared = await saveDeepSeekProvider({
      id: 'my-relay',
      displayName: 'My Relay',
      api: 'openai-completions',
      baseURL: 'https://relay.example.com/v1',
      compat: { supportsStore: true, supportsDeveloperRole: true },
      models: [{ id: 'relay-model', name: 'relay-model' }],
    }, { env: { DSH_HOME: dshHome } });
    const relay2 = snapCompatCleared.providers.find(p => p.id === 'my-relay');
    assert.deepEqual(relay2?.compat, {});
  } finally {
    rmSync(dshHome, { recursive: true, force: true });
  }
});

test('DeepSeek ACP warm pool reuses initialized worker, invalidates on config change, and disposes on error', async () => {
  const dshHome = makeTempDshHome();
  const patchPath = join(dshHome, 'profiles', 'acp', 'cordis.patch.yml');
  writeFileSync(patchPath, '[]\n', 'utf8');
  const prevDshHome = process.env.DSH_HOME;
  process.env.DSH_HOME = dshHome;

  const pool = createDeepSeekWarmPool({ idleTtlMs: 60000 });
  let spawnCount = 0;
  let initializeCount = 0;
  let stopCount = 0;
  let nextTurnError = false;
  const seenMethods = [];
  const seenIds = [];

  function mockLaunch(_cmd, _args, { onMessage }) {
    spawnCount += 1;
    let resolveDone;
    const done = new Promise(r => { resolveDone = r; });
    let closed = false;
    return {
      done,
      send(frame) {
        if (!frame?.method) return;
        seenMethods.push(frame.method);
        if (frame.id != null) seenIds.push(frame.id);
        queueMicrotask(() => {
          if (closed) return;
          if (frame.method === 'initialize') {
            initializeCount += 1;
            onMessage({
              id: frame.id,
              result: {
                protocolVersion: 1,
                agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } },
              },
            });
          } else if (frame.method === 'session/new') {
            onMessage({ id: frame.id, result: { sessionId: `sess-${spawnCount}`, configOptions: [] } });
          } else if (frame.method === 'session/resume') {
            onMessage({ id: frame.id, result: { configOptions: [] } });
          } else if (frame.method === 'session/prompt') {
            if (nextTurnError) {
              onMessage({ id: frame.id, error: { code: -32000, message: 'boom' } });
            } else {
              onMessage({
                method: 'session/update',
                params: {
                  sessionId: frame.params.sessionId,
                  update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `reply-${frame.params.prompt[0].text}` } },
                },
              });
              onMessage({ id: frame.id, result: { stopReason: 'end_turn' } });
            }
          } else if (frame.method === 'session/close') {
            onMessage({ id: frame.id, result: {} });
          }
        });
      },
      end() {},
      async stop() {
        if (!closed) {
          closed = true;
          stopCount += 1;
          resolveDone({ code: 0, signal: null, diagnostic: '' });
        }
      },
    };
  }

  try {
    // Turn 1: cold spawn + initialize -> parked in warm pool
    const out1 = await runDeepSeek('dsh-mock', { cwd: dshHome, prompt: 't1', write: false }, {
      launch: mockLaunch,
      warmPool: pool,
    });
    assert.equal(out1, 'reply-t1');
    assert.equal(spawnCount, 1);
    assert.equal(initializeCount, 1);
    assert.equal(pool.hasIdle(), true);

    // Turn 2: reuses warm worker with 0 extra initialize calls & monotonic JSON-RPC IDs
    const diag2 = [];
    const out2 = await runDeepSeek('dsh-mock', { cwd: dshHome, prompt: 't2', resumeSessionId: 'sess-1', write: false }, {
      launch: mockLaunch,
      warmPool: pool,
      log: (kind, line) => { if (kind === 'diagnostic') diag2.push(line); },
    });
    assert.equal(out2, 'reply-t2');
    assert.equal(spawnCount, 1);
    assert.equal(initializeCount, 1);
    assert.equal(pool.hasIdle(), true);
    assert.ok(diag2.some(l => l.includes('dsh-warm')));
    assert.equal(seenMethods.filter(m => m === 'session/resume').length, 1);
    // IDs on same worker strictly increased (no collision with turn 1 IDs)
    assert.ok(seenIds.every((val, i) => i === 0 || val > seenIds[i - 1]));

    // Modify config file -> fingerprint changes -> Turn 3 discards stale worker and spawns fresh one
    writeFileSync(patchPath, '# updated\n[]\n', 'utf8');
    const out3 = await runDeepSeek('dsh-mock', { cwd: dshHome, prompt: 't3', write: false }, {
      launch: mockLaunch,
      warmPool: pool,
    });
    assert.equal(out3, 'reply-t3');
    assert.equal(spawnCount, 2);
    assert.equal(initializeCount, 2);
    assert.equal(pool.hasIdle(), true);

    // Turn 4 fails -> worker must be disposed, NOT returned to pool
    nextTurnError = true;
    await assert.rejects(
      () => runDeepSeek('dsh-mock', { cwd: dshHome, prompt: 't4', write: false }, { launch: mockLaunch, warmPool: pool }),
      /boom/,
    );
    assert.equal(pool.hasIdle(), false);
    assert.ok(stopCount >= 2);
  } finally {
    await pool.dispose();
    if (prevDshHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevDshHome;
    rmSync(dshHome, { recursive: true, force: true });
  }
});

test('DeepSeek zstd session logs import into native history and context stats', async () => {
  const dshHome = makeTempDshHome();
  const wsDir = mkdtempSync(join(tmpdir(), 'triodock-dsh-ws-'));
  try {
    const sessId = 'session-11111111-2222-3333-4444-555555555555';
    const sessPath = join(dshHome, 'sessions', '--test-ws--', sessId);
    mkdirSync(sessPath, { recursive: true });
    const now = Date.now();
    const lines = [
      JSON.stringify({ type: 'session', version: 4, id: sessId, createdAt: now - 5000, cwd: wsDir, delegationDepth: 0 }),
      JSON.stringify({ type: 'session/title', seq: 1, time: now - 4500, data: { title: '测试 DeepSeek 历史导入' } }),
      JSON.stringify({ type: 'request/context', seq: 2, time: now - 4200, data: { provider: 'yc', model: 'deepseek-v4.1-flash', contextWindow: 128000 } }),
      JSON.stringify({ type: 'user/message', seq: 3, time: now - 4000, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我检查一下当前仓库状态' }] } }),
      JSON.stringify({ type: 'assistant/message', seq: 4, time: now - 2000, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'reasoning', text: 'checking repo' }, { type: 'text', text: '仓库状态正常。' }] }, usage: { inputTokens: 400, outputTokens: 200, cacheReadTokens: 1600, totalTokens: 2200 } } }),
      JSON.stringify({ type: 'tool/call', seq: 5, time: now - 1800, data: { turn: 1, step: 1, callId: 'c1', name: 'pwsh', arguments: JSON.stringify({ command: 'git status' }) } }),
      JSON.stringify({ type: 'tool/result', seq: 6, time: now - 1500, data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'clean' }], isError: false } } }),
    ].join('\n') + '\n';
    writeFileSync(join(sessPath, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(lines, 'utf8')));

    const scanRes = await scanNativeHistory({
      home: dshHome,
      codexRoot: join(dshHome, '_no_codex'),
      claudeRoot: join(dshHome, '_no_claude'),
      opencodeRoot: join(dshHome, '_no_oc'),
      codebuddyRoot: join(dshHome, '_no_cb'),
      deepseekRoot: dshHome,
      previous: [],
    });
    let seq = 0;
    const merged = await mergeNativeHistory(scanRes, {
      home: dshHome,
      workspaces: [],
      previous: [],
      uuid: () => `ws-${++seq}`,
    });
    const dshChats = merged.chats.filter(c => c.agent === 'deepseek');
    assert.equal(dshChats.length, 1);
    assert.equal(dshChats[0].title, '测试 DeepSeek 历史导入');
    assert.equal(dshChats[0].nativeId, sessId);

    const history = await readNativeHistory(dshChats[0]);
    assert.equal(history.items.length, 2);
    assert.equal(history.items[0].role, 'user');
    assert.equal(history.items[1].role, 'assistant');
    assert.equal(history.items[1].text, '仓库状态正常。');
    assert.equal(history.telemetry.inputTokens, 400);
    assert.equal(history.telemetry.outputTokens, 200);
    assert.equal(history.telemetry.cacheReadTokens, 1600);

    const stats = collectContextStats({ engine: 'deepseek', home: dshHome, env: { DSH_HOME: dshHome }, force: true });
    assert.equal(stats.totals.sessions, 1);
    assert.equal(stats.totals.inputTokens, 400);
    assert.equal(stats.totals.outputTokens, 200);
    assert.equal(stats.totals.cacheReadTokens, 1600);
    assert.equal(stats.byEngine.deepseek.sessions, 1);

    const detail = collectContextStats({ engine: 'deepseek', sessionId: sessId, home: dshHome, env: { DSH_HOME: dshHome }, force: true });
    assert.ok(detail.session);
    assert.equal(detail.session.engine, 'deepseek');
    assert.equal(detail.session.context.used, 2000);
    assert.equal(detail.session.stepRecords.length, 1);
    assert.equal(detail.session.execRecords.length, 1);
    assert.equal(detail.session.execRecords[0].prog, 'git');
  } finally {
    rmSync(dshHome, { recursive: true, force: true });
    rmSync(wsDir, { recursive: true, force: true });
  }
});

test('DeepSeek ACP preserves JSON-RPC error.data.details instead of bare Internal error', async () => {
  assert.equal(
    extractDeepSeekRpcErrorMessage({ code: -32603, message: 'Internal error', data: { details: 'pi-ai provider "qnaigc" has no configured model "deepseek/deepseek-v4.1-flash-1017"' } }),
    'pi-ai provider "qnaigc" has no configured model "deepseek/deepseek-v4.1-flash-1017"',
  );
  assert.equal(
    extractDeepSeekRpcErrorMessage({ code: -32603, message: 'Request failed', data: { details: 'rate limit' } }),
    'Request failed: rate limit',
  );
  assert.equal(extractDeepSeekRpcErrorMessage({ code: -32603, message: 'Only message' }), 'Only message');

  const dshHome = makeTempDshHome();
  try {
    const mockLaunch = (_cmd, _args, { onMessage }) => {
      let resolveDone;
      const done = new Promise(resolve => { resolveDone = resolve; });
      return {
        done,
        send(msg) {
          if (msg.method === 'initialize') {
            queueMicrotask(() => onMessage({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: 1,
                agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } },
              },
            }));
          } else if (msg.method === 'session/resume') {
            queueMicrotask(() => onMessage({
              jsonrpc: '2.0',
              id: msg.id,
              error: {
                code: -32603,
                message: 'Internal error',
                data: { details: 'pi-ai provider "qnaigc" has no configured model "deepseek/deepseek-v4.1-flash-1017"' },
              },
            }));
          }
        },
        end() { resolveDone({ code: 0 }); },
        async stop() { resolveDone({ code: 0 }); },
      };
    };

    await assert.rejects(
      () => runDeepSeek('dsh-mock', { cwd: dshHome, prompt: '继续', resumeSessionId: 'sess-old', write: false }, { launch: mockLaunch }),
      err => err.message.includes('has no configured model') && err.message.includes('deepseek/deepseek-v4.1-flash-1017') && err.message.includes('已从 DSH 配置中移除'),
    );
  } finally {
    rmSync(dshHome, { recursive: true, force: true });
  }
});

test('fetchDeepSeekProviderModels clamps oversized maxTokens so DSH compaction keeps message budget', async () => {
  const { fetchDeepSeekProviderModels } = await import('../desktop/deepseek-providers.mjs');
  const res = await fetchDeepSeekProviderModels({
    baseURL: 'https://example.invalid/v1',
    apiKey: 'dummy',
    api: 'openai-completions',
  }, {
    fetchImpl: async () => new Response(JSON.stringify({
      data: [
        { id: 'adaption-style', max_tokens: 1048576 },
        { id: 'equal-limit', context_length: 1048576, max_tokens: 1048576 },
        { id: 'normal-model', context_length: 128000, max_tokens: 8192 },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.models[0], { id: 'adaption-style', name: 'adaption-style', contextWindow: 1048576, maxTokens: 65536 });
  assert.deepEqual(res.models[1], { id: 'equal-limit', name: 'equal-limit', contextWindow: 1048576, maxTokens: 65536 });
  assert.deepEqual(res.models[2], { id: 'normal-model', name: 'normal-model', contextWindow: 128000, maxTokens: 8192 });
});

test('saveDeepSeekProvider clearApiKey preserves shared credential referenced by another provider', async () => {
  const { saveDeepSeekProvider, getDeepSeekProvidersSnapshot } = await import('../desktop/deepseek-providers.mjs');
  const dshHome = makeTempDshHome();
  try {
    await saveDeepSeekProvider({
      id: 'prov-a',
      displayName: 'Prov A',
      api: 'openai-completions',
      baseURL: 'https://a.example.invalid/v1',
      apiKeyEnv: 'SHARED_RELAY_KEY',
      apiKey: 'sk-shared-secret-value',
      models: [{ id: 'm1', name: 'm1' }],
    }, { env: { DSH_HOME: dshHome }, home: dshHome });

    await saveDeepSeekProvider({
      id: 'prov-b',
      displayName: 'Prov B',
      api: 'openai-completions',
      baseURL: 'https://b.example.invalid/v1',
      apiKeyEnv: 'SHARED_RELAY_KEY',
      models: [{ id: 'm2', name: 'm2' }],
    }, { env: { DSH_HOME: dshHome }, home: dshHome });

    // Clearing prov-a must NOT delete SHARED_RELAY_KEY since prov-b still references it.
    await saveDeepSeekProvider({
      id: 'prov-a',
      displayName: 'Prov A',
      api: 'openai-completions',
      baseURL: 'https://a.example.invalid/v1',
      apiKeyEnv: 'SHARED_RELAY_KEY',
      clearApiKey: true,
      models: [{ id: 'm1', name: 'm1' }],
    }, { env: { DSH_HOME: dshHome }, home: dshHome });

    const snap = await getDeepSeekProvidersSnapshot({ env: { DSH_HOME: dshHome }, home: dshHome });
    const provB = snap.providers.find(p => p.id === 'prov-b');
    assert.equal(provB?.hasApiKey, true);
  } finally {
    rmSync(dshHome, { recursive: true, force: true });
  }
});

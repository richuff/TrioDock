import assert from 'node:assert/strict';
import test from 'node:test';
import { extractClaudeTurnCost, formatClaudeError, runClaude } from '../desktop/adapters/claude.mjs';
import {
  buildClaudeProviderEnv,
  deleteClaudeProvider,
  getClaudeProvidersSnapshot,
  normalizeClaudeBaseUrl,
  resolveActiveClaudeProvider,
  saveClaudeProvider,
  setActiveClaudeProvider,
  testClaudeProviderConnection,
} from '../desktop/claude-providers.mjs';

test('runClaude supports local config without key and routes stdio tool approvals', async () => {
  let capturedArgs;
  let capturedEnv;
  const sent = [];
  let onMessage;
  let resolveDone;
  const done = new Promise(resolve => { resolveDone = resolve; });

  const launch = (_file, args, options) => {
    capturedArgs = args;
    capturedEnv = options.env;
    onMessage = options.onMessage;
    return {
      done,
      send(frame) {
        sent.push(frame);
        if (frame.type === 'user') {
          onMessage({ type: 'system', subtype: 'init', session_id: 'claude-sess-1' });
          onMessage({
            type: 'control_request',
            request_id: 'req-1',
            request: {
              subtype: 'can_use_tool',
              tool_name: 'Write',
              tool_use_id: 'tool-1',
              input: { file_path: 'a.txt', content: 'hi' },
              description: 'Write a.txt',
            },
          });
        } else if (frame.type === 'control_response' && frame.response?.request_id === 'req-1') {
          onMessage({
            type: 'assistant',
            message: { id: 'm1', content: [{ type: 'text', text: 'Done!' }] },
          });
          onMessage({ type: 'result', subtype: 'success', result: 'Done!', is_error: false });
          resolveDone({ code: 0, signal: null, diagnostic: '' });
        }
      },
      end() {},
      stop() {},
    };
  };

  let approvalRequest;
  const result = await runClaude('claude.exe', {
    cwd: process.cwd(),
    prompt: 'Create a.txt',
    write: true,
    review: 'request-review',
    modelId: 'sonnet',
    effort: 'high',
  }, {
    launch,
    stream: { claude() {} },
    session() {},
    output() {},
    log() {},
    cancel() {},
    approval(detail, reply) {
      approvalRequest = detail;
      reply(true);
    },
  }, '');

  assert.equal(result, 'Done!');
  assert.equal(capturedArgs[capturedArgs.indexOf('--max-turns') + 1], '200');
  assert.ok(!capturedArgs.includes('--bare'));
  assert.ok(!capturedArgs.includes('--restricted'));
  assert.ok(capturedArgs.includes('--permission-prompt-tool'));
  assert.ok(capturedArgs.includes('stdio'));
  assert.ok(capturedArgs.includes('--effort'));
  assert.equal(approvalRequest.method, 'claude/Write');
  assert.equal(approvalRequest.command, 'a.txt');
  assert.equal(sent[0].type, 'control_request');
  assert.equal(sent[0].request.subtype, 'initialize');
  assert.equal(sent.at(-1).response.response.behavior, 'allow');
  assert.equal(capturedEnv.ANTHROPIC_API_KEY, process.env.ANTHROPIC_API_KEY);
});

test('extractClaudeTurnCost extracts USD cost and tokens, and unhandled control_request returns error', async () => {
  const cost = extractClaudeTurnCost({
    total_cost_usd: 0.04231,
    duration_ms: 8200,
    usage: { input_tokens: 15000, output_tokens: 600, cache_read_input_tokens: 4000 },
    modelUsage: { 'claude-sonnet-4': {} },
  });
  assert.deepEqual(cost, {
    credits: null,
    costUsd: 0.04231,
    inputTokens: 15000,
    outputTokens: 600,
    cacheReadTokens: 4000,
    inputIncludesCache: false,
    durationMs: 8200,
    model: 'claude-sonnet-4',
  });

  const sent = [];
  let recordedCost = null;
  await runClaude('claude.exe', {
    cwd: process.cwd(),
    prompt: 'hi',
    write: true,
    review: 'request-review',
  }, {
    launch: (_file, _args, opts) => {
      queueMicrotask(() => {
        opts.onMessage({ type: 'system', subtype: 'init', session_id: 'c-2' });
        opts.onMessage({ type: 'control_request', request_id: 'unhandled-1', request: { subtype: 'hook_callback' } });
        opts.onMessage({
          type: 'result', subtype: 'success', result: 'ok', is_error: false,
          total_cost_usd: 0.01, usage: { input_tokens: 100, output_tokens: 10 },
        });
      });
      return {
        done: Promise.resolve({ code: 0, signal: null, diagnostic: '' }),
        send: frame => sent.push(frame),
        end() {},
        stop() {},
      };
    },
    stream: { claude() {} },
    session() {},
    cost: c => { recordedCost = c; },
    output() {},
    log() {},
    cancel() {},
    approval() {},
  }, '');
  const errReply = sent.find(f => f.type === 'control_response' && f.response?.request_id === 'unhandled-1');
  assert.equal(errReply?.response?.subtype, 'error');
  assert.equal(recordedCost?.costUsd, 0.01);

  let resumeCalled = null;
  await assert.rejects(
    runClaude('claude.exe', { cwd: process.cwd(), prompt: 'refactor', write: true, review: 'full-access', policy: { access: 'full-access' } }, {
      launch: (_file, _args, opts) => {
        queueMicrotask(() => {
          opts.onMessage({ type: 'system', subtype: 'init', session_id: 'c-max-1' });
          opts.onMessage({ type: 'result', subtype: 'error_max_turns', is_error: true, errors: ['Max turns (200) exceeded'] });
        });
        return { done: Promise.resolve({ code: 0, signal: null, diagnostic: '' }), send() {}, end() {}, stop() {} };
      },
      stream: { claude() {} },
      session() {},
      resumeSupport: (ok, transport) => { resumeCalled = { ok, transport }; },
      output() {},
      log() {},
      cancel() {},
    }, ''),
    /已达到单轮最大工具步数上限（Max turns \(200\) exceeded）/,
  );
  assert.deepEqual(resumeCalled, { ok: true, transport: 'stream-json' });
});

test('extractClaudeTurnCost drops bogus cumulative total_cost_usd on zero-token and resumed turns', () => {
  // Zero-token failed /compact turn must never record historical session total_cost_usd
  assert.deepEqual(
    extractClaudeTurnCost({
      total_cost_usd: 3014.98893,
      duration_ms: 334,
      duration_api_ms: 0,
      usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      modelUsage: { 'claude-sonnet-4-5': {} },
    }, { resumed: true }),
    {
      credits: null,
      costUsd: null,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      durationApiMs: 0,
      inputIncludesCache: false,
      durationMs: 334,
      model: 'claude-sonnet-4-5',
    },
  );

  // Resumed turn with real tokens moves cumulative total_cost_usd to sessionCostUsd
  assert.deepEqual(
    extractClaudeTurnCost({
      total_cost_usd: 12.34567,
      duration_ms: 2100,
      duration_api_ms: 1900,
      usage: { input_tokens: 500, output_tokens: 120 },
      modelUsage: { 'claude-sonnet-4-5': {} },
    }, { resumed: true }),
    {
      credits: null,
      costUsd: null,
      sessionCostUsd: 12.34567,
      inputTokens: 500,
      outputTokens: 120,
      cacheReadTokens: null,
      durationApiMs: 1900,
      inputIncludesCache: false,
      durationMs: 2100,
      model: 'claude-sonnet-4-5',
    },
  );
});

test('claude-providers CRUD, encryption masking, env injection, redaction, and connection probe', async () => {
  const map = new Map();
  const store = {
    get: (k, d) => (map.has(k) ? map.get(k) : d),
    set: (k, v) => map.set(k, v),
  };
  const secretBox = {
    isAvailable: () => true,
    encrypt: plain => `enc:${Buffer.from(plain, 'utf8').toString('base64')}`,
    decrypt: cipher => Buffer.from(cipher.replace(/^enc:/, ''), 'base64').toString('utf8'),
  };

  assert.equal(normalizeClaudeBaseUrl('https://open.bigmodel.cn/api/anthropic///'), 'https://open.bigmodel.cn/api/anthropic');
  assert.throws(() => normalizeClaudeBaseUrl('ftp://invalid.example'), /仅支持 http/);

  const snap1 = saveClaudeProvider(store, secretBox, {
    id: 'bigmodel',
    displayName: '智谱 BigModel',
    baseURL: 'https://open.bigmodel.cn/api/anthropic/',
    authMode: 'auth_token',
    apiKey: 'sk-zhipu-supersecret-99',
    defaultModel: 'glm-5.1',
    sonnetModel: 'glm-5.1',
    haikuModel: 'glm-4.5-air',
    models: [{ id: 'glm-5.1', name: 'GLM-5.1' }],
    setActive: true,
  });
  assert.equal(snap1.activeId, 'bigmodel');
  assert.equal(snap1.providers[0].apiKeyPreview, 'sk-***99');
  assert.equal(JSON.stringify(snap1).includes('sk-zhipu-supersecret-99'), false);

  // Edit without re-entering apiKey preserves existing encrypted token
  const snap2 = saveClaudeProvider(store, secretBox, {
    id: 'bigmodel',
    displayName: '智谱 BigModel Pro',
    baseURL: 'https://open.bigmodel.cn/api/anthropic',
    authMode: 'auth_token',
    defaultModel: 'glm-5.1',
  });
  assert.equal(snap2.providers[0].hasApiKey, true);
  assert.equal(snap2.providers[0].apiKeyPreview, 'sk-***99');

  const active = resolveActiveClaudeProvider(store, secretBox);
  assert.equal(active.token, 'sk-zhipu-supersecret-99');
  const injectedEnv = buildClaudeProviderEnv(active);
  assert.equal(injectedEnv.ANTHROPIC_BASE_URL, 'https://open.bigmodel.cn/api/anthropic');
  assert.equal(injectedEnv.ANTHROPIC_AUTH_TOKEN, 'sk-zhipu-supersecret-99');
  assert.equal(injectedEnv.ANTHROPIC_MODEL, 'glm-5.1');
  assert.equal(injectedEnv.ANTHROPIC_DEFAULT_SONNET_MODEL, 'glm-5.1');
  assert.equal(injectedEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'glm-4.5-air');

  // Verify runClaude injects provider env and redacts provider token on error
  let capturedEnv = null;
  await assert.rejects(
    runClaude('claude.exe', { cwd: process.cwd(), prompt: 'hi', write: false }, {
      claudeProvider: active,
      launch: (_file, _args, opts) => {
        capturedEnv = opts.env;
        queueMicrotask(() => opts.onMessage({
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          errors: ['auth failed for sk-zhipu-supersecret-99'],
        }));
        return { done: Promise.resolve({ code: 1, signal: null, diagnostic: '' }), send() {}, end() {}, stop() {} };
      },
      stream: { claude() {} },
      session() {},
      output() {},
      log() {},
      cancel() {},
    }, 'legacy-key-should-be-cleared'),
    err => err.message.includes('[REDACTED]') && !err.message.includes('sk-zhipu-supersecret-99'),
  );
  assert.equal(capturedEnv.ANTHROPIC_BASE_URL, 'https://open.bigmodel.cn/api/anthropic');
  assert.equal(capturedEnv.ANTHROPIC_AUTH_TOKEN, 'sk-zhipu-supersecret-99');
  assert.equal(capturedEnv.ANTHROPIC_API_KEY, undefined);

  // Connection test falls back from /v1/models (404) -> /models (200)
  const seenUrls = [];
  const probe = await testClaudeProviderConnection({
    id: 'bigmodel',
    baseURL: 'https://open.bigmodel.cn/api/anthropic',
    authMode: 'auth_token',
  }, {
    store,
    secretBox,
    fetchImpl: async (url, init) => {
      seenUrls.push({ url, auth: init.headers.Authorization });
      if (url.endsWith('/v1/models')) return new Response('not found', { status: 404 });
      return new Response(JSON.stringify({ data: [{ id: 'glm-5.1', display_name: 'GLM 5.1' }] }), { status: 200 });
    },
  });
  assert.equal(probe.ok, true);
  assert.equal(seenUrls.length, 2);
  assert.equal(seenUrls[0].auth, 'Bearer sk-zhipu-supersecret-99');
  assert.equal(probe.models[0].id, 'glm-5.1');

  // Switching to default clears activeId; deleting active clears activeId
  const snapDefault = setActiveClaudeProvider(store, secretBox, '');
  assert.equal(snapDefault.activeId, '');
  assert.equal(getClaudeProvidersSnapshot(store, secretBox).providers[0].isActive, false);
  setActiveClaudeProvider(store, secretBox, 'bigmodel');
  const snapDeleted = deleteClaudeProvider(store, secretBox, 'bigmodel');
  assert.equal(snapDeleted.activeId, '');
  assert.equal(snapDeleted.providers.length, 0);

  // Friendly Chinese actionable error hints
  assert.match(formatClaudeError('Error during compaction: Not logged in · Please run /login'), /供应商/);
  assert.match(formatClaudeError('401 authentication_error'), /Bearer \/ x-api-key/);
  assert.match(formatClaudeError('429 rate_limit_exceeded'), /速率限制/);
  assert.match(formatClaudeError('model_not_found: foo'), /映射/);
  assert.match(formatClaudeError('fetch failed', { hasActiveProvider: true }), /Base URL/);
});

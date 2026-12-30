import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexEnvironment } from '../desktop/codex-profile.mjs';
import {
  buildCodexProviderArgs,
  buildCodexProviderEnv,
  deleteCodexProvider,
  importCodexProvidersFromHome,
  normalizeCodexBaseUrl,
  resolveActiveCodexProvider,
  saveCodexProvider,
  setActiveCodexProvider,
  syncCodexRunnerConfig,
  testCodexProviderConnection,
} from '../desktop/codex-providers.mjs';
import { createBalanceService } from '../desktop/usage.mjs';
import { runCodex } from '../desktop/adapters/codex.mjs';

test('codex-providers CRUD, TOML args, env isolation, redaction, and probe fallback', async () => {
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

  assert.equal(normalizeCodexBaseUrl('https://openrouter.ai/api/v1///'), 'https://openrouter.ai/api/v1');
  assert.throws(() => normalizeCodexBaseUrl('ftp://invalid.example'), /仅支持 http/);

  const snap1 = saveCodexProvider(store, secretBox, {
    id: 'my-relay',
    displayName: 'My Relay',
    baseURL: 'https://relay.example.com/v1/',
    wireApi: 'responses',
    authMode: 'env_key',
    apiKey: 'sk-codex-supersecret-42',
    defaultModel: 'gpt-5.2-codex',
    models: [{ id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex' }],
    setActive: true,
  });
  assert.equal(snap1.activeId, 'my-relay');
  assert.equal(snap1.providers[0].apiKeyPreview, 'sk-***42');
  assert.equal(JSON.stringify(snap1).includes('sk-codex-supersecret-42'), false);

  // Partial update preserves token and models
  const snap2 = saveCodexProvider(store, secretBox, {
    id: 'my-relay',
    displayName: 'My Relay Pro',
    baseURL: 'https://relay.example.com/v1',
    wireApi: 'responses',
    authMode: 'env_key',
  });
  assert.equal(snap2.providers[0].hasApiKey, true);
  assert.equal(snap2.providers[0].defaultModel, 'gpt-5.2-codex');
  assert.equal(snap2.providers[0].models.length, 1);

  const active = resolveActiveCodexProvider(store, secretBox);
  const args = buildCodexProviderArgs(active);
  assert.ok(args.includes('model_provider="my-relay"'));
  assert.ok(args.some(a => a.startsWith('model_providers."my-relay"={') && a.includes('env_key = "TRIODOCK_CODEX_API_KEY"') && a.includes('requires_openai_auth = false')));
  assert.ok(args.includes('model="gpt-5.2-codex"'));
  assert.deepEqual(buildCodexProviderEnv(active), { TRIODOCK_CODEX_API_KEY: 'sk-codex-supersecret-42' });

  // codexEnvironment strips inherited TRIODOCK_CODEX_API_KEY when switching back to default
  const profile = mkdtempSync(join(tmpdir(), 'triodock-codex-prof-'));
  try {
    const cleanEnv = codexEnvironment(profile, { TRIODOCK_CODEX_API_KEY: 'stale-secret', OPENAI_API_KEY: 'stale-openai' });
    assert.equal(cleanEnv.TRIODOCK_CODEX_API_KEY, undefined);
    assert.equal(cleanEnv.OPENAI_API_KEY, undefined);

    // runCodex injects args & env and redacts token on error
    let capturedArgs = null;
    let capturedEnv = null;
    await assert.rejects(
      runCodex('codex.exe', { cwd: profile, prompt: 'hi', write: false }, {
        codexProvider: active,
        launch: (_file, a, opts) => {
          capturedArgs = a;
          capturedEnv = opts.env;
          let resolveDone;
          const done = new Promise(r => { resolveDone = r; });
          queueMicrotask(() => opts.onMessage({
            id: 1,
            error: { message: '401 invalid key sk-codex-supersecret-42' },
          }));
          return {
            done,
            send() {},
            end() { resolveDone({ code: 1, signal: null, diagnostic: '' }); },
            stop() { resolveDone({ code: 1, signal: null, diagnostic: '' }); },
          };
        },
        stream: { codex() {} },
        session() {},
        output() {},
        log() {},
        cancel() {},
      }, null, profile),
      err => err.message.includes('[REDACTED]') && !err.message.includes('sk-codex-supersecret-42'),
    );
    assert.ok(capturedArgs.includes('model_provider="my-relay"'));
    assert.equal(capturedEnv.TRIODOCK_CODEX_API_KEY, 'sk-codex-supersecret-42');
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }

  // Probe falls back from /v1/models (404) -> /models (200)
  const seen = [];
  const probe = await testCodexProviderConnection({
    id: 'my-relay',
    baseURL: 'https://relay.example.com',
    authMode: 'env_key',
  }, {
    store,
    secretBox,
    fetchImpl: async (url, init) => {
      seen.push({ url, auth: init.headers.Authorization });
      if (url.endsWith('/v1/models')) return new Response('missing', { status: 404 });
      return new Response(JSON.stringify({ data: [{ id: 'gpt-5.2-codex' }] }), { status: 200 });
    },
  });
  assert.equal(probe.ok, true);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].auth, 'Bearer sk-codex-supersecret-42');
  assert.equal(probe.models[0].id, 'gpt-5.2-codex');

  // Local proxy without key works cleanly
  saveCodexProvider(store, secretBox, {
    id: 'local-proxy',
    displayName: 'CC-Switch',
    baseURL: 'http://127.0.0.1:15721/v1',
    wireApi: 'responses',
    authMode: 'none',
    setActive: true,
  });
  const local = resolveActiveCodexProvider(store, secretBox);
  assert.deepEqual(buildCodexProviderEnv(local), {});
  assert.ok(!buildCodexProviderArgs(local).some(a => a.includes('env_key')));

  // Switch back to default & delete clears activeId
  assert.equal(setActiveCodexProvider(store, secretBox, '').activeId, '');
  setActiveCodexProvider(store, secretBox, 'local-proxy');
  assert.equal(deleteCodexProvider(store, secretBox, 'local-proxy').activeId, '');
});

test('syncCodexRunnerConfig, importCodexProvidersFromHome, and balance badge override', async () => {
  const root = mkdtempSync(join(tmpdir(), 'triodock-codex-sync-'));
  const runnerDir = join(root, 'codex-runner');
  const fakeHome = join(root, 'home');
  try {
    // 1. sync writes managed config.toml without plaintext key
    const syncRes = syncCodexRunnerConfig(runnerDir, {
      id: 'jarvis',
      displayName: '贾维斯中转',
      baseURL: 'http://127.0.0.1:15721/v1',
      wireApi: 'responses',
      authMode: 'env_key',
      token: 'sk-never-write-to-toml-123',
      defaultModel: 'gpt-6.3-astra',
    });
    assert.equal(syncRes.updated, true);
    const toml = readFileSync(join(runnerDir, 'config.toml'), 'utf8');
    assert.ok(toml.includes('model_provider = "jarvis"'));
    assert.ok(toml.includes('env_key = "TRIODOCK_CODEX_API_KEY"'));
    assert.equal(toml.includes('sk-never-write-to-toml-123'), false);

    // 2. clearing removes managed config.toml
    const clearRes = syncCodexRunnerConfig(runnerDir, null);
    assert.equal(clearRes.removed, true);
    assert.equal(existsSync(join(runnerDir, 'config.toml')), false);

    // 3. unmanaged user config.toml is never deleted
    mkdirSync(runnerDir, { recursive: true });
    writeFileSync(join(runnerDir, 'config.toml'), 'model = "user-owned"\n', 'utf8');
    const skipRes = syncCodexRunnerConfig(runnerDir, null);
    assert.equal(skipRes.updated, false);
    assert.equal(existsSync(join(runnerDir, 'config.toml')), true);

    // 4. importCodexProvidersFromHome parses providers and hides inline bearer tokens
    mkdirSync(join(fakeHome, '.codex'), { recursive: true });
    writeFileSync(join(fakeHome, '.codex', 'config.toml'), [
      'model = "gpt-6.3-astra"',
      '[model_providers.custom]',
      'name = "贾维斯"',
      'base_url = "http://127.0.0.1:15721/v1"',
      'wire_api = "responses"',
      'experimental_bearer_token = "SECRET_SHOULD_NOT_LEAK"',
      '',
    ].join('\n'), 'utf8');
    const imported = importCodexProvidersFromHome(fakeHome);
    assert.equal(imported.providers.length, 1);
    assert.equal(imported.providers[0].id, 'custom');
    assert.equal(imported.providers[0].baseURL, 'http://127.0.0.1:15721/v1');
    assert.equal(imported.providers[0].hasInlineToken, true);
    assert.equal(imported.providers[0].defaultModel, 'gpt-6.3-astra');
    assert.equal(JSON.stringify(imported).includes('SECRET_SHOULD_NOT_LEAK'), false);

    // 5. balance service overrides PLUS badge when custom Codex provider is active
    const bs = createBalanceService({
      home: fakeHome,
      getCodexProvider: () => ({ id: 'jarvis', displayName: '贾维斯中转', baseURL: 'http://127.0.0.1:15721/v1' }),
    });
    const bal = await bs.getOne('codex', { force: true });
    assert.equal(bal.ok, true);
    assert.equal(bal.source, 'codex-provider');
    assert.equal(bal.plan, '贾维斯中转');
    assert.equal(JSON.stringify(bal).toLowerCase().includes('plus"'), false);
    bs.invalidate('codex');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

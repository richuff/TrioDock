import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createBalanceService,
  fetchAntigravityBalance,
  fetchClaudeBalance,
  fetchCodeBuddyBalance,
  fetchCodexBalance,
  fetchDeepSeekBalance,
  fetchOpenCodeBalance,
} from '../desktop/usage.mjs';

function makeTempHome() {
  return mkdtempSync(join(tmpdir(), 'triodock-usage-'));
}

test('fetchCodexBalance reads latest rate_limits window from rollout JSONL', () => {
  const home = makeTempHome();
  try {
    const dir = join(home, '.codex', 'sessions', '2026', '12', '26');
    mkdirSync(dir, { recursive: true });
    const resetSec = Math.floor(Date.now() / 1000) + 7200;
    const lines = [
      JSON.stringify({ timestamp: '2026-12-26T08:00:00Z', type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: 40, window_minutes: 300, resets_at: resetSec }, plan_type: 'plus' } } }),
      JSON.stringify({ timestamp: '2026-12-26T10:00:00Z', type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: 12, window_minutes: 300, resets_at: resetSec }, secondary: { used_percent: 82, window_minutes: 10080, resets_at: resetSec + 86400 }, credits: { balance: '5.5' }, plan_type: 'plus' } } }),
    ];
    writeFileSync(join(dir, 'rollout-1.jsonl'), lines.join('\n'));
    const res = fetchCodexBalance({ home });
    assert.equal(res.ok, true);
    assert.equal(res.isOfficial, true);
    assert.equal(res.badge, '5h 88% · 周 18%');
    assert.equal(res.status, 'warn');
    assert.equal(res.bars.length, 2);
    assert.equal(res.bars[0].remainPct, 88);
    assert.equal(res.bars[1].remainPct, 18);
    assert.ok(res.details.some(d => d.label === 'Credits 余额' && d.value === '5.5'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('fetchOpenCodeBalance counts today UTC free model requests from SQLite', () => {
  const home = makeTempHome();
  try {
    const dir = join(home, '.local', 'share', 'opencode');
    mkdirSync(dir, { recursive: true });
    const dbPath = join(dir, 'opencode.db');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE session_message (type TEXT, data TEXT, time_created INTEGER)');
    const now = Date.now();
    const stmt = db.prepare('INSERT INTO session_message (type, data, time_created) VALUES (?, ?, ?)');
    stmt.run('assistant', JSON.stringify({ model: { providerID: 'opencode', id: 'deepseek-v4.1-flash-free' }, finish: 'stop' }), now);
    stmt.run('assistant', JSON.stringify({ model: { providerID: 'opencode', id: 'big-pickle' }, finish: 'stop' }), now);
    stmt.run('assistant', JSON.stringify({ model: { providerID: 'opencode', id: 'paid-model' }, finish: 'stop' }), now);
    stmt.run('assistant', JSON.stringify({ model: { providerID: 'opencode', id: 'deepseek-v4.1-flash-free' }, finish: null }), now);
    db.close();
    const res = fetchOpenCodeBalance({ home });
    assert.equal(res.ok, true);
    assert.equal(res.isOfficial, false);
    assert.equal(res.badge, '2/~200');
    assert.equal(res.bars[0].mode, 'used');
    assert.equal(res.bars[0].used, 2);
    assert.equal(res.bars[0].usedPct, 1);
    assert.equal(res.details.length, 2);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('fetchOpenCodeBalance marks bar usedPct=100 and over-limit summary when exceeding ~200', () => {
  const home = makeTempHome();
  try {
    const dir = join(home, '.local', 'share', 'opencode');
    mkdirSync(dir, { recursive: true });
    const dbPath = join(dir, 'opencode.db');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE session_message (type TEXT, data TEXT, time_created INTEGER)');
    const now = Date.now();
    const stmt = db.prepare('INSERT INTO session_message (type, data, time_created) VALUES (?, ?, ?)');
    const payload = JSON.stringify({ model: { providerID: 'opencode', id: 'deepseek-v4.1-flash-free' }, finish: 'stop' });
    for (let i = 0; i < 215; i++) stmt.run('assistant', payload, now - i);
    db.close();
    const res = fetchOpenCodeBalance({ home });
    assert.equal(res.ok, true);
    assert.equal(res.badge, '215/~200');
    assert.equal(res.status, 'danger');
    assert.equal(res.bars[0].mode, 'used');
    assert.equal(res.bars[0].used, 215);
    assert.equal(res.bars[0].remain, 0);
    assert.equal(res.bars[0].usedPct, 100);
    assert.equal(res.bars[0].remainPct, 0);
    assert.match(res.summary, /超出社区估测/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('fetchOpenCodeBalance calibrates from historical free-limit hits and flags live limit hit', () => {
  const home = makeTempHome();
  try {
    const dir = join(home, '.local', 'share', 'opencode');
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(join(dir, 'opencode.db'));
    db.exec('CREATE TABLE session_message (type TEXT, data TEXT, time_created INTEGER)');
    const stmt = db.prepare('INSERT INTO session_message (type, data, time_created) VALUES (?, ?, ?)');
    const dayMs = 86_400_000;
    const now = Date.now();
    const utcToday = Math.floor(now / dayMs) * dayMs;
    const okMsg = JSON.stringify({ model: { providerID: 'opencode', id: 'deepseek-v4.1-flash-free' }, finish: 'stop', tokens: { input: 1000, output: 200, cache: { read: 5000 } } });
    const errMsg = JSON.stringify({ model: { providerID: 'opencode', id: 'deepseek-v4.1-flash-free' }, finish: null, error: { type: 'provider.free-limit', message: 'Free usage limit reached.' } });

    // Yesterday hit at 250 requests
    for (let i = 0; i < 250; i++) stmt.run('assistant', okMsg, utcToday - dayMs + 1000 + i);
    stmt.run('assistant', errMsg, utcToday - dayMs + 5000);
    // Today hit at 120 requests
    for (let i = 0; i < 120; i++) stmt.run('assistant', okMsg, utcToday + 1000 + i);
    stmt.run('assistant', errMsg, utcToday + 5000);
    db.close();

    const res = fetchOpenCodeBalance({ home });
    assert.equal(res.ok, true);
    assert.equal(res.status, 'danger');
    assert.equal(res.badge, '已触限 (120)');
    assert.equal(res.bars[0].usedPct, 100);
    assert.equal(res.bars[0].remainPct, 0);
    assert.match(res.summary, /已触达免费上限/);
    assert.ok(res.details.some(d => d.label === '今日触限'));
    assert.ok(res.details.some(d => d.label === '历史中位上限'));
    assert.ok(res.details.some(d => d.label === '今日 Token'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('fetchClaudeBalance parses BigModel Coding Plan quota and falls back to local JSONL', async () => {
  const home = makeTempHome();
  try {
    mkdirSync(join(home, '.claude', 'projects', 'p1'), { recursive: true });
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({
      env: { ANTHROPIC_BASE_URL: 'https://open.bigmodel.cn/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'secret-token-xyz' },
    }));
    const mockOk = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        code: 200,
        data: {
          level: 'lite',
          limits: [
            { type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 2000, currentValue: 200, remaining: 1800, percentage: 10 },
            { type: 'CREDIT_LIMIT', unit: 6, number: 1, usage: 2000, currentValue: 2000, remaining: 0, percentage: 100, nextResetTime: Date.now() + 86400000 },
          ],
        },
      }),
    });
    const okRes = await fetchClaudeBalance({ home, fetchImpl: mockOk });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.isOfficial, true);
    assert.equal(okRes.badge, '周剩 0%');
    assert.equal(okRes.status, 'danger');
    assert.equal(okRes.bars.length, 2);
    assert.ok(!JSON.stringify(okRes).includes('secret-token-xyz'));

    // Fallback to local JSONL when API returns 500
    writeFileSync(join(home, '.claude', 'projects', 'p1', 'chat.jsonl'), [
      JSON.stringify({ timestamp: new Date().toISOString(), uuid: 'u1', message: { id: 'm1', model: 'glm-5.3', usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 5000 } } }),
      JSON.stringify({ timestamp: new Date().toISOString(), uuid: 'u2', message: { id: 'm2', model: '<synthetic>', usage: { input_tokens: 9999, output_tokens: 9999 } } }),
    ].join('\n'));
    const fbRes = await fetchClaudeBalance({ home, fetchImpl: async () => ({ ok: false, status: 500, json: async () => null }) });
    assert.equal(fbRes.ok, true);
    assert.equal(fbRes.isOfficial, false);
    assert.equal(fbRes.source, 'claude-local-jsonl');
    assert.equal(fbRes.badge, '今 1.5K');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('fetchCodeBuddyBalance queries personal credits and scrubs secrets on error', async () => {
  const home = makeTempHome();
  try {
    const authDir = join(home, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth');
    mkdirSync(authDir, { recursive: true });
    writeFileSync(join(authDir, 'Tencent-Cloud.coding-copilot.info'), JSON.stringify({
      auth: { accessToken: 'super-secret-cb-token-1234' },
      account: { uid: 'private-uid-9999', nickname: 'PrivateNick' },
    }));
    const okRes = await fetchCodeBuddyBalance({
      home,
      fetchImpl: async () => ({
        status: 200,
        text: async () => JSON.stringify({
          code: 0,
          data: { Packages: [{ PackageCode: 'PKG_BASE', CycleTotalCapacity: 1000, CycleRemainCapacity: 600 }] },
        }),
      }),
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.badge, '600 积分');
    assert.equal(okRes.bars[0].remainPct, 60);
    assert.ok(!JSON.stringify(okRes).includes('super-secret-cb-token-1234'));
    assert.ok(!JSON.stringify(okRes).includes('private-uid-9999'));
    assert.ok(!JSON.stringify(okRes).includes('PrivateNick'));

    const errRes = await fetchCodeBuddyBalance({
      home,
      fetchImpl: async () => ({
        status: 401,
        text: async () => JSON.stringify({ code: 401, message: 'invalid token super-secret-cb-token-1234' }),
      }),
    });
    assert.equal(errRes.ok, false);
    assert.equal(errRes.badge, '登录过期');
    assert.ok(!errRes.error.includes('super-secret-cb-token-1234'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('fetchAntigravityBalance falls back to local transcript usage when CLI absent', async () => {
  const home = makeTempHome();
  try {
    const logDir = join(home, '.gemini', 'antigravity', 'brain', 'abc', '.system_generated', 'logs');
    mkdirSync(logDir, { recursive: true });
    writeFileSync(join(logDir, 'transcript.jsonl'), JSON.stringify({
      timestamp: new Date().toISOString(),
      input_tokens: 2000,
      cache_read_tokens: 8000,
      output_tokens: 500,
      model: 'gemini-4-neon',
    }));
    const res = await fetchAntigravityBalance({ home, env: {}, command: null });
    assert.equal(res.ok, true);
    assert.equal(res.isOfficial, false);
    assert.equal(res.badge, '今 2.5K');
    assert.ok(res.details.some(d => d.label === 'gemini-4-neon'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('fetchAntigravityBalance parses RetrieveUserQuotaSummary from explicitly injected loopback LS env', async () => {
  const home = makeTempHome();
  try {
    const res = await fetchAntigravityBalance({
      home,
      env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:41234', ANTIGRAVITY_CSRF_TOKEN: 'test-csrf-token' },
      fetchImpl: async url => {
        assert.ok(url.startsWith('http://127.0.0.1:41234/exa.language_server_pb.LanguageServerService/'));
        return {
          ok: true,
          json: async () => ({
            response: {
              groups: [
                {
                  displayName: 'Gemini',
                  buckets: [
                    { displayName: '5小时', quotaInfo: { remainingFraction: 0.72, resetTime: new Date(Date.now() + 7200_000).toISOString() } },
                    { displayName: '每周', quotaInfo: { remainingFraction: 0.19, resetTime: new Date(Date.now() + 86400_000).toISOString() } },
                  ],
                },
              ],
            },
          }),
        };
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.isOfficial, true);
    assert.equal(res.source, 'agy-ls');
    assert.equal(res.badge, 'Gemini 19%');
    assert.equal(res.status, 'warn');
    assert.equal(res.bars.length, 2);
    assert.equal(res.bars[0].label, 'Gemini · 5小时');
    assert.equal(res.bars[1].remainPct, 19);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('fetchDeepSeekBalance returns loginUrl when missing key and parses official balance API when present', async () => {
  const home = makeTempHome();
  try {
    const missing = await fetchDeepSeekBalance({ home, env: {} });
    assert.equal(missing.ok, false);
    assert.equal(missing.needsLogin, true);
    assert.equal(missing.badge, '去登录');
    assert.equal(missing.loginUrl, 'https://platform.deepseek.com/usage');

    const okRes = await fetchDeepSeekBalance({
      home,
      env: { DEEPSEEK_API_KEY: 'sk-test-ds-key' },
      fetchImpl: async (url, init) => {
        assert.equal(url, 'https://api.deepseek.com/user/balance');
        assert.equal(init.headers.Authorization, 'Bearer sk-test-ds-key');
        return {
          ok: true,
          json: async () => ({
            is_available: true,
            balance_infos: [
              { currency: 'CNY', total_balance: '18.50', granted_balance: '2.00', topped_up_balance: '16.50' },
            ],
          }),
        };
      },
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.badge, '¥18.5');
    assert.equal(okRes.status, 'ok');
    assert.equal(okRes.source, 'deepseek-billing');

    // DSH Account Platform grant via x-dsh-auth-token takes priority
    mkdirSync(join(home, '.dsh'), { recursive: true });
    writeFileSync(join(home, '.dsh', '.credentials.yaml'), [
      'version: 1',
      'records:',
      '  deepseek-account-platform/default:',
      '    kind: bearer',
      '    payload:',
      '      token: fake-account-tok',
      '      issuer: https://platform.deepseek.com',
      '',
    ].join('\n'), 'utf8');
    const acctRes = await fetchDeepSeekBalance({
      home,
      env: {},
      fetchImpl: async (url, init) => {
        assert.equal(url, 'https://platform.deepseek.com/api/v0/users/get_user_summary');
        assert.equal(init.headers['x-dsh-auth-token'], 'fake-account-tok');
        return {
          ok: true,
          json: async () => ({
            code: 0,
            data: {
              biz_code: 0,
              biz_data: {
                normal_wallets: [{ currency: 'CNY', balance: '0.250266' }],
                bonus_wallets: [{ currency: 'CNY', balance: '0' }],
                total_costs: [{ currency: 'CNY', amount: '129.7497' }],
              },
            },
          }),
        };
      },
    });
    assert.equal(acctRes.ok, true);
    assert.equal(acctRes.badge, '¥0.25');
    assert.equal(acctRes.status, 'warn');
    assert.ok(acctRes.details.some(d => d.label.includes('累计消费') && d.value === '¥129.75'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('createBalanceService caches results per agent and supports force refresh', async () => {
  const home = makeTempHome();
  try {
    let calls = 0;
    const svc = createBalanceService({
      home,
      env: {},
      skipCli: true,
      fetchImpl: async () => { calls++; return { status: 200, text: async () => '{}' }; },
    });
    const first = await svc.getAll({ agents: ['codex', 'opencode'] });
    assert.equal(first.codex.ok, false);
    assert.equal(first.opencode.ok, false);
    assert.equal(calls, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('fetchCodeBuddyBalance falls back to in-memory browserFetch when local auth is missing or returns 401', async () => {
  const home = makeTempHome();
  try {
    const authDir = join(home, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth');
    mkdirSync(authDir, { recursive: true });
    const authFile = join(authDir, 'Tencent-Cloud.coding-copilot.info');
    writeFileSync(authFile, JSON.stringify({
      auth: { accessToken: 'expired-token' },
      account: { uid: '12345' },
    }), 'utf8');

    const okWeb = await fetchCodeBuddyBalance({
      home,
      env: {},
      fetchImpl: async () => ({ status: 401, text: async () => '<html>401</html>' }),
      browserFetch: async url => {
        assert.equal(url, 'https://www.codebuddy.cn/billing/meter/get-user-resource-summary');
        return {
          status: 200,
          text: async () => JSON.stringify({
            code: 0,
            data: {
              IsPaidUser: false,
              Packages: [{ PackageCode: 'FREE', CycleTotalCapacity: 3239, CycleRemainCapacity: 1011.4 }],
            },
          }),
        };
      },
    });
    assert.equal(okWeb.ok, true);
    assert.equal(okWeb.badge, '1011.4 积分');
    assert.equal(okWeb.details[0].value, '侧边栏网页会话');

    const failedWeb = await fetchCodeBuddyBalance({
      home,
      env: {},
      fetchImpl: async () => ({ status: 401, text: async () => '<html>401</html>' }),
      browserFetch: async () => ({ status: 401, text: async () => '<html>401</html>' }),
    });
    assert.equal(failedWeb.ok, false);
    assert.equal(failedWeb.badge, '登录过期');
    assert.equal(failedWeb.loginUrl, 'https://www.codebuddy.cn/profile/plans-usage');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

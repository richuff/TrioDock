import { execFile } from 'node:child_process';
import { createDecipheriv, createHash } from 'node:crypto';
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { open as openAsync, readdir as readdirAsync, stat as statAsync } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { readDshCredentials, resolveDshHome } from './deepseek-providers.mjs';

const execFileAsync = promisify(execFile);
const DAY_MS = 86_400_000;
const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 8_000;
const CODEBUDDY_BASE_URL = 'https://www.codebuddy.cn';
const DEEPSEEK_LOGIN_URL = 'https://platform.deepseek.com/usage';
const CANONICAL_B64_44 = /^[A-Za-z0-9+/]{43}=$/;
const OPENCODE_ESTIMATE_LIMIT = 200;
const AGENTS = ['claude', 'antigravity', 'codex', 'opencode', 'codebuddy', 'deepseek'];

export const AGENT_LOGIN_URLS = {
  deepseek: DEEPSEEK_LOGIN_URL,
  claude: 'https://console.anthropic.com/settings/billing',
  codex: 'https://chatgpt.com/#settings/Subscription',
  antigravity: 'https://antigravity.google/',
  opencode: 'https://opencode.ai/',
  codebuddy: 'https://www.codebuddy.cn/profile/plans-usage',
};

function round1(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : 0;
}

function round2(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function clampPct(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function statusFromRemainPct(remainPct) {
  if (remainPct <= 10) return 'danger';
  if (remainPct <= 25) return 'warn';
  return 'ok';
}

function formatCompact(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n) >= 1_000_000) return `${round1(n / 1_000_000)}M`;
  if (Math.abs(n) >= 10_000) return `${round1(n / 1_000)}K`;
  return Number.isInteger(n) ? String(n) : String(round1(n));
}

function formatTokens(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) return `${round1(n / 1_000_000)}M`;
  if (n >= 1_000) return `${round1(n / 1_000)}K`;
  return String(Math.round(n));
}

function localMidnightMs() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

function scrubText(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) out = out.split(secret).join('***');
  }
  return out;
}

function readTailText(filePath, maxBytes = 262_144) {
  const fd = openSync(filePath, 'r');
  try {
    const stat = fstatSync(fd);
    if (stat.size <= 0) return '';
    const toRead = Math.min(stat.size, maxBytes);
    const offset = stat.size - toRead;
    const buf = Buffer.allocUnsafe(toRead);
    const bytesRead = readSync(fd, buf, 0, toRead, offset);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

async function readTailTextAsync(filePath, maxBytes = 262_144) {
  const fh = await openAsync(filePath, 'r');
  try {
    const info = await fh.stat();
    if (info.size <= 0) return '';
    const toRead = Math.min(info.size, maxBytes);
    const offset = info.size - toRead;
    const buf = Buffer.allocUnsafe(toRead);
    const { bytesRead } = await fh.read(buf, 0, toRead, offset);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
}

async function collectJsonlFilesAsync(dir, minMtimeMs = 0, limit = 80) {
  const results = [];
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = await readdirAsync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.name.endsWith('.jsonl')) {
        try {
          const mtimeMs = (await statAsync(full)).mtimeMs;
          if (mtimeMs >= minMtimeMs) results.push({ path: full, mtimeMs });
        } catch {
          // ignore unreadable file
        }
      }
    }
  }
  return results.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, limit);
}

function collectJsonlFiles(dir, minMtimeMs = 0, limit = 80) {
  const results = [];
  if (!existsSync(dir)) return results;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.name.endsWith('.jsonl')) {
        try {
          const mtimeMs = statSync(full).mtimeMs;
          if (mtimeMs >= minMtimeMs) results.push({ path: full, mtimeMs });
        } catch {
          // ignore unreadable file
        }
      }
    }
  }
  return results.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, limit);
}

/* ── CodeBuddy official billing query (ported from agent-bridge-mcp) ── */
function isEnvelope(value) {
  return Boolean(value && typeof value === 'object' && value.$wbEncrypted);
}

function u32be(n) {
  const buf = Buffer.alloc(4);
  buf.writeUInt32BE(n);
  return buf;
}

function lp(s) {
  return Buffer.concat([u32be(Buffer.byteLength(s, 'utf8')), Buffer.from(s, 'utf8')]);
}

function buildAad(suite, keyId) {
  return Buffer.concat([
    Buffer.from('WB-AAD\0', 'utf8'),
    Buffer.from([1]),
    lp('WBEV1'),
    lp('sym-v1'),
    u32be(suite),
    lp(keyId),
    Buffer.from([2]),
    Buffer.from([0]),
    Buffer.from([0]),
  ]);
}

function parseEnvelope(field) {
  const env = JSON.parse(Buffer.from(String(field.envelope || ''), 'base64').toString('utf8'));
  if (!env || typeof env !== 'object' || env.suite !== 1
    || typeof env.keyId !== 'string' || typeof env.nonce !== 'string'
    || typeof env.authTag !== 'string' || typeof env.ciphertext !== 'string') {
    throw Object.assign(new Error('ENVELOPE_FORMAT'), { code: 'ENVELOPE_FORMAT' });
  }
  return env;
}

function decryptEnvelope(env, secretKey) {
  const key = createHash('sha256').update(secretKey, 'utf8').digest();
  const keyId = createHash('sha256').update(key).digest('hex').slice(0, 16);
  if (keyId !== env.keyId) throw Object.assign(new Error('KEY_MISMATCH'), { code: 'KEY_MISMATCH' });
  const nonce = Buffer.from(env.nonce, 'base64');
  const authTag = Buffer.from(env.authTag, 'base64');
  const ciphertext = Buffer.from(env.ciphertext, 'base64');
  if (nonce.length !== 12 || authTag.length !== 16) {
    throw Object.assign(new Error('ENVELOPE_FORMAT'), { code: 'ENVELOPE_FORMAT' });
  }
  const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
  decipher.setAAD(buildAad(env.suite, env.keyId));
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

function resolveEnvelopes(value, secretKey) {
  if (Array.isArray(value)) return value.map(item => resolveEnvelopes(item, secretKey));
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (!isEnvelope(v)) out[k] = resolveEnvelopes(v, secretKey);
    else if (!secretKey) out[k] = null;
    else {
      try { out[k] = decryptEnvelope(parseEnvelope(v), secretKey); } catch { out[k] = null; }
    }
  }
  return out;
}

function collectSecrets(data) {
  const secrets = new Set();
  const walk = obj => {
    if (!obj || typeof obj !== 'object') return;
    for (const [key, val] of Object.entries(obj)) {
      if (/token|secret|key/i.test(key) && typeof val === 'string' && val) secrets.add(val);
      else if (val && typeof val === 'object') walk(val);
    }
  };
  walk(data);
  return [...secrets];
}

function loadCodeBuddyAuth(filePath, secretKey) {
  let data;
  try {
    data = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return { ok: false, secrets: [] };
  }
  const secrets = collectSecrets(data);
  const accessField = data?.auth?.accessToken;
  if (isEnvelope(accessField)) {
    if (!secretKey) return { ok: false, code: 'MISSING_KEY', secrets };
    try {
      const env = parseEnvelope(accessField);
      const accessToken = decryptEnvelope(env, secretKey);
      return { ok: true, data, accessToken, secrets: [...secrets, accessToken] };
    } catch (err) {
      return { ok: false, code: err?.code || 'DECRYPT_FAILED', secrets };
    }
  }
  if (typeof accessField === 'string' && accessField) {
    return { ok: true, data, accessToken: accessField, secrets };
  }
  return { ok: false, secrets };
}

async function fetchCodeBuddyPost(apiPath, body, headers, fetchImpl) {
  const res = await fetchImpl(CODEBUDDY_BASE_URL + apiPath, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* handled below */ }
  const codeCandidates = [
    json?.code,
    json?.Response?.Error?.Code,
    json?.data?.Response?.Error?.Code,
  ].filter(v => v !== undefined && v !== null && v !== '');
  const failedCode = codeCandidates.find(c => Number(c) !== 0);
  if (res.status !== 200 || failedCode !== undefined || !json || typeof json !== 'object') {
    const msg = json?.message || json?.msg || json?.Response?.Error?.Message || (res.status === 200 ? '响应非有效 JSON' : `HTTP ${res.status}`);
    const err = new Error(`查询 CodeBuddy 余额失败: ${msg}`);
    err.status = res.status;
    err.bizCode = failedCode;
    throw err;
  }
  return json || {};
}

function buildCodeBuddySummaryResult(summary, sourceLabel, fetchedAt) {
  const payload = summary?.data || summary || {};
  const rawPackages = Array.isArray(payload.Packages) ? payload.Packages : [];
  const isPaid = typeof (summary?.IsPaidUser ?? payload.IsPaidUser) === 'string'
    ? (summary?.IsPaidUser ?? payload.IsPaidUser).toLowerCase() !== 'false'
    : Boolean(summary?.IsPaidUser ?? payload.IsPaidUser);
  const plan = isPaid ? '个人付费版' : '个人版';
  const size = round2(rawPackages.reduce((sum, p) => sum + Number(p?.CycleTotalCapacity || 0), 0));
  const remain = round2(rawPackages.reduce((sum, p) => sum + Number(p?.CycleRemainCapacity || 0), 0));
  const used = round2(Math.max(0, size - remain));
  const details = [];
  const seen = new Set();
  for (const p of rawPackages) {
    const key = `${p?.PackageCode}|${round2(p?.CycleRemainCapacity)}|${round2(p?.CycleTotalCapacity)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (details.length < 5) {
      details.push({
        label: String(p?.PackageCode || '资源包'),
        value: `${formatCompact(round2(p?.CycleRemainCapacity))} / ${formatCompact(round2(p?.CycleTotalCapacity))}`,
      });
    }
  }
  const remainPct = size > 0 ? clampPct((remain / size) * 100) : 0;
  const usedPct = size > 0 ? clampPct((used / size) * 100) : 0;
  return {
    agent: 'codebuddy', ok: true, kind: 'credits', source: 'codebuddy-billing', isOfficial: true,
    badge: `${formatCompact(remain)} 积分`,
    status: size > 0 ? statusFromRemainPct(remainPct) : 'muted',
    plan,
    summary: `剩余 ${remain} / ${size} credits`,
    bars: [{
      label: '积分余额',
      remain, total: size, used,
      usedPct, remainPct,
      resetsAtMs: null, unit: 'credits',
    }],
    details: [
      { label: '登录来源', value: sourceLabel },
      ...details,
    ],
    note: null, error: null, hint: null, fetchedAt,
  };
}

async function tryCodeBuddyBrowserFallback(browserFetch, fetchedAt) {
  if (typeof browserFetch !== 'function') return null;
  try {
    const summary = await fetchCodeBuddyPost('/billing/meter/get-user-resource-summary', {}, {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: CODEBUDDY_BASE_URL,
      Referer: AGENT_LOGIN_URLS.codebuddy,
    }, browserFetch);
    return buildCodeBuddySummaryResult(summary, '侧边栏网页会话', fetchedAt);
  } catch {
    return null;
  }
}

export async function fetchCodeBuddyBalance(options = {}) {
  const home = options.home || os.homedir();
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || fetch;
  const browserFetch = options.browserFetch || null;
  const secretKey = options.atRestSecretKey ?? env.WORKBUDDY_AT_REST_SECRET;
  const fetchedAt = new Date().toISOString();
  if (secretKey && (typeof secretKey !== 'string' || !CANONICAL_B64_44.test(secretKey))) {
    return {
      agent: 'codebuddy', ok: false, kind: 'credits', source: 'codebuddy-billing', isOfficial: true,
      badge: '密钥无效', status: 'muted', bars: [], details: [],
      error: 'WORKBUDDY_AT_REST_SECRET 格式无效', fetchedAt,
    };
  }
  const localAppData = options.env?.LOCALAPPDATA || (!options.home && env.LOCALAPPDATA) || path.join(home, 'AppData', 'Local');
  const authBase = path.join(localAppData, 'CodeBuddyExtension', 'Data', 'Public', 'auth');
  const candidates = options.authPath
    ? [{ path: options.authPath, source: 'custom' }]
    : [
        { path: path.join(authBase, 'Tencent-Cloud.coding-copilot.info'), source: 'coding-copilot' },
        { path: path.join(authBase, 'workbuddy-desktop.info'), source: 'workbuddy-desktop' },
      ];
  let matched = null;
  let missingKey = false;
  const triedSecrets = [];
  for (const candidate of candidates) {
    const res = loadCodeBuddyAuth(candidate.path, secretKey);
    triedSecrets.push(...res.secrets);
    if (res.ok) { matched = { ...res, source: candidate.source }; break; }
    if (res.code === 'MISSING_KEY') missingKey = true;
  }
  if (!matched) {
    const webResult = await tryCodeBuddyBrowserFallback(browserFetch, fetchedAt);
    if (webResult) return webResult;
    return {
      agent: 'codebuddy', ok: false, kind: 'credits', source: 'codebuddy-billing', isOfficial: true,
      badge: '未登录', status: 'muted', bars: [], details: [],
      error: missingKey ? 'WorkBuddy 登录态已加密，未配置解密密钥' : '未找到 CodeBuddy 登录态',
      hint: missingKey
        ? '可设置环境变量 WORKBUDDY_AT_REST_SECRET，或使用 CodeBuddy CLI 登录后刷新。'
        : '请先在 CodeBuddy / WorkBuddy 客户端登录后重试。',
      loginUrl: AGENT_LOGIN_URLS.codebuddy,
      fetchedAt,
    };
  }
  const { data, accessToken, source } = matched;
  const refreshToken = resolveEnvelopes(data?.auth?.refreshToken, secretKey);
  const accountData = resolveEnvelopes(data?.account, secretKey);
  const secrets = [...new Set([...triedSecrets, ...collectSecrets({ auth: { accessToken, refreshToken } })])];
  const uidStr = String(accountData?.uid ?? '');
  const enterpriseId = accountData?.enterpriseId;
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Authorization: 'Bearer ' + accessToken,
    'X-User-Id': uidStr,
    'X-Product': 'CodeBuddy',
    'X-IDE-Type': 'CodeBuddy',
    'User-Agent': 'CodeBuddy/2.191.6',
  };
  try {
    let remain = 0;
    let size = 0;
    let used = 0;
    let plan = enterpriseId ? '企业版' : '个人版';
    const details = [];
    if (enterpriseId) {
      const res = await fetchCodeBuddyPost('/billing/meter/get-enterprise-user-usage', {}, headers, fetchImpl);
      const raw = res?.data || res || {};
      size = round2(raw.limitNum);
      used = round2(raw.credit);
      remain = round2(size - used);
      const remainPct = size > 0 ? clampPct((remain / size) * 100) : 0;
      const usedPct = size > 0 ? clampPct((used / size) * 100) : 0;
      return {
        agent: 'codebuddy', ok: true, kind: 'credits', source: 'codebuddy-billing', isOfficial: true,
        badge: `${formatCompact(remain)} 积分`,
        status: size > 0 ? statusFromRemainPct(remainPct) : 'muted',
        plan,
        summary: `剩余 ${remain} / ${size} credits`,
        bars: [{
          label: '积分余额',
          remain, total: size, used,
          usedPct, remainPct,
          resetsAtMs: null, unit: 'credits',
        }],
        details: [
          { label: '登录来源', value: source === 'coding-copilot' ? 'CodeBuddy CLI' : 'WorkBuddy Desktop' },
          ...details,
        ],
        note: null, error: null, hint: null, fetchedAt,
      };
    }
    const summary = await fetchCodeBuddyPost('/billing/meter/get-user-resource-summary', {}, headers, fetchImpl);
    const sourceLabel = source === 'coding-copilot' ? 'CodeBuddy CLI' : 'WorkBuddy Desktop';
    return buildCodeBuddySummaryResult(summary, sourceLabel, fetchedAt);
  } catch (err) {
    const expired = err?.status === 401 || String(err?.bizCode) === '401';
    if (expired) {
      const webResult = await tryCodeBuddyBrowserFallback(browserFetch, fetchedAt);
      if (webResult) return webResult;
    }
    return {
      agent: 'codebuddy', ok: false, kind: 'credits', source: 'codebuddy-billing', isOfficial: true,
      badge: expired ? '登录过期' : '查询失败',
      status: 'muted', bars: [], details: [],
      error: scrubText(err?.message || '查询失败', secrets),
      hint: expired ? '登录态已过期，请重新登录 CodeBuddy / WorkBuddy 客户端。' : '请检查网络连接后点击刷新重试。',
      loginUrl: expired ? AGENT_LOGIN_URLS.codebuddy : undefined,
      fetchedAt,
    };
  }
}

/* ── OpenCode local SQLite free-model request estimate ─────────────── */
export function fetchOpenCodeBalance(options = {}) {
  const home = options.home || os.homedir();
  const dbPath = options.dbPath || path.join(home, '.local', 'share', 'opencode', 'opencode.db');
  const now = Date.now();
  const utcMidnight = Math.floor(now / DAY_MS) * DAY_MS;
  const resetsAtMs = utcMidnight + DAY_MS;
  const fetchedAt = new Date().toISOString();
  if (!existsSync(dbPath)) {
    return {
      agent: 'opencode', ok: false, kind: 'estimate', source: 'opencode-db', isOfficial: false,
      badge: '无记录', status: 'muted', bars: [], details: [],
      error: '未找到 OpenCode 本地数据库',
      hint: '运行过 OpenCode 后会自动在此统计今日免费模型请求次数。',
      fetchedAt,
    };
  }
  let db;
  let used = 0;
  let todayTokens = 0;
  let todayCacheRead = 0;
  let todayLimitAtMs = null;
  const byModel = new Map();
  const historyLookbackMs = 30 * DAY_MS;
  const histByDay = new Map();
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare(
      "SELECT time_created, data FROM session_message WHERE type='assistant' AND time_created >= ? ORDER BY time_created",
    ).all(utcMidnight - historyLookbackMs);
    for (const row of rows) {
      let data;
      try { data = JSON.parse(row.data); } catch { continue; }
      const model = data?.model;
      const isFree = model?.providerID === 'opencode'
        && typeof model?.id === 'string'
        && (model.id.endsWith('-free') || model.id === 'big-pickle');
      if (!isFree) continue;
      const ts = Number(row.time_created) || 0;
      const isLimitErr = data?.error?.type === 'provider.free-limit'
        || /free usage limit reached/i.test(String(data?.error?.message || ''));

      if (ts >= utcMidnight) {
        if (data.finish != null) {
          used++;
          byModel.set(model.id, (byModel.get(model.id) || 0) + 1);
          const tok = data.tokens || {};
          todayTokens += (Number(tok.input) || 0) + (Number(tok.output) || 0) + (Number(tok.cache?.read) || 0);
          todayCacheRead += Number(tok.cache?.read) || 0;
        }
        if (isLimitErr && todayLimitAtMs === null) todayLimitAtMs = ts;
      } else {
        const dayKey = Math.floor(ts / DAY_MS);
        let rec = histByDay.get(dayKey);
        if (!rec) { rec = { count: 0, hitAt: null, atLimit: null }; histByDay.set(dayKey, rec); }
        if (data.finish != null) rec.count++;
        if (isLimitErr && rec.hitAt === null) {
          rec.hitAt = ts;
          rec.atLimit = rec.count;
        }
      }
    }
  } catch (err) {
    return {
      agent: 'opencode', ok: false, kind: 'estimate', source: 'opencode-db', isOfficial: false,
      badge: '读取失败', status: 'muted', bars: [], details: [],
      error: /busy|locked/i.test(String(err?.message)) ? 'OpenCode 数据库正忙，请稍后刷新' : '无法读取 OpenCode 数据库',
      fetchedAt,
    };
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
  const limitSamples = [...histByDay.values()]
    .map(r => r.atLimit)
    .filter(n => typeof n === 'number' && n > 0)
    .sort((a, b) => a - b);
  // Keep today's live hit out of the median when historical calibration already exists
  // so a single partial/low-count day cannot drag down the baseline estimate.
  if (limitSamples.length === 0 && todayLimitAtMs !== null && used > 0) {
    limitSamples.push(used);
  }

  const hasCalibration = limitSamples.length > 0;
  const medianLimit = hasCalibration
    ? limitSamples[Math.floor((limitSamples.length - 1) / 2)]
    : OPENCODE_ESTIMATE_LIMIT;
  const limit = medianLimit;
  const isHit = todayLimitAtMs !== null;
  const remain = isHit ? 0 : Math.max(0, limit - used);
  const usedPct = isHit ? 100 : clampPct((used / limit) * 100);
  const remainPct = Math.max(0, 100 - usedPct);
  const fmtTok = n => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
  const details = [...byModel.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([model, count]) => ({ label: model, value: `${count} 次` }));
  if (isHit) {
    const hitTime = new Date(todayLimitAtMs).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
    details.push({ label: '今日触限', value: `已触发（${hitTime}）` });
  }
  if (hasCalibration) {
    const minSample = limitSamples[0];
    const maxSample = limitSamples[limitSamples.length - 1];
    details.push({
      label: '历史中位上限',
      value: `~${limit} 次/天（${limitSamples.length} 次触限，${minSample}–${maxSample}）`,
    });
  }
  if (todayTokens > 0) {
    details.push({
      label: '今日 Token',
      value: todayCacheRead > 0 ? `${fmtTok(todayTokens)}（缓存读 ${fmtTok(todayCacheRead)}）` : fmtTok(todayTokens),
    });
  }
  const hitTimeShort = isHit
    ? new Date(todayLimitAtMs).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })
    : '';
  const summary = isHit
    ? `今日已触达免费上限（${used} 次，${hitTimeShort} 触发）`
    : used > limit
      ? (hasCalibration
        ? `今日 (UTC) 已用 ${used} 次（超出历史中位上限 ~${limit}/天）`
        : `今日 (UTC) 已用 ${used} 次（超出社区估测 ~${limit}/天）`)
      : (hasCalibration
        ? `今日 (UTC) 已用 ${used} 次，基于本机历史校准上限 ~${limit}/天`
        : `今日 (UTC) 已用 ${used} 次，社区估测上限 ~${limit}/天`);
  return {
    agent: 'opencode', ok: true, kind: 'estimate', source: 'opencode-db', isOfficial: false,
    badge: isHit ? `已触限 (${used})` : `${used}/~${limit}`,
    status: isHit ? 'danger' : statusFromRemainPct(remainPct),
    plan: isHit ? 'Free 已触限' : (hasCalibration ? 'Free 校准估测' : 'Free 估测桶'),
    summary,
    bars: [{
      label: hasCalibration ? '今日免费请求（历史校准）' : '今日免费请求（估测）',
      mode: 'used',
      remain, total: limit, used,
      usedPct, remainPct,
      resetsAtMs, unit: '次',
    }],
    details,
    note: hasCalibration
      ? '已依据本机近 30 天真实 provider.free-limit 记录校准中位上限；实际触限时间受服务端窗口与负载影响。'
      : 'OpenCode 官方不暴露免费额度余量；~200/天为社区估测，实际撞 429 为权威信号。',
    error: null, hint: null, fetchedAt,
  };
}

/* ── Codex rollout JSONL rate_limits ───────────────────────────────── */
function codexWindowLabel(minutes, fallback) {
  const m = Number(minutes);
  if (m === 300) return '5小时额度';
  if (m === 10080) return '每周额度';
  if (m > 0 && m % 1440 === 0) return `${m / 1440}天额度`;
  if (m > 0 && m % 60 === 0) return `${m / 60}小时额度`;
  return fallback;
}

function codexShortLabel(minutes, fallback) {
  const m = Number(minutes);
  if (m === 300) return '5h';
  if (m === 10080) return '周';
  if (m > 0 && m % 1440 === 0) return `${m / 1440}d`;
  if (m > 0 && m % 60 === 0) return `${m / 60}h`;
  return fallback;
}

function normalizeEpochMs(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 1e12 ? Math.round(n) : Math.round(n * 1000);
}

export function fetchCodexBalance(options = {}) {
  const home = options.home || os.homedir();
  const dirs = Array.isArray(options.sessionsDirs) && options.sessionsDirs.length
    ? options.sessionsDirs
    : [options.sessionsDir || path.join(home, '.codex', 'sessions')];
  const fetchedAt = new Date().toISOString();
  const seen = new Set();
  const files = [];
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    files.push(...collectJsonlFiles(dir, 0, 8));
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  let found = null;
  let foundTs = null;
  for (const file of files) {
    let tail;
    try { tail = readTailText(file.path, 524_288); } catch { continue; }
    const lines = tail.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line || !line.includes('"rate_limits"')) continue;
      try {
        const parsed = JSON.parse(line);
        const rl = parsed?.payload?.rate_limits;
        if (rl && (rl.primary || rl.secondary || rl.credits)) {
          found = rl;
          foundTs = parsed.timestamp || new Date(file.mtimeMs).toISOString();
          break;
        }
      } catch { /* skip partial first line */ }
    }
    if (found) break;
  }
  if (!found) {
    return {
      agent: 'codex', ok: false, kind: 'quota', source: 'codex-rollout', isOfficial: true,
      badge: '暂无数据', status: 'muted', bars: [], details: [],
      error: '未在 Codex 本地会话日志中找到 rate_limits 记录',
      hint: '在 Codex 执行一次对话后会自动记录账号配额窗口。',
      fetchedAt,
    };
  }
  const bars = [];
  const shortParts = [];
  for (const [key, fallbackLabel, fallbackShort] of [
    ['primary', '主窗口额度', '主'],
    ['secondary', '周期额度', '周'],
  ]) {
    const win = found[key];
    if (!win || win.used_percent == null) continue;
    const usedPct = clampPct(win.used_percent);
    const remainPct = Math.max(0, 100 - usedPct);
    bars.push({
      label: codexWindowLabel(win.window_minutes, fallbackLabel),
      remain: remainPct, total: 100, used: usedPct,
      usedPct, remainPct,
      resetsAtMs: normalizeEpochMs(win.resets_at),
      unit: '%',
    });
    shortParts.push(`${codexShortLabel(win.window_minutes, fallbackShort)} ${remainPct}%`);
  }
  const minRemain = bars.length ? Math.min(...bars.map(b => b.remainPct)) : 100;
  const plan = found.plan_type ? String(found.plan_type).toUpperCase() : 'ChatGPT';
  const details = [{ label: '订阅方案', value: plan }];
  const creditBalance = found.credits?.balance;
  if (found.credits?.unlimited) {
    details.push({ label: 'Credits 余额', value: '无限制' });
  } else if (creditBalance !== undefined && creditBalance !== null && String(creditBalance) !== '') {
    details.push({ label: 'Credits 余额', value: String(creditBalance) });
  }
  if (foundTs) details.push({ label: '快照时间', value: new Date(foundTs).toLocaleString('zh-CN', { hour12: false }) });
  return {
    agent: 'codex', ok: true, kind: 'quota', source: 'codex-rollout', isOfficial: true,
    badge: shortParts.length ? shortParts.join(' · ') : (found.credits?.unlimited ? '无限制' : `余额 ${creditBalance ?? 0}`),
    status: bars.length ? statusFromRemainPct(minRemain) : 'ok',
    plan,
    summary: bars.map(b => `${b.label}剩 ${b.remainPct}%`).join(' · ') || '已读取账号额度',
    bars,
    details,
    note: '数据来自本机 Codex 最新会话记录的官方 rate_limits 快照。',
    error: null, hint: null, fetchedAt,
  };
}

/* ── Claude: BigModel/Z.ai Coding Plan API + local JSONL fallback ─── */
function claudeConfigDir(home, env = process.env) {
  return env?.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
}

function readClaudeSettings(home, env = process.env) {
  try {
    return JSON.parse(readFileSync(path.join(claudeConfigDir(home, env), 'settings.json'), 'utf8'));
  } catch {
    return {};
  }
}

async function summarizeClaudeLocalJsonl(home, env = process.env) {
  const startMs = localMidnightMs();
  const files = await collectJsonlFilesAsync(path.join(claudeConfigDir(home, env), 'projects'), startMs, 60);
  const byMsg = new Map();
  for (const file of files) {
    let text;
    try { text = await readTailTextAsync(file.path, 2_097_152); } catch { continue; }
    for (const line of text.split(/\r?\n/)) {
      if (!line || !line.includes('"input_tokens"')) continue;
      let j;
      try { j = JSON.parse(line); } catch { continue; }
      const ts = j.timestamp ? Date.parse(j.timestamp) : NaN;
      if (!Number.isFinite(ts) || ts < startMs) continue;
      const model = j.message?.model;
      if (!model || model === '<synthetic>') continue;
      const usage = j.message?.usage;
      if (!usage || typeof usage !== 'object') continue;
      const msgKey = j.message?.id || j.uuid || `${file.path}:${byMsg.size}`;
      const prev = byMsg.get(msgKey);
      const next = {
        inT: Number(usage.input_tokens) || 0,
        outT: Number(usage.output_tokens) || 0,
        cacheR: Number(usage.cache_read_input_tokens) || 0,
        cacheW: Number(usage.cache_creation_input_tokens) || 0,
      };
      if (!prev) {
        byMsg.set(msgKey, next);
      } else {
        byMsg.set(msgKey, {
          inT: Math.max(prev.inT, next.inT),
          outT: Math.max(prev.outT, next.outT),
          cacheR: Math.max(prev.cacheR, next.cacheR),
          cacheW: Math.max(prev.cacheW, next.cacheW),
        });
      }
    }
  }
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  for (const entry of byMsg.values()) {
    inputTokens += entry.inT;
    outputTokens += entry.outT;
    cacheReadTokens += entry.cacheR;
    cacheWriteTokens += entry.cacheW;
  }
  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, requests: byMsg.size };
}

export async function fetchClaudeBalance(options = {}) {
  const home = options.home || os.homedir();
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || fetch;
  const fetchedAt = new Date().toISOString();
  const settings = readClaudeSettings(home, env);
  const baseUrl = options.baseUrl ?? settings?.env?.ANTHROPIC_BASE_URL ?? env.ANTHROPIC_BASE_URL ?? '';
  const token = options.authToken ?? settings?.env?.ANTHROPIC_AUTH_TOKEN ?? env.ANTHROPIC_AUTH_TOKEN ?? '';

  let fallbackNote = null;
  if (baseUrl && token) {
    let origin = '';
    let isOfficialBigModel = false;
    try {
      const u = new URL(baseUrl);
      const h = u.hostname.toLowerCase();
      if (u.protocol === 'https:' && (h === 'bigmodel.cn' || h.endsWith('.bigmodel.cn') || h === 'z.ai' || h.endsWith('.z.ai'))) {
        origin = u.origin;
        isOfficialBigModel = true;
      }
    } catch { /* ignore invalid url */ }
    if (isOfficialBigModel && origin) {
      try {
        const res = await fetchImpl(`${origin}/api/monitor/usage/quota/limit`, {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        const json = await res.json().catch(() => null);
        const limits = Array.isArray(json?.data?.limits) ? json.data.limits : null;
        if (res.ok && limits) {
          const bars = [];
          let worst = null;
          for (const item of limits) {
            const unit = Number(item?.unit);
            const num = Number(item?.number) || (unit === 3 ? 5 : 1);
            const label = unit === 3 ? `${num}小时额度` : unit === 6 ? '每周额度' : unit === 5 ? '月度/附加额度' : '套餐额度';
            const short = unit === 3 ? `${num}h` : unit === 6 ? '周' : unit === 5 ? '月' : '限';
            const numOr = (v, fallback) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : fallback);
            const total = numOr(item?.usage, 100);
            const used = numOr(item?.currentValue, 0);
            const remain = numOr(item?.remaining, Math.max(0, total - used));
            const usedPct = clampPct(item?.percentage ?? (total > 0 ? (used / total) * 100 : 0));
            const remainPct = Math.max(0, 100 - usedPct);
            const bar = {
              label,
              short,
              remain, total, used,
              usedPct, remainPct,
              resetsAtMs: normalizeEpochMs(item?.nextResetTime),
              unit: item?.type === 'CREDIT_LIMIT' ? 'credits' : item?.type === 'TOKENS_LIMIT' ? 'tokens' : '%',
            };
            bars.push(bar);
            if (!worst || bar.remainPct < worst.remainPct) worst = bar;
          }
          const plan = json?.data?.level ? `Coding Plan · ${json.data.level}` : 'Coding Plan';
          const badge = worst ? `${worst.short}剩 ${worst.remainPct}%` : '已读取';
          return {
            agent: 'claude', ok: true, kind: 'quota', source: 'bigmodel-coding-plan', isOfficial: true,
            badge,
            status: worst ? statusFromRemainPct(worst.remainPct) : 'ok',
            plan,
            summary: bars.map(b => `${b.label}剩 ${b.remainPct}%`).join(' · ') || '已读取套餐配额',
            bars: bars.map(({ short, ...rest }) => rest),
            details: [{ label: '接口来源', value: origin.replace(/^https?:\/\//, '') }],
            note: null, error: null, hint: null, fetchedAt,
          };
        }
        fallbackNote = scrubText(`套餐接口返回 HTTP ${res.status}，已回退为本地今日用量统计。`, [token]);
      } catch (err) {
        fallbackNote = scrubText(`套餐接口暂不可达（${err?.message || '网络错误'}），已回退为本地今日用量统计。`, [token]);
      }
    }
  }

  const local = await summarizeClaudeLocalJsonl(home, env);
  const billed = local.inputTokens + local.outputTokens;
  return {
    agent: 'claude', ok: true, kind: 'local-usage', source: 'claude-local-jsonl', isOfficial: false,
    badge: `今 ${formatTokens(billed)}`,
    status: 'muted',
    plan: baseUrl ? '第三方兼容接口' : '本机统计',
    summary: `今日已消耗 ${formatTokens(billed)} tokens（${local.requests} 次请求）`,
    bars: [],
    details: [
      { label: '今日输入', value: `${formatTokens(local.inputTokens)} tokens` },
      { label: '今日输出', value: `${formatTokens(local.outputTokens)} tokens` },
      { label: '缓存读取', value: `${formatTokens(local.cacheReadTokens)} tokens` },
      { label: '缓存写入', value: `${formatTokens(local.cacheWriteTokens)} tokens` },
    ],
    note: fallbackNote || '当前配置未提供可查询余额接口，仅统计本机今日 Token 用量。',
    error: null, hint: null, fetchedAt,
  };
}

/* ── Antigravity: agy usage --json + local transcript.jsonl fallback ─ */
async function summarizeAgyLocalTranscripts(home) {
  const startMs = localMidnightMs();
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let requests = 0;
  const byModel = new Map();
  const files = [];
  const seenConvs = new Set();
  for (const folder of ['antigravity', 'antigravity-cli']) {
    const brainDir = path.join(home, '.gemini', folder, 'brain');
    let dirs;
    try {
      dirs = (await readdirAsync(brainDir, { withFileTypes: true })).filter(e => e.isDirectory());
    } catch {
      continue;
    }
    for (const dir of dirs) {
      if (seenConvs.has(dir.name)) continue;
      for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
        const logPath = path.join(brainDir, dir.name, '.system_generated', 'logs', name);
        try {
          const mtimeMs = (await statAsync(logPath)).mtimeMs;
          if (mtimeMs >= startMs) {
            files.push({ path: logPath, mtimeMs });
            seenConvs.add(dir.name);
          }
          break;
        } catch { /* ignore */ }
      }
    }
  }
  if (!files.length) return { inputTokens, cacheReadTokens, outputTokens, requests, byModel };
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const file of files.slice(0, 60)) {
    let text;
    try { text = await readTailTextAsync(file.path, 1_048_576); } catch { continue; }
    for (const line of text.split(/\r?\n/)) {
      if (!line || (!line.includes('"input_tokens"') && !line.includes('"output_tokens"'))) continue;
      let j;
      try { j = JSON.parse(line); } catch { continue; }
      const at = j.timestamp || j.created_at || j.at;
      const ms = at ? Date.parse(at) : NaN;
      if (!Number.isFinite(ms) || ms < startMs) continue;
      if (j.input_tokens == null && j.output_tokens == null) continue;
      const inT = Number(j.input_tokens) || 0;
      const cacheT = Number(j.cache_read_tokens) || 0;
      const outT = Number(j.output_tokens) || 0;
      inputTokens += inT;
      cacheReadTokens += cacheT;
      outputTokens += outT;
      requests++;
      const model = j.model || j.model_name || j.modelName;
      if (typeof model === 'string' && model) byModel.set(model, (byModel.get(model) || 0) + 1);
    }
  }
  return { inputTokens, cacheReadTokens, outputTokens, requests, byModel };
}

function extractAgyPct(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (obj.remaining_fraction != null && Number.isFinite(Number(obj.remaining_fraction))) {
    return clampPct(Number(obj.remaining_fraction) * 100);
  }
  if (obj.remainingFraction != null && Number.isFinite(Number(obj.remainingFraction))) {
    return clampPct(Number(obj.remainingFraction) * 100);
  }
  if (obj.remainingPercentage != null && Number.isFinite(Number(obj.remainingPercentage))) {
    return clampPct(obj.remainingPercentage);
  }
  if (obj.remainingPercent != null && Number.isFinite(Number(obj.remainingPercent))) {
    return clampPct(obj.remainingPercent);
  }
  if (obj.remaining_percent != null && Number.isFinite(Number(obj.remaining_percent))) {
    return clampPct(obj.remaining_percent);
  }
  if (obj.usedFraction != null && Number.isFinite(Number(obj.usedFraction))) {
    return Math.max(0, 100 - clampPct(Number(obj.usedFraction) * 100));
  }
  if (obj.used_fraction != null && Number.isFinite(Number(obj.used_fraction))) {
    return Math.max(0, 100 - clampPct(Number(obj.used_fraction) * 100));
  }
  if (obj.used_percent != null && Number.isFinite(Number(obj.used_percent))) {
    return Math.max(0, 100 - clampPct(obj.used_percent));
  }
  if (obj.usedPercent != null && Number.isFinite(Number(obj.usedPercent))) {
    return Math.max(0, 100 - clampPct(obj.usedPercent));
  }
  return null;
}

function extractAgyResetMs(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const raw = obj.resetTime || obj.reset_time || obj.refreshTime || obj.windowResetTime || obj.resetsAt || obj.resets_at;
  if (typeof raw === 'string') {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : null;
  }
  return normalizeEpochMs(raw);
}

function isLoopbackHost(hostname) {
  const h = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

function shortenAgyLabel(text) {
  return String(text || '')
    .replace(/Gemini Models/gi, 'Gemini')
    .replace(/Claude and GPT models/gi, 'Claude / GPT')
    .replace(/Weekly Limit Remaining/gi, '每周额度')
    .replace(/Five Hour Limit Remaining/gi, '5小时额度')
    .replace(/Weekly Limit/gi, '每周额度')
    .replace(/Five Hour Limit/gi, '5小时额度')
    .trim();
}

function parseAgyUsageJson(payload, fetchedAt, source = 'agy-cli') {
  if (!payload || typeof payload !== 'object') return null;
  const root = payload.response || payload.summary || payload.userQuotaSummary || payload.quotaSummary || payload;
  const bars = [];
  const collect = (container, parentLabel = '') => {
    if (!container || typeof container !== 'object') return;
    const entries = Array.isArray(container) ? container.map(item => ['', item]) : Object.entries(container);
    for (const [entryKey, item] of entries) {
      if (!item || typeof item !== 'object') continue;
      const itemLabel = shortenAgyLabel(item.displayName || item.label || item.name || item.bucketId || item.groupId || item.model || item.id || entryKey || parentLabel || '');
      const info = item.quotaInfo || item;
      const remainPct = extractAgyPct(info);
      if (remainPct !== null && bars.length < 8) {
        const cleanParent = shortenAgyLabel(parentLabel);
        const label = cleanParent && itemLabel && !itemLabel.includes(cleanParent) ? `${cleanParent} · ${itemLabel}` : (itemLabel || cleanParent || '配额');
        bars.push({
          label,
          remain: remainPct,
          total: 100,
          used: 100 - remainPct,
          usedPct: 100 - remainPct,
          remainPct,
          resetsAtMs: extractAgyResetMs(info),
          unit: '%',
        });
      }
      for (const k of ['buckets', 'quotaBuckets', 'windows', 'quotas', 'entries', 'items', 'models']) {
        if (item[k] && typeof item[k] === 'object') collect(item[k], itemLabel || parentLabel);
      }
      if (item.quotaInfo && typeof item.quotaInfo === 'object') {
        for (const k of ['buckets', 'windows']) {
          if (item.quotaInfo[k] && typeof item.quotaInfo[k] === 'object') collect(item.quotaInfo[k], itemLabel || parentLabel);
        }
      }
      for (const [k, winLabel] of [
        ['fiveHour', '5小时'],
        ['five_hour', '5小时'],
        ['shortTerm', '5小时'],
        ['weekly', '每周'],
        ['sevenDay', '每周'],
      ]) {
        const sub = item[k];
        const sp = extractAgyPct(sub);
        if (sp !== null && bars.length < 8) {
          bars.push({
            label: itemLabel ? `${itemLabel} · ${winLabel}` : `${winLabel}额度`,
            remain: sp,
            total: 100,
            used: 100 - sp,
            usedPct: 100 - sp,
            remainPct: sp,
            resetsAtMs: extractAgyResetMs(sub),
            unit: '%',
          });
        }
      }
    }
  };
  for (const key of ['groups', 'quotaGroups', 'buckets', 'quotaBuckets', 'pools', 'quotas', 'limits', 'windows', 'models', 'entries', 'items']) {
    if (root[key] && typeof root[key] === 'object') collect(root[key], '');
  }
  if (!bars.length && Array.isArray(payload)) collect(payload, '');
  if (!bars.length) {
    const modelConfigs = payload?.userStatus?.cascadeModelConfigData?.clientModelConfigs;
    if (Array.isArray(modelConfigs)) collect(modelConfigs, '');
  }
  if (!bars.length) {
    const rows = Object.entries(root)
      .filter(([, v]) => v !== null && typeof v !== 'object')
      .slice(0, 8)
      .map(([k, v]) => ({ label: k, value: String(v) }));
    if (!rows.length) return null;
    return {
      agent: 'antigravity', ok: true, kind: 'quota', source, isOfficial: true,
      badge: '已读取配额', status: 'ok', plan: root.plan || root.tier || payload?.userStatus?.planStatus?.planInfo?.planName || 'Antigravity',
      summary: '已从 Antigravity 获取账号配额',
      bars: [], details: rows, note: null, error: null, hint: null, fetchedAt,
    };
  }
  bars.sort((a, b) => {
    const rank = item => (/gemini/i.test(item.label) ? 0 : /claude|gpt/i.test(item.label) ? 1 : 2);
    const rDiff = rank(a) - rank(b);
    if (rDiff !== 0) return rDiff;
    const winRank = item => (/5小时|five/i.test(item.label) ? 0 : /每周|week/i.test(item.label) ? 1 : 2);
    return winRank(a) - winRank(b);
  });
  const geminiBars = bars.filter(b => /gemini/i.test(b.label));
  const primaryBars = geminiBars.length > 0 ? geminiBars : bars;
  const minRemain = Math.min(...primaryBars.map(b => b.remainPct));
  const isGeminiPrimary = geminiBars.length > 0;
  return {
    agent: 'antigravity', ok: true, kind: 'quota', source, isOfficial: true,
    badge: isGeminiPrimary ? `Gemini ${minRemain}%` : `配额 ${minRemain}%`,
    status: statusFromRemainPct(minRemain),
    plan: root.plan || root.tier || payload?.userStatus?.planStatus?.planInfo?.planName || 'Antigravity',
    summary: isGeminiPrimary ? `Gemini 最低剩余配额 ${minRemain}%` : `最低剩余配额 ${minRemain}%`,
    bars,
    details: [],
    note: null, error: null, hint: null, fetchedAt,
  };
}

async function fetchAgyFromInjectedLs(env, fetchImpl, fetchedAt) {
  const rawAddr = String(env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrf = String(env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!rawAddr || !csrf) return null;
  const candidates = /^https?:\/\//i.test(rawAddr) ? [rawAddr] : [`http://${rawAddr}`, `https://${rawAddr}`];
  for (const str of candidates) {
    let url;
    try { url = new URL(str); } catch { continue; }
    if (!isLoopbackHost(url.hostname)) continue;
    for (const [rpcPath, body] of [
      ['/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary', {}],
      ['/exa.language_server_pb.LanguageServerService/GetUserStatus', { metadata: { ideName: 'antigravity' } }],
    ]) {
      try {
        const res = await fetchImpl(new URL(rpcPath, url).href, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Connect-Protocol-Version': '1',
            'x-codeium-csrf-token': csrf,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(5_000),
        });
        if (!res.ok) continue;
        const json = await res.json().catch(() => null);
        const parsed = parseAgyUsageJson(json, fetchedAt, 'agy-ls');
        if (parsed) return parsed;
      } catch { /* try next endpoint */ }
    }
  }
  return null;
}

export async function fetchAntigravityBalance(options = {}) {
  const home = options.home || os.homedir();
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || fetch;
  const agyCmd = options.command;
  const fetchedAt = new Date().toISOString();
  const fromLs = await fetchAgyFromInjectedLs(env, fetchImpl, fetchedAt);
  if (fromLs) return fromLs;
  let cliHint = null;
  if (agyCmd && !options.skipCli) {
    try {
      const { stdout, stderr } = await execFileAsync(agyCmd, ['usage', '--json'], {
        timeout: 10_000,
        windowsHide: true,
      });
      const raw = String(stdout || '').trim();
      if (raw) {
        const parsed = parseAgyUsageJson(JSON.parse(raw), fetchedAt);
        if (parsed) return parsed;
      }
      if (/sign in/i.test(String(stderr || ''))) {
        cliHint = 'Antigravity CLI 暂无法获取官方配额（未登录或代理无法连接 oauth2.googleapis.com 刷新令牌）；此处显示本机今日 Token 用量。';
      }
    } catch (err) {
      const combined = `${err?.stderr || ''}\n${err?.stdout || ''}\n${err?.message || ''}`;
      if (/sign in|login|auth/i.test(combined)) {
        cliHint = 'Antigravity CLI 暂无法获取官方配额（未登录或代理无法连接 oauth2.googleapis.com 刷新令牌）；此处显示本机今日 Token 用量。';
      } else if (/timed out|timeout|ETIMEDOUT/i.test(combined)) {
        cliHint = 'Antigravity CLI 查询超时（请检查网络/代理连接 oauth2.googleapis.com）；此处显示本机今日 Token 用量。';
      }
    }
  } else if (!agyCmd) {
    cliHint = '未检测到 Antigravity CLI，此处显示本机今日 Token 用量。';
  }
  const local = await summarizeAgyLocalTranscripts(home);
  const billed = local.inputTokens + local.outputTokens;
  const modelDetails = [...local.byModel.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([m, c]) => ({ label: m, value: `${c} 次` }));
  return {
    agent: 'antigravity', ok: true, kind: 'local-usage', source: 'agy-local-transcript', isOfficial: false,
    badge: `今 ${formatTokens(billed)}`,
    status: 'muted',
    plan: '本机统计',
    summary: `今日已用 ${formatTokens(billed)} tokens（${local.requests} 次请求）`,
    bars: [],
    details: [
      { label: '今日输入', value: `${formatTokens(local.inputTokens)} tokens` },
      { label: '今日输出', value: `${formatTokens(local.outputTokens)} tokens` },
      { label: '缓存读取', value: `${formatTokens(local.cacheReadTokens)} tokens` },
      ...modelDetails,
    ],
    note: cliHint || '显示本机今日 Antigravity 会话 Token 用量（不含官方剩余配额）。',
    error: null, hint: null, fetchedAt,
  };
}

export async function fetchDeepSeekBalance(options = {}) {
  const home = options.home || os.homedir();
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || fetch;
  const fetchedAt = new Date().toISOString();
  const dshHome = (home !== os.homedir() && !env?.DSH_HOME)
    ? path.join(home, '.dsh')
    : resolveDshHome({ env, home });

  let creds = { records: {}, refs: {} };
  try {
    creds = await readDshCredentials(dshHome);
  } catch { /* ignore */ }

  let lastAuthError = '';

  // 1. Prefer DeepSeek Account Platform grant already signed in inside DSH (.credentials.yaml)
  const accountRec = creds?.records?.['deepseek-account-platform/default'];
  const accountToken = typeof accountRec?.payload?.token === 'string' ? accountRec.payload.token.trim() : '';
  const rawIssuer = typeof accountRec?.payload?.issuer === 'string' ? accountRec.payload.issuer.trim() : 'https://platform.deepseek.com';
  const issuerOk = (() => {
    try {
      const u = new URL(rawIssuer);
      return u.protocol === 'https:' && u.hostname === 'platform.deepseek.com';
    } catch { return false; }
  })();

  if (accountToken && issuerOk) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetchImpl('https://platform.deepseek.com/api/v0/users/get_user_summary', {
        method: 'GET',
        headers: { Accept: 'application/json', 'x-dsh-auth-token': accountToken },
        signal: controller.signal,
      });
      if (res.ok) {
        const payload = await res.json();
        const topCode = Number(payload?.code ?? -1);
        const bizCode = Number(payload?.data?.biz_code ?? 0);
        if (topCode === 0 && bizCode === 0) {
          const biz = payload?.data?.biz_data || {};
          const normalWallets = Array.isArray(biz.normal_wallets) ? biz.normal_wallets : [];
          const bonusWallets = Array.isArray(biz.bonus_wallets) ? biz.bonus_wallets : [];
          const totalCosts = Array.isArray(biz.total_costs) ? biz.total_costs : [];
          const primaryNormal = normalWallets.find(w => w?.currency === 'CNY') || normalWallets[0];
          const primaryBonus = bonusWallets.find(w => w?.currency === (primaryNormal?.currency || 'CNY')) || bonusWallets[0];
          const primaryCost = totalCosts.find(w => w?.currency === (primaryNormal?.currency || 'CNY')) || totalCosts[0];
          const normalVal = primaryNormal ? Number(primaryNormal.balance) : 0;
          const bonusVal = primaryBonus ? Number(primaryBonus.balance) : 0;
          const totalVal = (Number.isFinite(normalVal) ? normalVal : 0) + (Number.isFinite(bonusVal) ? bonusVal : 0);
          const currency = String(primaryNormal?.currency || primaryBonus?.currency || 'CNY').toUpperCase();
          const symbol = currency === 'USD' ? '$' : currency === 'CNY' ? '¥' : `${currency} `;
          const badge = `${symbol}${round2(totalVal)}`;
          const status = totalVal <= 0 ? 'danger' : (totalVal < 5 ? 'warn' : 'ok');
          const details = [];
          if (primaryNormal) details.push({ label: `充值余额 (${currency})`, value: `${symbol}${round2(normalVal)}` });
          if (primaryBonus && Number.isFinite(bonusVal)) details.push({ label: `赠送余额 (${currency})`, value: `${symbol}${round2(bonusVal)}` });
          if (primaryCost && Number.isFinite(Number(primaryCost.amount))) {
            const cCur = String(primaryCost.currency || currency).toUpperCase();
            const cSym = cCur === 'USD' ? '$' : cCur === 'CNY' ? '¥' : `${cCur} `;
            details.push({ label: `累计消费 (${cCur})`, value: `${cSym}${round2(Number(primaryCost.amount))}` });
          }
          details.push({ label: '凭证来源', value: 'DeepSeek Account（DSH 登录态）' });
          return {
            agent: 'deepseek', ok: true, loginUrl: DEEPSEEK_LOGIN_URL,
            kind: 'quota', source: 'deepseek-billing', isOfficial: true,
            badge, status,
            bars: [],
            summary: `官方账户可用余额 ${badge}（充值 ${symbol}${round2(normalVal)}）`,
            details,
            note: '以上为 DeepSeek 官方账户余额；第三方供应商（YC / va 等）额度请在对应平台查看。',
            error: null, hint: null, fetchedAt,
          };
        }
        if (topCode === 40003) lastAuthError = 'DSH 内置 DeepSeek 账号登录已失效';
      } else if (res.status === 401 || res.status === 403) {
        lastAuthError = 'DSH 内置 DeepSeek 账号登录已失效';
      }
    } catch {
      lastAuthError = '无法连接 DeepSeek 账号余额接口';
    } finally {
      clearTimeout(timer);
    }
  }

  // 2. Fallback to DEEPSEEK_API_KEY (env or DSH .credentials.yaml refs)
  let apiKey = String(env?.DEEPSEEK_API_KEY || '').trim();
  let keySource = apiKey ? '环境变量 DEEPSEEK_API_KEY' : '';
  if (!apiKey) {
    const fromCred = typeof creds?.refs?.DEEPSEEK_API_KEY === 'string' ? creds.refs.DEEPSEEK_API_KEY.trim() : '';
    if (fromCred) {
      apiKey = fromCred;
      keySource = 'DSH .credentials.yaml';
    }
  }

  if (!apiKey) {
    return {
      agent: 'deepseek', ok: false, needsLogin: true, loginUrl: DEEPSEEK_LOGIN_URL,
      kind: 'quota', source: 'deepseek-billing', isOfficial: true,
      badge: '去登录', status: lastAuthError ? 'danger' : 'muted', bars: [], details: [],
      error: lastAuthError || '未检测到 DeepSeek 登录态或 DEEPSEEK_API_KEY',
      hint: '点击「前往登录」打开 DeepSeek 开放平台查看余额，或在 DSH 中登录官方账号 / 配置 DEEPSEEK_API_KEY。',
      fetchedAt,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl('https://api.deepseek.com/user/balance', {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}` },
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        agent: 'deepseek', ok: false, needsLogin: true, loginUrl: DEEPSEEK_LOGIN_URL,
        kind: 'quota', source: 'deepseek-billing', isOfficial: true,
        badge: '去登录', status: res.status === 401 || res.status === 403 ? 'danger' : 'muted',
        bars: [], details: [],
        error: res.status === 401 || res.status === 403 ? 'DeepSeek 登录凭证已失效或无权限' : `余额查询失败（HTTP ${res.status}）`,
        hint: '点击「前往登录」打开 DeepSeek 开放平台重新确认账号与余额。',
        fetchedAt,
      };
    }
    const payload = await res.json();
    const infos = Array.isArray(payload?.balance_infos) ? payload.balance_infos : [];
    const primary = infos.find(item => item?.currency === 'CNY') || infos[0];
    const totalVal = primary ? Number(primary.total_balance) : NaN;
    const currency = String(primary?.currency || 'CNY').toUpperCase();
    const symbol = currency === 'USD' ? '$' : currency === 'CNY' ? '¥' : `${currency} `;
    const badge = Number.isFinite(totalVal) ? `${symbol}${round2(totalVal)}` : (payload?.is_available ? '可用' : '余额不足');
    const status = !payload?.is_available || (Number.isFinite(totalVal) && totalVal <= 0)
      ? 'danger'
      : (Number.isFinite(totalVal) && totalVal < 5 ? 'warn' : 'ok');
    const details = [];
    for (const item of infos) {
      const cur = String(item?.currency || '').toUpperCase();
      const sym = cur === 'USD' ? '$' : cur === 'CNY' ? '¥' : `${cur} `;
      details.push({ label: `${cur} 总余额`, value: `${sym}${item.total_balance ?? '0'}` });
      if (item.topped_up_balance !== undefined) details.push({ label: `${cur} 充值余额`, value: `${sym}${item.topped_up_balance}` });
      if (item.granted_balance !== undefined) details.push({ label: `${cur} 赠送余额`, value: `${sym}${item.granted_balance}` });
    }
    if (keySource) details.push({ label: '凭证来源', value: keySource });
    return {
      agent: 'deepseek', ok: true, loginUrl: DEEPSEEK_LOGIN_URL,
      kind: 'quota', source: 'deepseek-billing', isOfficial: true,
      badge, status,
      bars: [],
      summary: Number.isFinite(totalVal) ? `官方账户可用余额 ${symbol}${round2(totalVal)}` : '官方账户状态正常',
      details,
      note: '以上为 DeepSeek 官方 API 余额；第三方供应商（YC / va 等）额度请在对应平台查看。',
      error: null, hint: null, fetchedAt,
    };
  } catch (err) {
    return {
      agent: 'deepseek', ok: false, needsLogin: true, loginUrl: DEEPSEEK_LOGIN_URL,
      kind: 'quota', source: 'deepseek-billing', isOfficial: true,
      badge: '去登录', status: 'muted', bars: [], details: [],
      error: err?.name === 'AbortError' ? 'DeepSeek 余额接口请求超时' : '无法连接 DeepSeek 余额接口',
      hint: '点击「前往登录」打开 DeepSeek 开放平台查看。',
      fetchedAt,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function createBalanceService(deps = {}) {
  const cache = new Map();
  const inFlight = new Map();
  const seqMap = new Map();

  async function queryAgent(agent) {
    const commands = deps.getCommands?.() || {};
    const home = deps.home || os.homedir();
    const env = deps.env || process.env;
    const fetchImpl = deps.fetchImpl || fetch;
    if (agent === 'codebuddy') return fetchCodeBuddyBalance({ home, env, fetchImpl, browserFetch: deps.browserFetch });
    if (agent === 'opencode') return fetchOpenCodeBalance({ home, ...(env.XDG_DATA_HOME ? { dbPath: path.join(env.XDG_DATA_HOME, 'opencode', 'opencode.db') } : {}) });
    if (agent === 'codex') {
      const activeCodex = deps.getCodexProvider?.();
      if (activeCodex && typeof activeCodex === 'object') {
        return {
          agent: 'codex',
          ok: true,
          kind: 'quota',
          source: 'codex-provider',
          isOfficial: false,
          plan: activeCodex.displayName || activeCodex.id,
          badge: activeCodex.displayName || activeCodex.id,
          status: 'ok',
          summary: `自定义供应商：${activeCodex.displayName || activeCodex.id}`,
          bars: [],
          details: [
            { label: '接口地址', value: activeCodex.baseURL || '自定义接口' },
            { label: '模式', value: '不使用 ChatGPT Plus 配额' },
          ],
          fetchedAt: new Date().toISOString(),
        };
      }
      const codexProfile = deps.getCodexProfile?.();
      const dirs = [
        ...(codexProfile ? [path.join(codexProfile, 'sessions')] : []),
        env.CODEX_HOME ? path.join(env.CODEX_HOME, 'sessions') : path.join(home, '.codex', 'sessions'),
      ];
      return fetchCodexBalance({ home, sessionsDirs: dirs });
    }
    if (agent === 'claude') return fetchClaudeBalance({ home, env, fetchImpl });
    if (agent === 'antigravity') return fetchAntigravityBalance({ home, env, fetchImpl, command: commands.antigravity, skipCli: deps.skipCli });
    if (agent === 'deepseek') return fetchDeepSeekBalance({ home, env, fetchImpl });
    throw new Error(`未知引擎: ${agent}`);
  }

  async function getOne(agent, { force = false } = {}) {
    if (!AGENTS.includes(agent)) throw new Error(`未知引擎: ${agent}`);
    const hit = cache.get(agent);
    const ttl = hit?.value?.ok ? CACHE_TTL_MS : 5_000;
    if (!force && hit && Date.now() - hit.at < ttl) return hit.value;
    if (!force && inFlight.has(agent)) return inFlight.get(agent);
    const seq = (seqMap.get(agent) || 0) + 1;
    seqMap.set(agent, seq);
    const promise = queryAgent(agent)
      .catch(err => ({
        agent, ok: false, needsLogin: true, loginUrl: AGENT_LOGIN_URLS[agent] || null,
        kind: 'quota', source: 'error', isOfficial: false,
        badge: '去登录', status: 'muted', bars: [], details: [],
        error: String(err?.message || '查询失败'), fetchedAt: new Date().toISOString(),
      }))
      .then(value => {
        if (seqMap.get(agent) === seq) cache.set(agent, { at: Date.now(), value });
        return value;
      })
      .finally(() => {
        if (inFlight.get(agent) === promise) inFlight.delete(agent);
      });
    inFlight.set(agent, promise);
    return promise;
  }

  async function getAll(options = {}) {
    const force = Boolean(options?.force);
    const list = Array.isArray(options?.agents) && options.agents.length
      ? options.agents.filter(a => AGENTS.includes(a))
      : AGENTS;
    const entries = await Promise.all(list.map(async agent => [agent, await getOne(agent, { force })]));
    return Object.fromEntries(entries);
  }

  return {
    getOne,
    getAll,
    invalidate(agent) {
      if (agent) {
        seqMap.set(agent, (seqMap.get(agent) || 0) + 1);
        cache.delete(agent);
      } else {
        for (const a of AGENTS) seqMap.set(a, (seqMap.get(a) || 0) + 1);
        cache.clear();
      }
    },
  };
}

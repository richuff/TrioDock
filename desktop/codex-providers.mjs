import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,59}$/i;
const STORE_KEY = 'codexProviders';
const MANAGED_HEADER = '# managed-by: TrioDock codex-providers (auto-updated on switch)';

export const CODEX_PROVIDER_PRESETS = [
  {
    key: 'openai',
    id: 'openai-api',
    displayName: 'OpenAI 官方 API',
    baseURL: 'https://api.openai.com/v1',
    wireApi: 'responses',
    authMode: 'env_key',
    defaultModel: 'gpt-5.2-codex',
  },
  {
    key: 'openrouter',
    id: 'openrouter',
    displayName: 'OpenRouter',
    baseURL: 'https://openrouter.ai/api/v1',
    wireApi: 'responses',
    authMode: 'env_key',
    defaultModel: 'openai/gpt-5.2-codex',
  },
  {
    key: 'local-proxy',
    id: 'local-proxy',
    displayName: '本地代理 (CC-Switch)',
    baseURL: 'http://127.0.0.1:15721/v1',
    wireApi: 'responses',
    authMode: 'none',
    defaultModel: '',
  },
  {
    key: 'custom',
    id: '',
    displayName: '',
    baseURL: '',
    wireApi: 'responses',
    authMode: 'env_key',
    defaultModel: '',
  },
];

function cleanText(value, maxLen = 200) {
  const s = String(value ?? '').trim();
  if (!s || /[\r\n\0]/.test(s)) return '';
  return s.slice(0, maxLen);
}

function normalizeProviderId(raw) {
  const id = String(raw || '').trim().toLowerCase();
  if (!PROVIDER_ID_RE.test(id)) {
    throw new Error('供应商 ID 仅支持字母、数字、点、下划线和短横线（1–60 位，须以字母或数字开头）');
  }
  return id;
}

export function normalizeCodexBaseUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) throw new Error('请填写接口地址（Base URL）');
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('接口地址格式无效，请填写完整的 http:// 或 https:// URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('接口地址仅支持 http:// 或 https:// 协议');
  }
  if (parsed.username || parsed.password) {
    throw new Error('接口地址中请勿包含账号或密码');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

function normalizeWireApi(value) {
  return value === 'chat' ? 'chat' : 'responses';
}

function normalizeAuthMode(value) {
  return value === 'none' ? 'none' : 'env_key';
}

function maskSecret(secret) {
  const s = String(secret || '').trim();
  if (!s) return '';
  if (s.length <= 6) return '***';
  const head = s.startsWith('sk-') ? 'sk-' : s.slice(0, 3);
  return `${head}***${s.slice(-2)}`;
}

function scrubSecret(text, secret) {
  const raw = String(text || '');
  return secret ? raw.replaceAll(secret, '[REDACTED]') : raw;
}

function normalizeModelsList(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  const seen = new Set();
  for (const item of input) {
    const id = typeof item === 'string' ? cleanText(item, 160) : cleanText(item?.id, 160);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = typeof item === 'object' && item?.name ? cleanText(item.name, 160) : id;
    out.push({ id, name: name || id });
    if (out.length >= 200) break;
  }
  return out;
}

function readState(store) {
  const raw = store.get(STORE_KEY, null);
  if (!raw || typeof raw !== 'object') return { activeId: '', items: [] };
  const items = Array.isArray(raw.items) ? raw.items.filter(item => item && typeof item.id === 'string') : [];
  const activeId = typeof raw.activeId === 'string' && items.some(item => item.id === raw.activeId)
    ? raw.activeId
    : '';
  return { activeId, items };
}

function writeState(store, state) {
  store.set(STORE_KEY, {
    activeId: state.activeId || '',
    items: Array.isArray(state.items) ? state.items : [],
  });
}

function decryptToken(record, secretBox) {
  if (!record?.tokenEncrypted || !secretBox?.isAvailable?.()) return '';
  try {
    return String(secretBox.decrypt(record.tokenEncrypted) || '');
  } catch {
    return '';
  }
}

function sanitizeView(record, activeId, secretBox) {
  const hasEncrypted = Boolean(record?.tokenEncrypted);
  const decrypted = hasEncrypted ? decryptToken(record, secretBox) : '';
  return {
    id: record.id,
    displayName: record.displayName || record.id,
    baseURL: record.baseURL || '',
    wireApi: normalizeWireApi(record.wireApi),
    authMode: normalizeAuthMode(record.authMode),
    hasApiKey: hasEncrypted,
    apiKeyPreview: decrypted ? maskSecret(decrypted) : (hasEncrypted ? '已加密保存' : ''),
    defaultModel: record.defaultModel || '',
    models: Array.isArray(record.models) ? record.models : [],
    isActive: record.id === activeId,
    updatedAt: record.updatedAt || null,
  };
}

export function getCodexProvidersSnapshot(store, secretBox) {
  const state = readState(store);
  return {
    activeId: state.activeId,
    encryptionAvailable: Boolean(secretBox?.isAvailable?.()),
    providers: state.items.map(item => sanitizeView(item, state.activeId, secretBox)),
    presets: CODEX_PROVIDER_PRESETS,
  };
}

export function saveCodexProvider(store, secretBox, input) {
  if (!input || typeof input !== 'object') throw new Error('无效的供应商配置');
  const id = normalizeProviderId(input.id);
  const displayName = cleanText(input.displayName, 80) || id;
  const baseURL = normalizeCodexBaseUrl(input.baseURL);
  const wireApi = normalizeWireApi(input.wireApi);
  const authMode = normalizeAuthMode(input.authMode);

  const state = readState(store);
  const idx = state.items.findIndex(item => item.id === id);
  const existing = idx >= 0 ? state.items[idx] : null;

  const defaultModel = input.defaultModel !== undefined ? cleanText(input.defaultModel, 160) : (existing?.defaultModel || '');
  const models = input.models !== undefined ? normalizeModelsList(input.models) : (Array.isArray(existing?.models) ? existing.models : []);

  let tokenEncrypted = existing?.tokenEncrypted || '';
  if (input.clearApiKey === true) {
    tokenEncrypted = '';
  } else if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
    if (!secretBox?.isAvailable?.()) {
      throw new Error('当前运行环境不支持系统凭据加密，请在桌面端保存 Codex 供应商密钥');
    }
    const cleanKey = input.apiKey.trim();
    if (cleanKey.length > 512) throw new Error('密钥长度超出限制（最多 512 字符）');
    tokenEncrypted = secretBox.encrypt(cleanKey);
  }

  const record = {
    id,
    displayName,
    baseURL,
    wireApi,
    authMode,
    tokenEncrypted,
    defaultModel,
    models,
    updatedAt: new Date().toISOString(),
  };

  if (idx >= 0) state.items[idx] = record;
  else state.items.push(record);

  if (input.setActive === true) {
    state.activeId = id;
  }
  writeState(store, state);
  return getCodexProvidersSnapshot(store, secretBox);
}

export function deleteCodexProvider(store, secretBox, providerId) {
  const id = normalizeProviderId(providerId);
  const state = readState(store);
  const nextItems = state.items.filter(item => item.id !== id);
  if (nextItems.length === state.items.length) throw new Error('未找到该 Codex 供应商');
  state.items = nextItems;
  if (state.activeId === id) state.activeId = '';
  writeState(store, state);
  return getCodexProvidersSnapshot(store, secretBox);
}

export function setActiveCodexProvider(store, secretBox, providerId) {
  const raw = String(providerId || '').trim().toLowerCase();
  const state = readState(store);
  if (!raw) {
    state.activeId = '';
    writeState(store, state);
    return getCodexProvidersSnapshot(store, secretBox);
  }
  const match = state.items.find(item => item.id === raw);
  if (!match) throw new Error('未找到指定的 Codex 供应商');
  state.activeId = match.id;
  writeState(store, state);
  return getCodexProvidersSnapshot(store, secretBox);
}

export function resolveActiveCodexProvider(store, secretBox) {
  const state = readState(store);
  if (!state.activeId) return null;
  const record = state.items.find(item => item.id === state.activeId);
  if (!record) return null;
  const token = decryptToken(record, secretBox);
  return {
    id: record.id,
    displayName: record.displayName || record.id,
    baseURL: record.baseURL || '',
    wireApi: normalizeWireApi(record.wireApi),
    authMode: normalizeAuthMode(record.authMode),
    token,
    defaultModel: record.defaultModel || '',
    models: Array.isArray(record.models) ? record.models : [],
  };
}

export function buildCodexProviderArgs(provider) {
  if (!provider || typeof provider !== 'object') return [];
  const id = normalizeProviderId(provider.id);
  const tableKey = /^[a-z0-9_]+$/i.test(id) ? id : JSON.stringify(id);
  const fields = [
    `name = ${JSON.stringify(provider.displayName || id)}`,
    `base_url = ${JSON.stringify(provider.baseURL)}`,
    `wire_api = ${JSON.stringify(normalizeWireApi(provider.wireApi))}`,
    'requires_openai_auth = false',
  ];
  if (provider.authMode === 'env_key' && provider.token) {
    fields.push('env_key = "TRIODOCK_CODEX_API_KEY"');
  }
  const args = [
    '-c', `model_provider=${JSON.stringify(id)}`,
    '-c', `model_providers.${tableKey}={ ${fields.join(', ')} }`,
  ];
  if (provider.defaultModel) {
    args.push('-c', `model=${JSON.stringify(provider.defaultModel)}`);
  }
  return args;
}

export function buildCodexProviderEnv(provider) {
  if (!provider || typeof provider !== 'object') return {};
  if (provider.authMode === 'env_key' && provider.token) {
    return { TRIODOCK_CODEX_API_KEY: provider.token };
  }
  return {};
}

export function syncCodexRunnerConfig(codexProfile, provider) {
  if (!codexProfile) return { updated: false, path: '' };
  const configPath = join(codexProfile, 'config.toml');
  try {
    if (!provider || typeof provider !== 'object') {
      if (existsSync(configPath)) {
        const current = readFileSync(configPath, 'utf8');
        if (current.startsWith(MANAGED_HEADER)) {
          unlinkSync(configPath);
          return { updated: true, removed: true, path: configPath };
        }
      }
      return { updated: false, path: configPath };
    }
    const id = normalizeProviderId(provider.id);
    const tableKey = /^[a-z0-9_]+$/i.test(id) ? id : JSON.stringify(id);
    const lines = [
      MANAGED_HEADER,
      `model_provider = ${JSON.stringify(id)}`,
    ];
    if (provider.defaultModel) {
      lines.push(`model = ${JSON.stringify(provider.defaultModel)}`);
    }
    lines.push('');
    lines.push(`[model_providers.${tableKey}]`);
    lines.push(`name = ${JSON.stringify(provider.displayName || id)}`);
    lines.push(`base_url = ${JSON.stringify(provider.baseURL)}`);
    lines.push(`wire_api = ${JSON.stringify(normalizeWireApi(provider.wireApi))}`);
    lines.push('requires_openai_auth = false');
    if (provider.authMode === 'env_key' && provider.token) {
      lines.push('env_key = "TRIODOCK_CODEX_API_KEY"');
    }
    mkdirSync(codexProfile, { recursive: true });
    const tmp = `${configPath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, lines.join('\n') + '\n', 'utf8');
    renameSync(tmp, configPath);
    return { updated: true, removed: false, path: configPath };
  } catch {
    return { updated: false, path: configPath };
  }
}

export function importCodexProvidersFromHome(homeDir = homedir()) {
  const configPath = join(homeDir, '.codex', 'config.toml');
  if (!existsSync(configPath)) return { path: configPath, defaultModel: '', providers: [] };
  let raw = '';
  try {
    raw = readFileSync(configPath, 'utf8');
  } catch {
    return { path: configPath, defaultModel: '', providers: [] };
  }
  let topModel = '';
  let inSection = false;
  let currentId = '';
  const map = new Map();
  const unquote = v => String(v ?? '').trim().replace(/^["']|["']$/g, '');

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const sec = line.match(/^\[model_providers\.(?:"([^"]+)"|([A-Za-z0-9._-]+))\]$/);
    if (sec) {
      inSection = true;
      currentId = (sec[1] || sec[2] || '').trim().toLowerCase();
      if (PROVIDER_ID_RE.test(currentId) && !map.has(currentId)) {
        map.set(currentId, { id: currentId, displayName: currentId, baseURL: '', wireApi: 'responses', hasInlineToken: false, requiresOpenaiAuth: false });
      }
      continue;
    }
    if (line.startsWith('[')) {
      inSection = true;
      currentId = '';
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9._-]+)\s*=\s*(.+)$/);
    if (!kv) continue;
    const [, key, rawVal] = kv;
    if (!inSection && key === 'model') {
      topModel = cleanText(unquote(rawVal), 160);
      continue;
    }
    if (!currentId || !map.has(currentId)) continue;
    const entry = map.get(currentId);
    if (key === 'name') entry.displayName = cleanText(unquote(rawVal), 80) || entry.id;
    else if (key === 'base_url') entry.baseURL = unquote(rawVal);
    else if (key === 'wire_api') entry.wireApi = normalizeWireApi(unquote(rawVal));
    else if (key === 'requires_openai_auth') entry.requiresOpenaiAuth = unquote(rawVal).toLowerCase() === 'true';
    else if (/token|api_key|bearer/i.test(key)) entry.hasInlineToken = true;
  }

  const providers = [...map.values()]
    .filter(p => p.baseURL && /^https?:\/\//i.test(p.baseURL))
    .map(p => ({
      id: p.id,
      displayName: p.displayName,
      baseURL: p.baseURL.replace(/\/+$/, ''),
      wireApi: p.wireApi,
      authMode: p.hasInlineToken ? 'env_key' : 'none',
      hasInlineToken: p.hasInlineToken,
      defaultModel: topModel,
    }));
  return { path: configPath, defaultModel: topModel, providers };
}

export async function testCodexProviderConnection(input, { store, secretBox, fetchImpl = globalThis.fetch } = {}) {
  if (!input || typeof input !== 'object') throw new Error('无效的测试参数');
  const baseURL = normalizeCodexBaseUrl(input.baseURL);
  const authMode = normalizeAuthMode(input.authMode);
  let token = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (!token && authMode === 'env_key' && input.id && store) {
    const state = readState(store);
    const existing = state.items.find(item => item.id === String(input.id).trim().toLowerCase());
    if (existing) token = decryptToken(existing, secretBox);
  }
  if (typeof fetchImpl !== 'function') throw new Error('当前环境不支持网络请求');

  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const candidates = baseURL.endsWith('/v1')
    ? [`${baseURL}/models`]
    : [`${baseURL}/v1/models`, `${baseURL}/models`];

  let lastError = '';
  let lastStatus = 0;
  for (const url of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const resp = await fetchImpl(url, { method: 'GET', headers, signal: controller.signal });
      lastStatus = resp.status;
      if (resp.status === 404 && candidates.length > 1 && url !== candidates.at(-1)) {
        continue;
      }
      const text = await resp.text().catch(() => '');
      if (!resp.ok) {
        let detail = text.slice(0, 260);
        try {
          const parsed = JSON.parse(text);
          detail = parsed?.error?.message || parsed?.message || detail;
        } catch { /* raw text */ }
        return {
          ok: false,
          status: resp.status,
          url,
          message: scrubSecret(`HTTP ${resp.status}${detail ? `：${detail}` : ''}`, token),
          models: [],
        };
      }
      let models = [];
      try {
        const parsed = JSON.parse(text);
        const list = Array.isArray(parsed?.data) ? parsed.data : (Array.isArray(parsed?.models) ? parsed.models : []);
        const seen = new Set();
        for (const item of list) {
          const id = cleanText(item?.id || item?.name, 160);
          if (!id || seen.has(id)) continue;
          seen.add(id);
          models.push({ id, name: cleanText(item?.display_name || item?.name || id, 160) || id });
          if (models.length >= 100) break;
        }
      } catch { /* non-JSON ok */ }
      return {
        ok: true,
        status: resp.status,
        url,
        message: models.length ? `连接成功，拉取到 ${models.length} 个模型` : '连接成功（服务端未返回模型列表，可手动填写模型）',
        models,
      };
    } catch (err) {
      lastError = err?.name === 'AbortError' ? '请求超时（12s）' : scrubSecret(err?.message || String(err), token);
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    ok: false,
    status: lastStatus,
    url: candidates[0],
    message: lastError || `HTTP ${lastStatus || 0} 连接失败`,
    models: [],
  };
}

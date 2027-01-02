const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,59}$/i;
const STORE_KEY = 'claudeProviders';

export const CLAUDE_PROVIDER_PRESETS = [
  {
    key: 'anthropic',
    id: 'anthropic',
    displayName: 'Anthropic 官方',
    baseURL: 'https://api.anthropic.com',
    authMode: 'api_key',
    defaultModel: '',
    sonnetModel: '',
    opusModel: '',
    haikuModel: '',
  },
  {
    key: 'bigmodel',
    id: 'bigmodel',
    displayName: '智谱 BigModel',
    baseURL: 'https://open.bigmodel.cn/api/anthropic',
    authMode: 'auth_token',
    defaultModel: 'glm-5.1',
    sonnetModel: 'glm-5.1',
    opusModel: 'glm-5.1',
    haikuModel: 'glm-4.5-air',
  },
  {
    key: 'minimax',
    id: 'minimax',
    displayName: 'MiniMax Anthropic',
    baseURL: 'https://api.minimaxi.com/anthropic',
    authMode: 'auth_token',
    defaultModel: 'MiniMax-M2.7',
    sonnetModel: 'MiniMax-M2.7',
    opusModel: 'MiniMax-M2.7',
    haikuModel: 'MiniMax-M2.7-highspeed',
  },
  {
    key: 'moonshot',
    id: 'moonshot',
    displayName: 'Kimi / Moonshot',
    baseURL: 'https://api.moonshot.cn/anthropic',
    authMode: 'auth_token',
    defaultModel: 'kimi-k2.5',
    sonnetModel: 'kimi-k2.5',
    opusModel: 'kimi-k2.5',
    haikuModel: 'kimi-k2.5',
  },
  {
    key: 'deepseek',
    id: 'deepseek',
    displayName: 'DeepSeek Anthropic',
    baseURL: 'https://api.deepseek.com/anthropic',
    authMode: 'auth_token',
    defaultModel: 'deepseek-chat',
    sonnetModel: 'deepseek-chat',
    opusModel: 'deepseek-reasoner',
    haikuModel: 'deepseek-chat',
  },
  {
    key: 'custom',
    id: '',
    displayName: '',
    baseURL: '',
    authMode: 'auth_token',
    defaultModel: '',
    sonnetModel: '',
    opusModel: '',
    haikuModel: '',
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

export function normalizeClaudeBaseUrl(raw) {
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

function normalizeAuthMode(value) {
  return value === 'api_key' ? 'api_key' : 'auth_token';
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
    authMode: normalizeAuthMode(record.authMode),
    hasApiKey: hasEncrypted,
    apiKeyPreview: decrypted ? maskSecret(decrypted) : (hasEncrypted ? '已加密保存' : ''),
    defaultModel: record.defaultModel || '',
    smallFastModel: record.smallFastModel || '',
    sonnetModel: record.sonnetModel || '',
    opusModel: record.opusModel || '',
    haikuModel: record.haikuModel || '',
    models: Array.isArray(record.models) ? record.models : [],
    isActive: record.id === activeId,
    updatedAt: record.updatedAt || null,
  };
}

export function getClaudeProvidersSnapshot(store, secretBox) {
  const state = readState(store);
  return {
    activeId: state.activeId,
    encryptionAvailable: Boolean(secretBox?.isAvailable?.()),
    providers: state.items.map(item => sanitizeView(item, state.activeId, secretBox)),
    presets: CLAUDE_PROVIDER_PRESETS,
  };
}

export function saveClaudeProvider(store, secretBox, input) {
  if (!input || typeof input !== 'object') throw new Error('无效的供应商配置');
  const id = normalizeProviderId(input.id);
  const displayName = cleanText(input.displayName, 80) || id;
  const baseURL = normalizeClaudeBaseUrl(input.baseURL);
  const authMode = normalizeAuthMode(input.authMode);

  const state = readState(store);
  const idx = state.items.findIndex(item => item.id === id);
  const existing = idx >= 0 ? state.items[idx] : null;

  const defaultModel = input.defaultModel !== undefined ? cleanText(input.defaultModel, 160) : (existing?.defaultModel || '');
  const smallFastModel = input.smallFastModel !== undefined ? cleanText(input.smallFastModel, 160) : (existing?.smallFastModel || '');
  const sonnetModel = input.sonnetModel !== undefined ? cleanText(input.sonnetModel, 160) : (existing?.sonnetModel || '');
  const opusModel = input.opusModel !== undefined ? cleanText(input.opusModel, 160) : (existing?.opusModel || '');
  const haikuModel = input.haikuModel !== undefined ? cleanText(input.haikuModel, 160) : (existing?.haikuModel || '');
  const models = input.models !== undefined ? normalizeModelsList(input.models) : (Array.isArray(existing?.models) ? existing.models : []);

  let tokenEncrypted = existing?.tokenEncrypted || '';
  if (input.clearApiKey === true) {
    tokenEncrypted = '';
  } else if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
    if (!secretBox?.isAvailable?.()) {
      throw new Error('当前运行环境不支持系统凭据加密，请在桌面端保存 Claude 供应商密钥');
    }
    const cleanKey = input.apiKey.trim();
    if (cleanKey.length > 512) throw new Error('密钥长度超出限制（最多 512 字符）');
    tokenEncrypted = secretBox.encrypt(cleanKey);
  }

  const record = {
    id,
    displayName,
    baseURL,
    authMode,
    tokenEncrypted,
    defaultModel,
    smallFastModel,
    sonnetModel,
    opusModel,
    haikuModel,
    models,
    updatedAt: new Date().toISOString(),
  };

  if (idx >= 0) state.items[idx] = record;
  else state.items.push(record);

  if (input.setActive === true) {
    state.activeId = id;
  }
  writeState(store, state);
  return getClaudeProvidersSnapshot(store, secretBox);
}

export function deleteClaudeProvider(store, secretBox, providerId) {
  const id = normalizeProviderId(providerId);
  const state = readState(store);
  const nextItems = state.items.filter(item => item.id !== id);
  if (nextItems.length === state.items.length) throw new Error('未找到该 Claude 供应商');
  state.items = nextItems;
  if (state.activeId === id) state.activeId = '';
  writeState(store, state);
  return getClaudeProvidersSnapshot(store, secretBox);
}

export function setActiveClaudeProvider(store, secretBox, providerId) {
  const raw = String(providerId || '').trim().toLowerCase();
  const state = readState(store);
  if (!raw) {
    state.activeId = '';
    writeState(store, state);
    return getClaudeProvidersSnapshot(store, secretBox);
  }
  const match = state.items.find(item => item.id === raw);
  if (!match) throw new Error('未找到指定的 Claude 供应商');
  state.activeId = match.id;
  writeState(store, state);
  return getClaudeProvidersSnapshot(store, secretBox);
}

export function resolveActiveClaudeProvider(store, secretBox) {
  const state = readState(store);
  if (!state.activeId) return null;
  const record = state.items.find(item => item.id === state.activeId);
  if (!record) return null;
  const token = decryptToken(record, secretBox);
  return {
    id: record.id,
    displayName: record.displayName || record.id,
    baseURL: record.baseURL || '',
    authMode: normalizeAuthMode(record.authMode),
    token,
    defaultModel: record.defaultModel || '',
    smallFastModel: record.smallFastModel || '',
    sonnetModel: record.sonnetModel || '',
    opusModel: record.opusModel || '',
    haikuModel: record.haikuModel || '',
    models: Array.isArray(record.models) ? record.models : [],
  };
}

export function buildClaudeProviderEnv(provider) {
  if (!provider || typeof provider !== 'object') return {};
  const out = {};
  if (provider.baseURL) out.ANTHROPIC_BASE_URL = provider.baseURL;
  if (provider.token) {
    if (provider.authMode === 'api_key') {
      out.ANTHROPIC_API_KEY = provider.token;
    } else {
      out.ANTHROPIC_AUTH_TOKEN = provider.token;
    }
  }
  if (provider.defaultModel) out.ANTHROPIC_MODEL = provider.defaultModel;
  if (provider.smallFastModel) out.ANTHROPIC_SMALL_FAST_MODEL = provider.smallFastModel;
  if (provider.sonnetModel) out.ANTHROPIC_DEFAULT_SONNET_MODEL = provider.sonnetModel;
  if (provider.opusModel) out.ANTHROPIC_DEFAULT_OPUS_MODEL = provider.opusModel;
  if (provider.haikuModel) out.ANTHROPIC_DEFAULT_HAIKU_MODEL = provider.haikuModel;
  return out;
}

export async function testClaudeProviderConnection(input, { store, secretBox, fetchImpl = globalThis.fetch } = {}) {
  if (!input || typeof input !== 'object') throw new Error('无效的测试参数');
  const baseURL = normalizeClaudeBaseUrl(input.baseURL);
  const authMode = normalizeAuthMode(input.authMode);
  let token = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (!token && input.id && store) {
    const state = readState(store);
    const existing = state.items.find(item => item.id === String(input.id).trim().toLowerCase());
    if (existing) token = decryptToken(existing, secretBox);
  }
  if (typeof fetchImpl !== 'function') throw new Error('当前环境不支持网络请求');

  const headers = {
    Accept: 'application/json',
    'anthropic-version': '2023-06-01',
  };
  if (token) {
    if (authMode === 'api_key') headers['x-api-key'] = token;
    else headers.Authorization = `Bearer ${token}`;
  }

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
      } catch { /* endpoint returned non-JSON ok */ }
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

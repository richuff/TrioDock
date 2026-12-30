import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import yaml from 'js-yaml';

const PATCH_HEADER = [
  '# Your patch layer for this dsh profile, applied after every bundle layer:',
  '# a top-level YAML array of loader patch entries (id-targeted config',
  '# overrides, disables, and insert lists; `!!js` expressions allowed).',
].join('\n') + '\n';

const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,48}$/;
const CREDENTIAL_REF_RE = /^[A-Za-z_][A-Za-z0-9_]{0,80}$/;

export const SUPPORTED_DEEPSEEK_PROTOCOLS = [
  { id: 'openai-completions', label: 'OpenAI Chat Completions', desc: '最常见 OpenAI 兼容协议（/chat/completions）' },
  { id: 'openai-responses', label: 'OpenAI Responses API', desc: 'OpenAI 新一代 Responses 协议（/responses）' },
  { id: 'anthropic-messages', label: 'Anthropic Messages API', desc: 'Claude / Anthropic 兼容协议（/v1/messages）' },
];

export const DEEPSEEK_PROVIDER_PRESETS = [
  {
    key: 'deepseek',
    id: 'deepseek-custom',
    displayName: 'DeepSeek 官方 API',
    api: 'openai-completions',
    baseURL: 'https://api.deepseek.com/v1',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    models: [
      { id: 'deepseek-chat', name: 'DeepSeek Chat', contextWindow: 128000, maxTokens: 8192 },
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', contextWindow: 128000, maxTokens: 64000 },
    ],
  },
  {
    key: 'openai',
    id: 'openai-custom',
    displayName: 'OpenAI',
    api: 'openai-responses',
    baseURL: 'https://api.openai.com/v1',
    apiKeyEnv: 'OPENAI_API_KEY',
    models: [
      { id: 'gpt-5.4', name: 'GPT-5.4', contextWindow: 400000, maxTokens: 32768 },
      { id: 'gpt-5.4-mini', name: 'GPT-5.4 Mini', contextWindow: 400000, maxTokens: 32768 },
    ],
  },
  {
    key: 'anthropic',
    id: 'anthropic-custom',
    displayName: 'Anthropic Claude',
    api: 'anthropic-messages',
    baseURL: 'https://api.anthropic.com',
    apiKeyEnv: 'ANTHROPIC_API_KEY',
    models: [
      { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', contextWindow: 200000, maxTokens: 64000 },
      { id: 'claude-opus-4-6', name: 'Claude Opus 4.6', contextWindow: 200000, maxTokens: 64000 },
    ],
  },
  {
    key: 'openrouter',
    id: 'openrouter',
    displayName: 'OpenRouter',
    api: 'openai-completions',
    baseURL: 'https://openrouter.ai/api/v1',
    apiKeyEnv: 'OPENROUTER_API_KEY',
    models: [
      { id: 'deepseek/deepseek-chat-v3-0324', name: 'DeepSeek V3', contextWindow: 163840 },
    ],
  },
  {
    key: 'siliconflow',
    id: 'siliconflow',
    displayName: '硅基流动 SiliconFlow',
    api: 'openai-completions',
    baseURL: 'https://api.siliconflow.cn/v1',
    apiKeyEnv: 'SILICONFLOW_API_KEY',
    models: [
      { id: 'deepseek-ai/DeepSeek-V3', name: 'DeepSeek-V3', contextWindow: 128000 },
      { id: 'deepseek-ai/DeepSeek-R1', name: 'DeepSeek-R1', contextWindow: 128000 },
    ],
  },
  {
    key: 'databricks',
    id: 'databricks',
    displayName: 'Databricks Model Serving',
    api: 'openai-completions',
    baseURL: 'https://<workspace>.cloud.databricks.com/serving-endpoints',
    apiKeyEnv: 'DATABRICKS_API_KEY',
    defaultContextWindow: 128000,
    defaultMaxTokens: 8192,
    models: [],
  },
  {
    key: 'ollama',
    id: 'ollama',
    displayName: '本地 Ollama',
    api: 'openai-completions',
    baseURL: 'http://127.0.0.1:11434/v1',
    apiKeyEnv: '',
    models: [],
  },
];

const PROTOCOL_SET = new Set(SUPPORTED_DEEPSEEK_PROTOCOLS.map(item => item.id));
const BUILTIN_ACP_PROVIDERS = new Set(['deepseek-official', 'deepseek-account']);

export function isDatabricksBaseUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    const host = parsed.hostname.toLowerCase();
    return host.endsWith('.databricks.com')
      || host.endsWith('.azuredatabricks.net')
      || host.endsWith('.gcp.databricks.com')
      || /\/serving-endpoints(?:\/|$)/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

function normalizeDatabricksBaseUrl(rawUrl) {
  const cleaned = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!isDatabricksBaseUrl(cleaned)) return cleaned;
  try {
    const parsed = new URL(cleaned);
    const path = parsed.pathname.replace(/\/+$/, '');
    if (!path || path === '/api/2.0' || path === '/api/2.0/serving-endpoints') {
      return `${parsed.origin}/serving-endpoints`;
    }
    return cleaned;
  } catch {
    return cleaned;
  }
}

class RawJsExpression {
  constructor(code) {
    this.code = String(code ?? '');
  }
}

const JS_TAG_TYPE = new yaml.Type('tag:yaml.org,2002:js', {
  kind: 'scalar',
  resolve: data => typeof data === 'string',
  construct: data => new RawJsExpression(data),
  instanceOf: RawJsExpression,
  represent: val => val.code,
});

const DSH_YAML_SCHEMA = yaml.DEFAULT_SCHEMA.extend([JS_TAG_TYPE]);

export function resolveDshHome({ env = process.env, home = homedir() } = {}) {
  const safeEnv = env && typeof env === 'object' ? env : {};
  const explicit = typeof safeEnv.DSH_HOME === 'string' ? safeEnv.DSH_HOME.trim() : '';
  if (explicit) return explicit;
  if (process.platform === 'win32' && existsSync('D:\\DSH\\.dsh')) return 'D:\\DSH\\.dsh';
  return join(home || homedir(), '.dsh');
}

export function maskSecret(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  if (raw.length <= 6) return '***';
  return `${raw.slice(0, 3)}***${raw.slice(-2)}`;
}

function stableClone(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (value instanceof RawJsExpression) return new RawJsExpression(value.code);
  if (Array.isArray(value)) return value.map(stableClone);
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = stableClone(v);
  return out;
}

function deepEqual(a, b) {
  try {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  } catch {
    return false;
  }
}

async function writeFileAtomic(filePath, content) {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await writeFile(tmpPath, content, 'utf8');
  try {
    await rename(tmpPath, filePath);
  } catch (err) {
    // Windows fallback when rename across locks fails
    try {
      await writeFile(filePath, content, 'utf8');
    } finally {
      await unlink(tmpPath).catch(() => {});
    }
    if (err?.code && !['EPERM', 'EACCES', 'EEXIST'].includes(err.code)) throw err;
  }
}

export async function readPatchEntries(patchPath) {
  if (!existsSync(patchPath)) return { exists: false, entries: [] };
  const raw = await readFile(patchPath, 'utf8');
  const parsed = yaml.load(raw, { schema: DSH_YAML_SCHEMA });
  return {
    exists: true,
    entries: Array.isArray(parsed) ? parsed : [],
  };
}

async function writePatchEntries(patchPath, entries) {
  const dumped = entries.length
    ? yaml.dump(entries, {
        schema: DSH_YAML_SCHEMA,
        lineWidth: 120,
        noRefs: true,
        quotingType: '"',
        forceQuotes: false,
      })
    : '[]\n';
  await writeFileAtomic(patchPath, PATCH_HEADER + dumped);
}

export async function readDshCredentials(dshHome) {
  const credPath = join(dshHome, '.credentials.yaml');
  if (!existsSync(credPath)) {
    return { path: credPath, exists: false, version: 1, records: {}, refs: {}, extra: {} };
  }
  const raw = await readFile(credPath, 'utf8');
  const parsed = yaml.load(raw) || {};
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { path: credPath, exists: true, version: 1, records: {}, refs: {}, extra: {} };
  }
  // Support legacy flat format gracefully
  if (!('version' in parsed) && !('refs' in parsed) && !('records' in parsed)) {
    const refs = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.trim()) refs[k] = v;
    }
    return { path: credPath, exists: true, version: 1, records: {}, refs, extra: {} };
  }
  const records = parsed.records && typeof parsed.records === 'object' && !Array.isArray(parsed.records) ? parsed.records : {};
  const refs = parsed.refs && typeof parsed.refs === 'object' && !Array.isArray(parsed.refs) ? { ...parsed.refs } : {};
  const extra = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (k !== 'version' && k !== 'records' && k !== 'refs') extra[k] = v;
  }
  return { path: credPath, exists: true, version: 1, records, refs, extra };
}

async function writeDshCredentialRef(dshHome, refName, secretValue) {
  const cleanRef = String(refName || '').trim();
  if (!CREDENTIAL_REF_RE.test(cleanRef)) {
    throw new Error(`凭证变量名格式无效：${cleanRef}（仅允许字母、数字、下划线且不能以数字开头）`);
  }
  const doc = await readDshCredentials(dshHome);
  const nextRefs = { ...doc.refs };
  if (secretValue === null) {
    delete nextRefs[cleanRef];
  } else {
    const trimmed = String(secretValue || '').trim();
    if (!trimmed) return;
    nextRefs[cleanRef] = trimmed;
  }
  const payload = {
    version: 1,
    ...(Object.keys(doc.records).length ? { records: doc.records } : {}),
    ...(Object.keys(nextRefs).length ? { refs: nextRefs } : {}),
    ...doc.extra,
  };
  const dumped = yaml.dump(payload, { lineWidth: 120, noRefs: true, quotingType: '"', forceQuotes: false });
  await writeFileAtomic(doc.path, dumped);
}

function resolveKeyStatus(apiKeyEnv, creds, env) {
  const ref = typeof apiKeyEnv === 'string' ? apiKeyEnv.trim() : '';
  if (!ref) return { hasApiKey: false, apiKeySource: 'none', apiKeyPreview: '', value: '' };
  const fromCreds = typeof creds?.refs?.[ref] === 'string' ? creds.refs[ref].trim() : '';
  if (fromCreds) {
    return { hasApiKey: true, apiKeySource: 'credentials', apiKeyPreview: maskSecret(fromCreds), value: fromCreds };
  }
  const fromEnv = typeof env?.[ref] === 'string' ? env[ref].trim() : '';
  if (fromEnv) {
    return { hasApiKey: true, apiKeySource: 'env', apiKeyPreview: maskSecret(fromEnv), value: fromEnv };
  }
  return { hasApiKey: false, apiKeySource: 'none', apiKeyPreview: '', value: '' };
}

function extractProvidersMap(entries) {
  const row = entries.find(item => item && typeof item === 'object' && item.id === 'llm-pi-ai');
  const map = row?.config?.providers;
  return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
}

function extractDefaultModel(entries) {
  const row = entries.find(item => item && typeof item === 'object' && item.id === 'agent-default-model');
  const provider = typeof row?.config?.provider === 'string' ? row.config.provider.trim() : '';
  const model = typeof row?.config?.model === 'string' ? row.config.model.trim() : '';
  return provider || model ? { provider, model } : null;
}

function upsertPatchEntry(entries, id, name, nextConfig) {
  const list = entries.map(stableClone);
  const idx = list.findIndex(item => item && typeof item === 'object' && item.id === id);
  const nextRow = { id, name, config: nextConfig };
  if (idx >= 0) list[idx] = nextRow;
  else list.push(nextRow);
  return list;
}

function normalizeModelLimits(rawCw, rawMt) {
  let cw = Number.isFinite(Number(rawCw)) && Number(rawCw) >= 1024 ? Math.floor(Number(rawCw)) : undefined;
  let mt = Number.isFinite(Number(rawMt)) && Number(rawMt) >= 1 ? Math.floor(Number(rawMt)) : undefined;
  // Some relays return context_length in max_tokens without context_length set,
  // or set maxTokens === contextWindow which breaks DSH compaction-basic.
  if (cw === undefined && mt !== undefined && mt >= 131072) {
    cw = mt;
    mt = Math.min(65536, Math.max(8192, Math.floor(cw / 4)));
  } else if (cw !== undefined && mt !== undefined && mt >= cw) {
    mt = Math.min(65536, Math.max(4096, Math.floor(cw / 4)));
  }
  return {
    ...(cw !== undefined ? { contextWindow: cw } : {}),
    ...(mt !== undefined ? { maxTokens: mt } : {}),
  };
}

function normalizeModelEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  if (!id) return null;
  const out = {
    id,
    name: String(raw.name || id).trim() || id,
    ...normalizeModelLimits(raw.contextWindow, raw.maxTokens),
  };
  if (Array.isArray(raw.input)) {
    const modalities = [...new Set(raw.input.filter(m => m === 'text' || m === 'image'))];
    if (modalities.length) out.input = modalities;
  }
  return out;
}

function normalizeHeaders(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || '').trim();
    const val = String(v ?? '').trim();
    if (!key || !val) continue;
    if (/[\r\n]/.test(key) || /[\r\n]/.test(val)) {
      throw new Error(`自定义请求头「${key}」包含非法换行符`);
    }
    out[key] = val;
  }
  return Object.keys(out).length ? out : undefined;
}

function sanitizeProviderView(id, raw, { creds, env, inAcp, inWeb, acpRaw, webRaw, acpDefault }) {
  const apiKeyEnv = typeof raw?.apiKeyEnv === 'string' ? raw.apiKeyEnv.trim() : '';
  const keyInfo = resolveKeyStatus(apiKeyEnv, creds, env);
  const models = Array.isArray(raw?.models)
    ? raw.models.map(normalizeModelEntry).filter(Boolean)
    : [];
  const synced = inAcp && (!inWeb || deepEqual(acpRaw, webRaw));
  return {
    id,
    displayName: String(raw?.displayName || id).trim() || id,
    api: PROTOCOL_SET.has(raw?.api) ? raw.api : 'openai-completions',
    baseURL: typeof raw?.baseURL === 'string' ? raw.baseURL.trim() : '',
    apiKeyEnv,
    hasApiKey: keyInfo.hasApiKey,
    apiKeySource: keyInfo.apiKeySource,
    apiKeyPreview: keyInfo.apiKeyPreview,
    defaultContextWindow: Number.isFinite(Number(raw?.defaultContextWindow)) ? Number(raw.defaultContextWindow) : null,
    defaultMaxTokens: Number.isFinite(Number(raw?.defaultMaxTokens)) ? Number(raw.defaultMaxTokens) : null,
    defaultInput: Array.isArray(raw?.defaultInput) ? raw.defaultInput.filter(m => m === 'text' || m === 'image') : [],
    headers: raw?.headers && typeof raw.headers === 'object' && !Array.isArray(raw.headers) ? { ...raw.headers } : {},
    compat: raw?.compat && typeof raw.compat === 'object' && !Array.isArray(raw.compat) ? { ...raw.compat } : {},
    models,
    inAcp,
    inWeb,
    synced,
    isDefault: Boolean(acpDefault?.provider && acpDefault.provider === id),
  };
}

export async function getDeepSeekProvidersSnapshot({ env = process.env, home = homedir() } = {}) {
  const dshHome = resolveDshHome({ env, home });
  const acpPatchPath = join(dshHome, 'profiles', 'acp', 'cordis.patch.yml');
  const webPatchPath = join(dshHome, 'profiles', 'web', 'cordis.patch.yml');
  const [acpPatch, webPatch, creds] = await Promise.all([
    readPatchEntries(acpPatchPath),
    readPatchEntries(webPatchPath),
    readDshCredentials(dshHome),
  ]);

  const acpProviders = extractProvidersMap(acpPatch.entries);
  const webProviders = extractProvidersMap(webPatch.entries);
  const acpDefault = extractDefaultModel(acpPatch.entries);
  const webDefault = extractDefaultModel(webPatch.entries);

  const allIds = [...new Set([...Object.keys(acpProviders), ...Object.keys(webProviders)])];
  const providers = allIds.map(id => sanitizeProviderView(id, acpProviders[id] || webProviders[id], {
    creds,
    env,
    inAcp: Object.hasOwn(acpProviders, id),
    inWeb: Object.hasOwn(webProviders, id),
    acpRaw: acpProviders[id],
    webRaw: webProviders[id],
    acpDefault,
  }));

  const unsyncedWebProviders = providers
    .filter(item => item.inWeb && !item.synced)
    .map(item => ({ id: item.id, displayName: item.displayName, inAcp: item.inAcp }));

  const officialKey = resolveKeyStatus('DEEPSEEK_API_KEY', creds, env);
  const hasAccountLogin = Boolean(creds.records?.['deepseek-account-platform/default']);
  const hasWorkbuddyInWeb = webPatch.entries.some(item => item?.id === 'dsh-connect-workbuddy');

  return {
    dshHome,
    dshHomeExists: existsSync(dshHome),
    acpPatchExists: acpPatch.exists,
    webPatchExists: webPatch.exists,
    defaultModel: acpDefault || {
      provider: hasAccountLogin ? 'deepseek-account' : 'deepseek-official',
      model: hasAccountLogin ? 'deepseek-flash' : 'deepseek-v4-flash',
    },
    webDefaultModel: webDefault,
    builtins: [
      {
        id: 'deepseek-account',
        displayName: 'DeepSeek Account（内置账号）',
        ready: hasAccountLogin,
        note: hasAccountLogin ? '已在 DSH 登录，ACP 可直接使用 DeepSeek-V4.1-Flash / V4-Pro' : '尚未在 DSH 登录官方账号',
        models: ['deepseek-flash', 'deepseek-v4-pro'],
      },
      {
        id: 'deepseek-official',
        displayName: 'DeepSeek Official（官方 Key）',
        ready: officialKey.hasApiKey,
        note: officialKey.hasApiKey ? `已配置 DEEPSEEK_API_KEY（${officialKey.apiKeyPreview}）` : '未配置 DEEPSEEK_API_KEY',
        models: ['deepseek-v4-flash'],
      },
      ...(hasWorkbuddyInWeb ? [{
        id: 'workbuddy',
        displayName: 'WorkBuddy（Web 扩展插件）',
        ready: false,
        webOnly: true,
        note: '仅安装在 dsh web profile；TrioDock 使用 ACP profile，建议在下方管理通用供应商或使用 DeepSeek Account。',
        models: [],
      }] : []),
    ],
    providers,
    unsyncedWebProviders,
    protocols: SUPPORTED_DEEPSEEK_PROTOCOLS,
    presets: DEEPSEEK_PROVIDER_PRESETS,
  };
}

export async function saveDeepSeekProvider(input, { env = process.env, home = homedir() } = {}) {
  const dshHome = resolveDshHome({ env, home });
  const id = String(input?.id || '').trim().toLowerCase();
  if (!PROVIDER_ID_RE.test(id)) {
    throw new Error('供应商 ID 格式无效：仅允许小写字母、数字、连字符或下划线，且以字母/数字开头');
  }
  if (BUILTIN_ACP_PROVIDERS.has(id)) {
    throw new Error(`供应商 ID「${id}」为 DeepSeek Harness 保留内置名，请换一个自定义 ID`);
  }
  const api = String(input?.api || 'openai-completions').trim();
  if (!PROTOCOL_SET.has(api)) {
    throw new Error(`不支持的接口协议：${api}`);
  }
  const rawBaseURL = String(input?.baseURL || '').trim().replace(/\/+$/, '');
  if (!rawBaseURL || !/^https?:\/\/\S+$/i.test(rawBaseURL)) {
    throw new Error('请输入有效的接口地址（需以 http:// 或 https:// 开头）');
  }
  try { new URL(rawBaseURL); } catch { throw new Error('接口地址不是合法的 URL'); }
  const isDatabricks = isDatabricksBaseUrl(rawBaseURL);
  const baseURL = isDatabricks && api !== 'anthropic-messages'
    ? normalizeDatabricksBaseUrl(rawBaseURL)
    : rawBaseURL;

  const displayName = String(input?.displayName || id).trim().slice(0, 80) || id;
  let apiKeyEnv = String(input?.apiKeyEnv ?? '').trim();
  const rawApiKey = typeof input?.apiKey === 'string' ? input.apiKey.trim() : '';
  const clearApiKey = Boolean(input?.clearApiKey);

  if (rawApiKey && !apiKeyEnv) {
    apiKeyEnv = `${id.replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').toUpperCase()}_API_KEY`;
  }
  if (apiKeyEnv && !CREDENTIAL_REF_RE.test(apiKeyEnv)) {
    throw new Error(`凭证变量名格式无效：${apiKeyEnv}（示例：MY_PROVIDER_API_KEY）`);
  }

  const seenModels = new Set();
  const models = [];
  for (const raw of (Array.isArray(input?.models) ? input.models : [])) {
    const clean = normalizeModelEntry(raw);
    if (!clean || seenModels.has(clean.id)) continue;
    seenModels.add(clean.id);
    models.push(clean);
  }
  const headers = normalizeHeaders(input?.headers);
  const defaultContextWindow = Number.isFinite(Number(input?.defaultContextWindow)) && Number(input.defaultContextWindow) >= 1024
    ? Math.floor(Number(input.defaultContextWindow))
    : (isDatabricks ? 128000 : undefined);
  const defaultMaxTokens = Number.isFinite(Number(input?.defaultMaxTokens)) && Number(input.defaultMaxTokens) >= 1
    ? Math.floor(Number(input.defaultMaxTokens))
    : (isDatabricks ? 8192 : undefined);
  const defaultInput = Array.isArray(input?.defaultInput)
    ? [...new Set(input.defaultInput.filter(m => m === 'text' || m === 'image'))]
    : undefined;

  const acpPath = join(dshHome, 'profiles', 'acp', 'cordis.patch.yml');
  const webPath = join(dshHome, 'profiles', 'web', 'cordis.patch.yml');
  const headlessPath = join(dshHome, 'profiles', 'headless', 'cordis.patch.yml');

  if (clearApiKey && apiKeyEnv) {
    let sharedElsewhere = false;
    for (const patchPath of [acpPath, webPath, headlessPath]) {
      if (!existsSync(patchPath)) continue;
      const { entries } = await readPatchEntries(patchPath);
      for (const entry of entries) {
        if (entry?.id === 'llm-pi-ai' && entry?.config?.providers) {
          for (const [provId, provCfg] of Object.entries(entry.config.providers)) {
            if (provId !== id && typeof provCfg?.apiKeyEnv === 'string' && provCfg.apiKeyEnv.trim() === apiKeyEnv) {
              sharedElsewhere = true;
              break;
            }
          }
        }
        if (sharedElsewhere) break;
      }
      if (sharedElsewhere) break;
    }
    if (!sharedElsewhere) {
      await writeDshCredentialRef(dshHome, apiKeyEnv, null);
    }
  } else if (rawApiKey && apiKeyEnv) {
    await writeDshCredentialRef(dshHome, apiKeyEnv, rawApiKey);
  }

  const syncTargets = Array.isArray(input?.syncTargets) && input.syncTargets.length
    ? input.syncTargets
    : ['acp', 'web'];

  const writeProfile = async (patchPath, { createIfMissing = false } = {}) => {
    if (!createIfMissing && !existsSync(dirname(patchPath))) return;
    const { entries } = await readPatchEntries(patchPath);
    const existingRow = entries.find(item => item && typeof item === 'object' && item.id === 'llm-pi-ai');
    const existingConfig = existingRow?.config && typeof existingRow.config === 'object' ? stableClone(existingRow.config) : {};
    const providers = existingConfig.providers && typeof existingConfig.providers === 'object' ? { ...existingConfig.providers } : {};
    const prev = providers[id] && typeof providers[id] === 'object' ? stableClone(providers[id]) : {};

    // Preserve unknown advanced fields (compat, modelOverrides, retryPolicy, etc.)
    const nextProvider = { ...prev };
    nextProvider.displayName = displayName;
    if (apiKeyEnv) nextProvider.apiKeyEnv = apiKeyEnv;
    else delete nextProvider.apiKeyEnv;
    nextProvider.api = api;
    nextProvider.baseURL = baseURL;
    if (models.length) nextProvider.models = models;
    else delete nextProvider.models;
    if (headers) nextProvider.headers = headers;
    else delete nextProvider.headers;
    if (defaultContextWindow !== undefined) nextProvider.defaultContextWindow = defaultContextWindow;
    else delete nextProvider.defaultContextWindow;
    if (defaultMaxTokens !== undefined) nextProvider.defaultMaxTokens = defaultMaxTokens;
    else delete nextProvider.defaultMaxTokens;
    if (defaultInput && defaultInput.length) nextProvider.defaultInput = defaultInput;
    else delete nextProvider.defaultInput;

    if (api === 'openai-completions') {
      const nextCompat = nextProvider.compat && typeof nextProvider.compat === 'object' && !Array.isArray(nextProvider.compat)
        ? { ...nextProvider.compat }
        : {};
      const explicitCompat = input?.compat && typeof input.compat === 'object' && !Array.isArray(input.compat)
        ? input.compat
        : null;
      if (isDatabricks) {
        if (explicitCompat?.supportsStore === undefined && nextCompat.supportsStore === undefined) {
          nextCompat.supportsStore = false;
        }
        if (explicitCompat?.supportsDeveloperRole === undefined && nextCompat.supportsDeveloperRole === undefined) {
          nextCompat.supportsDeveloperRole = false;
        }
      }
      if (explicitCompat) {
        if (typeof explicitCompat.supportsStore === 'boolean') {
          if (explicitCompat.supportsStore === false) nextCompat.supportsStore = false;
          else delete nextCompat.supportsStore;
        }
        if (typeof explicitCompat.supportsDeveloperRole === 'boolean') {
          if (explicitCompat.supportsDeveloperRole === false) nextCompat.supportsDeveloperRole = false;
          else delete nextCompat.supportsDeveloperRole;
        }
      }
      if (Object.keys(nextCompat).length) nextProvider.compat = nextCompat;
      else delete nextProvider.compat;
    }

    providers[id] = nextProvider;
    let nextEntries = upsertPatchEntry(entries, 'llm-pi-ai', '@deepseek-ai/dsh-llm-pi-ai', {
      ...existingConfig,
      providers,
    });

    if (input?.setAsDefault && (input.defaultModelId || models[0]?.id)) {
      const targetModel = String(input.defaultModelId || models[0].id).trim();
      nextEntries = upsertPatchEntry(nextEntries, 'agent-default-model', '@deepseek-ai/dsh-agent-default-model', {
        provider: id,
        model: targetModel,
      });
    }
    await writePatchEntries(patchPath, nextEntries);
  };

  if (syncTargets.includes('acp')) await writeProfile(acpPath, { createIfMissing: true });
  if (syncTargets.includes('web')) await writeProfile(webPath, { createIfMissing: false });
  if (syncTargets.includes('headless') || existsSync(headlessPath)) {
    const h = await readPatchEntries(headlessPath);
    if (syncTargets.includes('headless') || Object.keys(extractProvidersMap(h.entries)).length > 0) {
      await writeProfile(headlessPath, { createIfMissing: false });
    }
  }

  return getDeepSeekProvidersSnapshot({ env, home });
}

export async function deleteDeepSeekProvider(providerId, { removeCredential = false, env = process.env, home = homedir() } = {}) {
  const id = String(providerId || '').trim().toLowerCase();
  if (!PROVIDER_ID_RE.test(id)) throw new Error('无效的供应商 ID');
  const dshHome = resolveDshHome({ env, home });

  let removedApiKeyEnv = '';
  const remainingKeyRefs = new Set();

  for (const profile of ['acp', 'web', 'headless']) {
    const patchPath = join(dshHome, 'profiles', profile, 'cordis.patch.yml');
    if (!existsSync(patchPath)) continue;
    const { entries } = await readPatchEntries(patchPath);
    let changed = false;
    const nextEntries = [];
    for (const entry of entries) {
      if (entry?.id === 'llm-pi-ai' && entry?.config?.providers && Object.hasOwn(entry.config.providers, id)) {
        const clone = stableClone(entry);
        const ref = clone.config.providers[id]?.apiKeyEnv;
        if (typeof ref === 'string' && ref.trim()) removedApiKeyEnv = ref.trim();
        delete clone.config.providers[id];
        changed = true;
        if (Object.keys(clone.config.providers).length > 0) nextEntries.push(clone);
        else {
          const restKeys = Object.keys(clone.config).filter(k => k !== 'providers');
          if (restKeys.length) nextEntries.push(clone);
        }
        continue;
      }
      if (entry?.id === 'agent-default-model' && entry?.config?.provider === id) {
        changed = true;
        continue;
      }
      nextEntries.push(stableClone(entry));
    }
    for (const entry of nextEntries) {
      if (entry?.id === 'llm-pi-ai' && entry?.config?.providers) {
        for (const p of Object.values(entry.config.providers)) {
          if (typeof p?.apiKeyEnv === 'string' && p.apiKeyEnv.trim()) remainingKeyRefs.add(p.apiKeyEnv.trim());
        }
      }
    }
    if (changed) await writePatchEntries(patchPath, nextEntries);
  }

  if (removeCredential && removedApiKeyEnv && !remainingKeyRefs.has(removedApiKeyEnv)) {
    await writeDshCredentialRef(dshHome, removedApiKeyEnv, null);
  }

  return getDeepSeekProvidersSnapshot({ env, home });
}

export async function syncDeepSeekProvidersToAcp({ env = process.env, home = homedir() } = {}) {
  const dshHome = resolveDshHome({ env, home });
  const acpPath = join(dshHome, 'profiles', 'acp', 'cordis.patch.yml');
  const webPath = join(dshHome, 'profiles', 'web', 'cordis.patch.yml');
  const [acpPatch, webPatch] = await Promise.all([
    readPatchEntries(acpPath),
    readPatchEntries(webPath),
  ]);

  const webProviders = extractProvidersMap(webPatch.entries);
  const acpRow = acpPatch.entries.find(item => item && typeof item === 'object' && item.id === 'llm-pi-ai');
  const acpConfig = acpRow?.config && typeof acpRow.config === 'object' ? stableClone(acpRow.config) : {};
  const acpProviders = acpConfig.providers && typeof acpConfig.providers === 'object' ? { ...acpConfig.providers } : {};

  let syncedCount = 0;
  for (const [id, cfg] of Object.entries(webProviders)) {
    if (!deepEqual(acpProviders[id], cfg)) {
      acpProviders[id] = stableClone(cfg);
      syncedCount += 1;
    }
  }

  let nextEntries = acpPatch.entries.map(stableClone);
  if (Object.keys(acpProviders).length > 0) {
    nextEntries = upsertPatchEntry(nextEntries, 'llm-pi-ai', '@deepseek-ai/dsh-llm-pi-ai', {
      ...acpConfig,
      providers: acpProviders,
    });
  }

  // Only carry over web's agent-default-model if its provider is actually available in ACP
  const webDef = extractDefaultModel(webPatch.entries);
  const acpDef = extractDefaultModel(acpPatch.entries);
  if (!acpDef && webDef?.provider && webDef?.model) {
    if (BUILTIN_ACP_PROVIDERS.has(webDef.provider) || Object.hasOwn(acpProviders, webDef.provider)) {
      nextEntries = upsertPatchEntry(nextEntries, 'agent-default-model', '@deepseek-ai/dsh-agent-default-model', {
        provider: webDef.provider,
        model: webDef.model,
      });
    }
  }

  await writePatchEntries(acpPath, nextEntries);
  const snapshot = await getDeepSeekProvidersSnapshot({ env, home });
  return { ...snapshot, syncedCount };
}

export async function setDeepSeekDefaultModel({ provider, model, syncWeb = false } = {}, { env = process.env, home = homedir() } = {}) {
  const cleanProvider = String(provider || '').trim();
  const cleanModel = String(model || '').trim();
  if (!cleanProvider || !cleanModel) throw new Error('请指定有效的供应商和默认模型');
  const dshHome = resolveDshHome({ env, home });

  const targets = [join(dshHome, 'profiles', 'acp', 'cordis.patch.yml')];
  if (syncWeb && existsSync(join(dshHome, 'profiles', 'web'))) {
    targets.push(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'));
  }

  for (const patchPath of targets) {
    const { entries } = await readPatchEntries(patchPath);
    const next = upsertPatchEntry(entries, 'agent-default-model', '@deepseek-ai/dsh-agent-default-model', {
      provider: cleanProvider,
      model: cleanModel,
    });
    await writePatchEntries(patchPath, next);
  }
  return getDeepSeekProvidersSnapshot({ env, home });
}

export async function fetchDeepSeekProviderModels(input, { env = process.env, home = homedir(), fetchImpl = globalThis.fetch } = {}) {
  const baseURL = String(input?.baseURL || '').trim().replace(/\/+$/, '');
  if (!baseURL || !/^https?:\/\/\S+$/i.test(baseURL)) {
    throw new Error('请输入有效的接口地址（需以 http:// 或 https:// 开头）');
  }
  const api = String(input?.api || 'openai-completions').trim();
  const dshHome = resolveDshHome({ env, home });
  let token = typeof input?.apiKey === 'string' ? input.apiKey.trim() : '';
  if (!token && input?.apiKeyEnv) {
    const creds = await readDshCredentials(dshHome);
    token = resolveKeyStatus(input.apiKeyEnv, creds, env).value;
  }

  const headers = { Accept: 'application/json', ...(normalizeHeaders(input?.headers) || {}) };
  const isDatabricks = api !== 'anthropic-messages' && isDatabricksBaseUrl(baseURL);
  let endpoint;
  if (api === 'anthropic-messages') {
    endpoint = /\/v1$/i.test(baseURL) ? `${baseURL}/models` : `${baseURL}/v1/models`;
    if (token && !headers['x-api-key'] && !headers['X-API-Key']) headers['x-api-key'] = token;
    if (!headers['anthropic-version']) headers['anthropic-version'] = '2023-06-01';
  } else if (isDatabricks) {
    let origin = baseURL;
    try { origin = new URL(baseURL).origin; } catch {}
    endpoint = `${origin}/api/2.0/serving-endpoints`;
    if (token && !headers.Authorization && !headers.authorization) headers.Authorization = `Bearer ${token}`;
  } else {
    endpoint = `${baseURL}/models`;
    if (token && !headers.Authorization && !headers.authorization) headers.Authorization = `Bearer ${token}`;
  }

  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetchImpl(endpoint, { method: 'GET', headers, signal: controller.signal });
    const latencyMs = Date.now() - startedAt;
    const rawText = await response.text();
    if (!response.ok) {
      let detail = '';
      try {
        const parsedErr = JSON.parse(rawText);
        detail = parsedErr?.error?.message || parsedErr?.message || '';
      } catch {
        detail = rawText.slice(0, 180).replace(/\s+/g, ' ').trim();
      }
      return {
        ok: false,
        status: response.status,
        latencyMs,
        endpoint,
        models: [],
        message: `HTTP ${response.status}${detail ? `：${detail}` : ''}`,
      };
    }

    let payload;
    try {
      payload = JSON.parse(rawText);
    } catch {
      return {
        ok: false,
        status: response.status,
        latencyMs,
        endpoint,
        models: [],
        message: '接口未返回有效的 JSON 模型列表',
      };
    }

    if (isDatabricks) {
      const endpoints = Array.isArray(payload?.endpoints) ? payload.endpoints : [];
      const seen = new Set();
      const models = [];
      let skippedNonChat = 0;
      let skippedNotReady = 0;
      for (const ep of endpoints) {
        const id = String(ep?.name || '').trim();
        if (!id || seen.has(id)) continue;
        const readyState = String(ep?.state?.ready || '').trim().toUpperCase();
        if (readyState && readyState !== 'READY') {
          skippedNotReady += 1;
          continue;
        }
        const task = String(ep?.task || '').trim().toLowerCase();
        if (
          /embedding|rerank/i.test(task)
          || (!task && /(?:^|[-_/])(embedding|bge|gte|rerank)(?:$|[-_/])/i.test(id))
        ) {
          skippedNonChat += 1;
          continue;
        }
        seen.add(id);
        models.push({
          id,
          name: id,
          contextWindow: 128000,
          maxTokens: 8192,
        });
      }
      const noteParts = [];
      if (skippedNonChat) noteParts.push(`已跳过 ${skippedNonChat} 个向量/非对话端点`);
      if (skippedNotReady) noteParts.push(`已忽略 ${skippedNotReady} 个未就绪端点`);
      const suffix = noteParts.length ? `（${noteParts.join('，')}）` : '';
      return {
        ok: true,
        status: response.status,
        latencyMs,
        endpoint,
        models,
        message: models.length
          ? `连接成功（${latencyMs}ms），发现 ${models.length} 个可用对话端点${suffix}`
          : `连接成功（${latencyMs}ms），但当前工作区暂无可用的 READY 对话端点${suffix}`,
      };
    }

    const list = Array.isArray(payload?.data)
      ? payload.data
      : (Array.isArray(payload?.models) ? payload.models : (Array.isArray(payload) ? payload : []));
    const seen = new Set();
    const models = [];
    for (const item of list) {
      const id = String(typeof item === 'string' ? item : (item?.id || item?.name || '')).trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const cw = Number(item?.context_length ?? item?.contextWindow ?? item?.max_context_length ?? item?.input_token_limit);
      const mt = Number(item?.max_tokens ?? item?.maxTokens ?? item?.max_output_tokens ?? item?.output_token_limit);
      models.push({
        id,
        name: String(item?.display_name || item?.name || id).trim() || id,
        ...normalizeModelLimits(cw, mt),
      });
    }
    return {
      ok: true,
      status: response.status,
      latencyMs,
      endpoint,
      models,
      message: models.length ? `连接成功（${latencyMs}ms），获取到 ${models.length} 个模型` : `连接成功（${latencyMs}ms），但未返回模型列表`,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const msg = err?.name === 'AbortError' ? '请求超时（12s）' : (err?.message || '无法连接到供应商接口');
    return { ok: false, status: 0, latencyMs, endpoint, models: [], message: msg };
  } finally {
    clearTimeout(timer);
  }
}

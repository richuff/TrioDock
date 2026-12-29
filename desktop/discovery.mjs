import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { getDeepSeekProvidersSnapshot } from './deepseek-providers.mjs';
import { run, systemTool } from './process.mjs';

const desktopLabels = {
  claude: 'Claude Desktop',
  codex: 'ChatGPT 桌面端',
  antigravity: 'Antigravity 桌面端',
  opencode: 'OpenCode 桌面端',
  codebuddy: 'CodeBuddy 桌面端',
  deepseek: 'DeepSeek Harness',
};
const claudeEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];
const haikuEfforts = ['low', 'medium', 'high'];
const agyEffortOrder = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const agyEffortPattern = /^(.*)-(minimal|low|medium|high|xhigh|max)$/i;
const agyLabelEffortPattern = /^(.*?)\s*\((Minimal|Low|Medium|High|XHigh|Max)\)$/i;

export function groupAntigravityModels(rawModels) {
  if (!Array.isArray(rawModels)) return rawModels;
  const groups = new Map();
  const output = [];
  for (const model of rawModels) {
    if (!model?.id) continue;
    // Already grouped entries pass straight through
    if (model.variantIds && typeof model.variantIds === 'object') {
      output.push(model);
      continue;
    }
    const idMatch = agyEffortPattern.exec(model.id);
    const labelMatch = agyLabelEffortPattern.exec(model.label || '');
    if (!idMatch || !labelMatch || idMatch[2].toLowerCase() !== labelMatch[2].toLowerCase()) {
      output.push(model);
      continue;
    }
    const baseId = idMatch[1];
    const baseLabel = labelMatch[1].trim();
    const effort = idMatch[2].toLowerCase();
    let group = groups.get(baseId);
    if (!group) {
      group = { id: baseId, label: baseLabel, variantIds: {}, raw: [], isDefault: false };
      groups.set(baseId, group);
      output.push(group);
    }
    group.variantIds[effort] = model.id;
    group.raw.push(model);
    if (model.isDefault) group.isDefault = true;
  }
  return output.map(item => {
    if (!item.raw) return item;
    const efforts = agyEffortOrder.filter(level => Object.hasOwn(item.variantIds, level));
    if (efforts.length <= 1) return item.raw[0];
    const defaultEffort = efforts.includes('medium') ? 'medium' : (efforts.includes('high') ? 'high' : efforts[0]);
    return {
      id: item.id,
      label: item.label,
      efforts,
      defaultEffort,
      variantIds: item.variantIds,
      ...(item.isDefault ? { isDefault: true } : {}),
    };
  });
}

export function normalizeAntigravitySelection(models, modelId, effort = '') {
  if (!modelId || !Array.isArray(models)) return { modelId: modelId || '', effort: effort || '' };
  if (models.some(m => m.id === modelId)) return { modelId, effort: effort || '' };
  for (const model of models) {
    if (!model?.variantIds) continue;
    for (const [level, variantId] of Object.entries(model.variantIds)) {
      if (variantId === modelId) return { modelId: model.id, effort: effort || level };
    }
  }
  return { modelId, effort: effort || '' };
}

export function resolveAntigravityModel(models, modelId, effort) {
  if (!modelId || !Array.isArray(models)) return { modelId: modelId || undefined, effort: effort || undefined };
  const base = models.find(m => m.id === modelId);
  if (!base?.variantIds) return { modelId, effort: effort || undefined };
  const chosen = (effort && base.variantIds[effort]) ? effort : (base.defaultEffort || base.efforts?.[0]);
  return { modelId: base.variantIds[chosen] || modelId, effort: undefined };
}
export const codebuddySupportedModels = [
  'hy4std', 'hy4.1-flash', 'hy4.1-flash-paid', 'minimax-m4', 'qwen4-max',
  'minimax-m4-highspeed', 'deepseek-v4.1-flash', 'kimi-k3.2-flash',
  'glm-5.4', 'glm-5.3', 'glm-5.3-flash', 'glm-5.2', 'space-bunny',
  'minimax-m3.1-flash', 'kimi-k3.1-pro', 'kimi-k3-1', 'kimi-k2.8-preview',
  'deepseek-v4-pro', 'step-5', 'mimo-v2.6-pro',
];

export const deepseekSupportedModels = [
  'deepseek-v4.1-flash', 'deepseek-v4-flash', 'deepseek-v4-pro',
  'deepseek-chat', 'deepseek-reasoner',
];

function cleanModelValue(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 160 || /[\r\n\0]/.test(trimmed)) return '';
  return trimmed;
}

export async function readClaudeModelInfo({ home, env = process.env } = {}) {
  const safeEnv = env && typeof env === 'object' ? env : {};
  const configDir = cleanModelValue(safeEnv.CLAUDE_CONFIG_DIR);
  const baseHome = cleanModelValue(home) || cleanModelValue(safeEnv.USERPROFILE) || cleanModelValue(safeEnv.HOME);
  const settingsPath = configDir
    ? join(configDir, 'settings.json')
    : (baseHome ? join(baseHome, '.claude', 'settings.json') : '');

  let settings = null;
  let source = 'default';
  if (settingsPath) {
    try {
      const raw = await readFile(settingsPath, 'utf8');
      if (raw.length <= 1024 * 1024) {
        const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          settings = parsed;
          source = settingsPath;
        }
      }
    } catch {
      settings = null;
      source = 'default';
    }
  }

  const settingsEnv = settings?.env && typeof settings.env === 'object' && !Array.isArray(settings.env)
    ? settings.env
    : {};
  const readEnvField = key => cleanModelValue(safeEnv[key]) || cleanModelValue(settingsEnv[key]);

  const defaultModelId = cleanModelValue(settings?.model) || readEnvField('ANTHROPIC_MODEL');
  const sonnetTarget = readEnvField('ANTHROPIC_DEFAULT_SONNET_MODEL');
  const opusTarget = readEnvField('ANTHROPIC_DEFAULT_OPUS_MODEL');
  const haikuTarget = readEnvField('ANTHROPIC_DEFAULT_HAIKU_MODEL') || readEnvField('ANTHROPIC_SMALL_FAST_MODEL');
  const opusPlanDescription = opusTarget && sonnetTarget
    ? `规划: ${opusTarget} / 执行: ${sonnetTarget}`
    : (opusTarget ? `规划: ${opusTarget}` : (sonnetTarget ? `执行: ${sonnetTarget}` : 'Opus 规划 / Sonnet 执行'));

  const aliases = [
    { id: 'sonnet', label: 'Claude Sonnet', ...(sonnetTarget ? { description: sonnetTarget } : {}), efforts: claudeEfforts, defaultEffort: 'high' },
    { id: 'opus', label: 'Claude Opus', ...(opusTarget ? { description: opusTarget } : {}), efforts: claudeEfforts, defaultEffort: 'high' },
    { id: 'haiku', label: 'Claude Haiku', ...(haikuTarget ? { description: haikuTarget } : {}), efforts: haikuEfforts, defaultEffort: 'medium' },
    { id: 'opusplan', label: 'Claude Opus Plan', description: opusPlanDescription, efforts: claudeEfforts, defaultEffort: 'high' },
  ];

  const models = [];
  const seen = new Set();
  const isAliasDefault = aliases.some(alias => alias.id === defaultModelId);

  if (defaultModelId && !isAliasDefault) {
    seen.add(defaultModelId);
    models.push({
      id: defaultModelId,
      label: defaultModelId,
      description: '当前本机默认配置',
      efforts: claudeEfforts,
      defaultEffort: 'high',
      isDefault: true,
    });
  }

  for (const alias of aliases) {
    seen.add(alias.id);
    models.push({ ...alias, isDefault: defaultModelId === alias.id });
  }

  if (Array.isArray(settings?.availableModels)) {
    for (const entry of settings.availableModels) {
      const modelId = cleanModelValue(entry);
      if (!modelId || seen.has(modelId)) continue;
      seen.add(modelId);
      models.push({
        id: modelId,
        label: modelId,
        efforts: claudeEfforts,
        defaultEffort: 'high',
        isDefault: false,
      });
    }
  }

  return { models, defaultModelId, source };
}

export async function readCodeBuddyModelInfo({ home, env = process.env } = {}) {
  const safeEnv = env && typeof env === 'object' ? env : {};
  const baseHome = cleanModelValue(home) || cleanModelValue(safeEnv.USERPROFILE) || cleanModelValue(safeEnv.HOME);
  const settingsPath = baseHome ? join(baseHome, '.codebuddy', 'settings.json') : '';
  let settings = null;
  let source = 'default';
  if (settingsPath) {
    try {
      const raw = await readFile(settingsPath, 'utf8');
      if (raw.length <= 1024 * 1024) {
        const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          settings = parsed;
          source = settingsPath;
        }
      }
    } catch {
      settings = null;
      source = 'default';
    }
  }
  const defaultModelId = cleanModelValue(settings?.model) || '';
  const models = [];
  const seen = new Set();
  const push = (id, description) => {
    const clean = cleanModelValue(id);
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    models.push({
      id: clean,
      label: clean,
      ...(description ? { description } : {}),
      isDefault: clean === defaultModelId,
    });
  };
  if (defaultModelId) push(defaultModelId, '当前本机默认配置');
  for (const id of codebuddySupportedModels) push(id, '');
  if (Array.isArray(settings?.availableModels)) {
    for (const id of settings.availableModels) push(id, '本机可用模型');
  }
  return { models, defaultModelId, source };
}

function formatContextWindowTag(tokens) {
  const n = Number(tokens);
  if (!Number.isFinite(n) || n < 1024) return '';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  return `${Math.round(n / 1000)}K`;
}

const DEEPSEEK_ACP_EFFORTS = ['off', 'low', 'high', 'max'];

export async function readDeepSeekModelInfo({ env = process.env, home = homedir() } = {}) {
  const snap = await getDeepSeekProvidersSnapshot({ env, home }).catch(() => null);
  const defaultProvider = snap?.defaultModel?.provider || '';
  const defaultModel = snap?.defaultModel?.model || '';
  const defaultModelId = defaultProvider && defaultModel ? `${defaultProvider}/${defaultModel}` : defaultModel;
  const source = snap?.acpPatchExists
    ? join(snap.dshHome, 'profiles', 'acp', 'cordis.patch.yml')
    : (snap?.webPatchExists ? join(snap.dshHome, 'profiles', 'web', 'cordis.patch.yml') : 'default');

  const models = [];
  const seen = new Set();
  const push = (id, label, description, extra = {}) => {
    const clean = cleanModelValue(id);
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    models.push({
      id: clean,
      label: cleanModelValue(label) || clean,
      ...(description ? { description } : {}),
      efforts: DEEPSEEK_ACP_EFFORTS,
      defaultEffort: 'high',
      isDefault: clean === defaultModelId || (!defaultProvider && clean === defaultModel),
      ...extra,
    });
  };

  // 1. Built-in ACP providers first (cleanly grouped)
  const hasAccount = snap?.builtins?.some(b => b.id === 'deepseek-account' && b.ready);
  const accountDesc = hasAccount ? '内置账号' : '内置账号 · 需登录';
  push('deepseek-account/deepseek-flash', 'DeepSeek-V4.1-Flash', accountDesc, {
    providerId: 'deepseek-account',
    providerLabel: 'DeepSeek Account',
    providerKind: 'builtin',
    providerSynced: true,
  });
  push('deepseek-account/deepseek-v4-pro', 'DeepSeek-V4-Pro', accountDesc, {
    providerId: 'deepseek-account',
    providerLabel: 'DeepSeek Account',
    providerKind: 'builtin',
    providerSynced: true,
  });
  push('deepseek-official/deepseek-v4-flash', 'deepseek-v4-flash', '官方 API Key', {
    providerId: 'deepseek-official',
    providerLabel: 'DeepSeek Official',
    providerKind: 'builtin',
    providerSynced: true,
  });

  // 2. Custom llm-pi-ai providers (ACP-synced providers first, then unsynced web providers)
  const sortedProviders = [...(snap?.providers || [])].sort((a, b) => Number(b.inAcp) - Number(a.inAcp));
  for (const prov of sortedProviders) {
    const provLabel = prov.displayName || prov.id;
    for (const m of (prov.models || [])) {
      const fullId = `${prov.id}/${m.id}`;
      const cw = formatContextWindowTag(m.contextWindow || prov.defaultContextWindow);
      const parts = [];
      if (cw) parts.push(cw);
      if (m.name && m.name !== m.id) parts.push(m.id);
      if (!prov.inAcp) parts.push('未同步到 ACP');
      push(fullId, m.name || m.id, parts.join(' · '), {
        providerId: prov.id,
        providerLabel: provLabel,
        providerKind: 'custom',
        providerSynced: Boolean(prov.inAcp),
      });
    }
  }

  // 3. Ensure explicitly configured default route is always present even if omitted from catalog
  if (defaultModelId && !seen.has(defaultModelId)) {
    const provObj = snap?.providers?.find(p => p.id === defaultProvider);
    const modObj = provObj?.models?.find(m => m.id === defaultModel);
    const provLabel = provObj?.displayName || (defaultProvider === 'deepseek-account' ? 'DeepSeek Account' : defaultProvider === 'deepseek-official' ? 'DeepSeek Official' : defaultProvider) || '默认';
    push(defaultModelId, modObj?.name || defaultModel, '当前默认', {
      providerId: defaultProvider || 'default',
      providerLabel: provLabel,
      providerKind: provObj ? 'custom' : 'builtin',
      providerSynced: provObj ? Boolean(provObj.inAcp) : true,
    });
  }

  if (!models.length) {
    for (const id of deepseekSupportedModels) push(id, id, '');
  }
  return { models, defaultModelId, source };
}

export async function windowsCatalog() {
  if (process.platform !== 'win32') return {};
  async function query(script) {
    try {
      const { stdout } = await run(systemTool('WindowsPowerShell/v1.0/powershell.exe'), [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $ProgressPreference = 'SilentlyContinue'; ${script}`,
      ], { timeout: 16000 });
      return JSON.parse(stdout);
    } catch { return {}; }
  }
  const [path, packaged, installed] = await Promise.all([
    query(`@{ paths = @([Environment]::GetEnvironmentVariable('Path', 'User'), [Environment]::GetEnvironmentVariable('Path', 'Machine')) } | ConvertTo-Json -Compress`),
    query(`@{ codex = @(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue |
      Sort-Object Version -Descending | ForEach-Object { Join-Path $_.InstallLocation 'app/resources/codex.exe' }) } | ConvertTo-Json -Compress`),
    query(`$apps = @(Get-StartApps -ErrorAction SilentlyContinue);
      $claude = $apps | Where-Object { $_.AppID -like 'AnthropicPBC.Claude_*!*' } | Select-Object -First 1;
      if (!$claude) { $claude = $apps | Where-Object { $_.Name -in @('Claude','Claude Desktop') } | Select-Object -First 1 }
      @{ claudeDesktopId = $claude.AppID; desktop = @{
        claude = [bool]$claude
        codex = [bool]($apps | Where-Object { $_.AppID -like 'OpenAI.Codex_*!*' })
        antigravity = [bool]($apps | Where-Object { $_.Name -in @('Antigravity','Antigravity IDE') })
        opencode = [bool]($apps | Where-Object { $_.Name -like '*OpenCode*' })
        codebuddy = [bool]($apps | Where-Object { $_.Name -like '*CodeBuddy*' })
      } } | ConvertTo-Json -Depth 4 -Compress`),
  ]);
  return { ...path, ...packaged, ...installed };
}

export async function openClaudeDesktop(appId) {
  if (process.platform !== 'win32' || !appId) throw new Error('找不到 Claude Desktop，请先安装并重新扫描。');
  await run(systemTool('WindowsPowerShell/v1.0/powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $shell = New-Object -ComObject Shell.Application
    $app = $shell.NameSpace('shell:AppsFolder').ParseName($env:TRIODOCK_CLAUDE_DESKTOP_ID)
    if (!$app) { throw 'Claude Desktop is missing from AppsFolder' }
    $app.InvokeVerb('open')
  `], { env: { ...process.env, TRIODOCK_CLAUDE_DESKTOP_ID: appId }, timeout: 7500 }).catch(() => {
    throw new Error('无法打开 Claude Desktop，请在设置中重新扫描。');
  });
}

export async function openClaudeDraft(prompt, conversationId, { open, copy }, platform = process.platform) {
  const url = new URL(conversationId ? `claude://claude.ai/chat/${conversationId}` : 'claude://claude.ai/new');
  if (!conversationId) {
    url.searchParams.set('q', prompt);
    // Electron's external URL limit on Windows applies after encoding the prompt.
    if (platform !== 'win32' || url.href.length <= 2081) {
      await open(url.href);
      return 'prefilled';
    }
    url.searchParams.delete('q');
  }
  copy(prompt);
  await open(url.href);
  return 'copied';
}

async function isFile(path) {
  try { return (await stat(path)).isFile(); } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) return false;
    throw error;
  }
}

export async function findExecutors(overrides, catalog, env = process.env, exists = isFile) {
  const windows = process.platform === 'win32';
  const suffix = windows ? '.exe' : '';
  const envKeys = Object.fromEntries(Object.entries(env).map(([key, value]) => [key.toUpperCase(), value]));
  const folders = [...new Set([envKeys.PATH, ...(catalog.paths || [])].filter(Boolean)
    .flatMap(path => path.split(delimiter)).map(path => path.trim().replace(/^"|"$/g, '')).filter(isAbsolute))];
  const fromPath = name => folders.map(folder => [join(folder, `${name}${suffix}`), 'PATH']);
  const local = envKeys.LOCALAPPDATA;
  const user = envKeys.USERPROFILE;
  const program = envKeys.PROGRAMFILES;
  const bins = {
    claude: [...fromPath('claude'),
      ...(windows && user ? [[join(user, '.local/bin/claude.exe'), '默认安装目录']] : []),
      ...folders.map(folder => [join(folder, 'node_modules/@anthropic-ai/claude-code/bin/claude.exe'), 'npm 安装'])],
    antigravity: [...fromPath('agy'),
      ...(windows && local ? [[join(local, 'agy/bin/agy.exe'), '默认安装目录']] : []),
      ...(windows && program ? [[join(program, 'Google/antigravity-cli/agy.exe'), '默认安装目录']] : [])],
    codex: [...fromPath('codex'), ...(catalog.codex || []).map(path => [path, 'ChatGPT 桌面端附带 CLI'])],
    opencode: [
      ...folders.map(folder => [join(folder, 'node_modules/@opencode/cli/bin/opencode.exe'), 'npm 安装']),
      ...fromPath('opencode'),
      ...(windows && local ? [[join(local, 'opencode/opencode.exe'), '默认安装目录']] : []),
      ...(windows && user ? [[join(user, '.opencode/bin/opencode.exe'), '默认安装目录']] : []),
    ],
    codebuddy: [
      ...folders.map(folder => [join(folder, 'node_modules/@tencent-ai/codebuddy-code/bin/codebuddy'), 'npm 安装']),
      ...fromPath('codebuddy'),
      ...(windows && user ? [[join(user, '.local/bin/codebuddy.exe'), '默认安装目录']] : []),
    ],
    deepseek: [
      ...folders.map(folder => [join(folder, 'node_modules/@deepseek-ai/dsh/lib/bin.js'), 'npm 安装']),
      ...(windows ? [['D:\\npm-global\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js', 'npm 安装']] : []),
    ],
    desktopAutomation: windows ? [...fromPath('agent-desktop'), ...folders.map(folder => [
      join(folder, `node_modules/agent-desktop/bin/agent-desktop-win32-${process.arch}.exe`), 'npm 安装',
    ])] : [],
    git: fromPath('git'), node: fromPath('node'),
  };
  return Object.fromEntries(await Promise.all(Object.entries(bins).map(async ([agent, candidates]) => {
    const explicit = overrides[agent]?.cli;
    const choices = explicit ? [[explicit, '手动选择'], ...candidates] : candidates;
    for (const [cli, source] of choices) {
      if (isAbsolute(cli) && await exists(cli)) return [agent, { cli, source, desktop: catalog.desktop?.[agent] ? desktopLabels[agent] : '' }];
    }
    return [agent, { cli: '', source: '', desktop: catalog.desktop?.[agent] ? desktopLabels[agent] : '' }];
  })));
}

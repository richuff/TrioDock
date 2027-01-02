import { homedir, tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, open, readdir, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises';
import { join, basename, parse, relative, isAbsolute, resolve } from 'node:path';
import { EventEmitter } from 'node:events';
import { z } from 'zod';
import { createIdentity, matchToken, listenBridge } from '../desktop/bridge.mjs';
import { codexEnvironment, codexProfileArgs } from '../desktop/codex-profile.mjs';
import { findExecutors, groupAntigravityModels, normalizeAntigravitySelection, openClaudeDesktop, openClaudeDraft, readClaudeModelInfo, readCodeBuddyModelInfo, readDeepSeekModelInfo, resolveAntigravityModel, windowsCatalog } from '../desktop/discovery.mjs';
import { invalidateDeepSeekWarmPool, resolveSystemNodeExecutable } from '../desktop/adapters/deepseek.mjs';
import {
  buildClaudeProviderEnv,
  deleteClaudeProvider,
  getClaudeProvidersSnapshot,
  resolveActiveClaudeProvider,
  saveClaudeProvider,
  setActiveClaudeProvider,
  testClaudeProviderConnection,
} from '../desktop/claude-providers.mjs';
import {
  deleteCodexProvider,
  getCodexProvidersSnapshot,
  importCodexProvidersFromHome,
  resolveActiveCodexProvider,
  saveCodexProvider,
  setActiveCodexProvider,
  syncCodexRunnerConfig,
  testCodexProviderConnection,
} from '../desktop/codex-providers.mjs';
import {
  deleteDeepSeekProvider,
  fetchDeepSeekProviderModels,
  getDeepSeekProvidersSnapshot,
  resolveDshHome,
  saveDeepSeekProvider,
  setDeepSeekDefaultModel,
  syncDeepSeekProvidersToAcp,
} from '../desktop/deepseek-providers.mjs';
import { agentDesktopClient, submitPrefilledClaudeDraft } from '../desktop/claude-accessibility.mjs';
import { createModelCatalog } from '../desktop/model-catalog.mjs';
import { codexMcpSnippet, opencodeMcpConfig, registerNativeMcp } from '../desktop/native-mcp.mjs';
import { createClaudeTerminal } from '../desktop/claude-terminal.mjs';
import { nativeExecutable, nodeScriptExecutable, run } from '../desktop/process.mjs';
import { listCodexModels, loginCodex } from '../desktop/adapters/codex.mjs';
import { reviewPipeline, listDefinitions, saveDefinition } from '../desktop/orchestration/pipeline.mjs';
import { nativeTranscriptSeed, mergeNativeHistory, readClaudeExport, readNativeCodexChanges, readNativeHistory, scanNativeHistory } from '../desktop/native-history.mjs';
import { Scheduler, taskReview } from '../desktop/scheduler.mjs';
import { Store, activeStates, agents } from '../desktop/store.mjs';
import { PromptQueueManager, buildQueueKey, formatPromptWithAttachments } from '../desktop/prompt-queue.mjs';
import { searchConversations } from '../desktop/search.mjs';
import { detectSelfDelegation } from '../desktop/delegation.mjs';
import { createBalanceService } from '../desktop/usage.mjs';
import { collectContextStatsAsync } from '../desktop/context-stats-async.mjs';
import { createSshBridge } from '../desktop/ssh-bridge.mjs';
import { createExtensionsHub } from '../desktop/extensions-hub.mjs';
import { CUA_ACTIONS, createCuaComputer } from '../desktop/cua.mjs';
import { AGY_BROWSER_ACTIONS, callAgyBrowser, findExternalBrowsers, launchExternalBrowser, probeAgyBrowserStatus } from '../desktop/browser-bridge.mjs';
import { readGitWorkspaceDiff, readGitWorkspaceStatus } from '../desktop/git-status.mjs';
import { generateConversationTitle } from '../desktop/title-generator.mjs';
import { generateNextPromptPrediction } from '../desktop/prompt-predictor.mjs';
import { normalizeAllowedHosts, probeTailscale } from '../desktop/remote-access.mjs';
import { HUB_ACTIONS, ProgressHub, extractPromptTaskTitle, isMeaninglessTaskText } from './hub.mjs';

const agentId = z.enum(agents);
const id = z.string().uuid();
const defaults = { theme: 'system', colorTheme: 'auto', wallpaperStyle: 'soft', motion: true, linkOpenMode: 'sidebar', externalBrowser: 'chrome', autoTitle: true, autoPredictPrompt: true };

export function createTrioDockService({
  dataDir,
  tempDir = tmpdir(),
  mode = 'server',
  nodeExecutable,
  packagedRuntime = false,
  autoDiscover = true,
  mcpScriptPath = join(import.meta.dirname, '../desktop/mcp.mjs'),
  platform = {},
  preview,
  getServerInfo = () => ({ mode, httpEnabled: false, httpUrl: null, port: null }),
  onRemoteConfigure = null,
  onWebTokenReset = null,
  nativeHistoryHome = process.env.TRIODOCK_NATIVE_HISTORY_HOME || homedir(),
  env = process.env,
} = {}) {
  if (!dataDir) throw new Error('TrioDockService 需要提供 dataDir');

  const events = new EventEmitter();
  const sshBridge = createSshBridge();
  const extensionsHub = createExtensionsHub({ homeDir: nativeHistoryHome, dataDir, env });
  const cuaComputer = platform.computerUse || createCuaComputer({ dataDir, env });
  const connections = {};
  const taskTokens = new Map();
  const taskTokenIndex = new Map();
  const predictionCache = new Map();
  const MAX_PREDICTION_CACHE = 40;
  let commands = {};
  let discovered = {};
  let executiveCatalog = {};
  let store;
  let hub;
  let modelCatalog;
  let scheduler;
  let claudeTerminal;
  let changeTimer;
  let stopBridge;
  let socketPath;
  let tokens;
  let nodePath = nodeExecutable || '';
  let codexProfile;
  let codexReady = false;
  let signIn;
  let loginStatus = null;
  let discoveryRequest;
  let initialDiscoverySettled = false;
  let mcpRegistration = {};
  let mcpRegistrationRequest;
  let openingClaudeDraft = false;
  let nativeImport;
  const continuingImports = new Set();
  let nativeImportStatus = { running: false, errors: {} };
  let closed = false;

  const changed = () => {
    if (changeTimer || closed) return;
    changeTimer = setTimeout(() => {
      changeTimer = null;
      if (!closed) events.emit('changed');
    }, 200);
  };
  const balanceService = createBalanceService({
    home: nativeHistoryHome,
    env,
    getCommands: () => commands,
    getCodexProfile: () => codexProfile,
    getCodexProvider: () => (commands.codex ? resolveActiveCodexProvider(store, platform.secretBox) : null),
    browserFetch: platform.browserFetch,
    skipCli: Boolean(env.TRIODOCK_NATIVE_HISTORY_HOME),
  });
  const workspaceFileCache = new Map();
  const nativeSearchCache = new Map();
  const drainingQueues = new Set();
  let promptQueue;
  const BUSY_STATES = new Set([...activeStates, 'approval', 'permission', 'gate', 'blocked', 'manual']);
  const findActiveConversationJob = (agent, sessionKey) => {
    return store.jobs().find(item => (
      !item.sideQuestion
      && item.agent === agent
      && (item.conversationId || item.id) === sessionKey
      && BUSY_STATES.has(item.state)
    )) || null;
  };
  const dispatchQueueItem = async (item, { anchorJobId } = {}) => {
    if (!item || !promptQueue) return { ok: false, error: '待发送队列不可用' };
    const fullPrompt = formatPromptWithAttachments(item.prompt, item.attachments);
    if (!fullPrompt) {
      promptQueue.pause(item.id, '排队消息为空，已暂停');
      changed();
      return { ok: false, error: '排队消息为空，已暂停' };
    }
    if (fullPrompt.length > 12000) {
      const error = '消息和附件合计超过 12,000 字符，请编辑缩短后再重试';
      promptQueue.pause(item.id, error);
      changed();
      return { ok: false, error };
    }
    if (detectSelfDelegation(fullPrompt, item.agent)) {
      const error = '待发送内容包含指派给自身的指令，已暂停，请编辑后再重试';
      promptQueue.pause(item.id, error);
      changed();
      return { ok: false, error };
    }
    const conversationJobs = store.jobs()
      .filter(entry => !entry.sideQuestion && entry.agent === item.agent && (entry.conversationId || entry.id) === item.sessionKey)
      .sort((a, b) => String(b.updated || b.created || '').localeCompare(String(a.updated || a.created || '')));
    const busy = conversationJobs.find(entry => BUSY_STATES.has(entry.state));
    if (busy) return { ok: false, busy: true };
    const anchor = conversationJobs[0]
      || (anchorJobId ? store.job(anchorJobId) : null)
      || (item.jobId ? store.job(item.jobId) : null);
    try {
      let submitted;
      if (anchor) {
        submitted = handlers.continueAgent(anchor.id, fullPrompt, item.settings);
      } else if (item.nativeId) {
        submitted = await handlers.continueImported(item.nativeId, {
          workspaceId: item.workspaceId || undefined,
          prompt: fullPrompt,
          ...(item.settings || {}),
        });
      } else if (item.workspaceId) {
        const title = (item.prompt.split(/\r?\n/)[0] || item.attachments?.[0]?.name || '新对话').slice(0, 100);
        submitted = handlers.submit({
          agent: item.agent,
          workspaceId: item.workspaceId,
          title,
          prompt: fullPrompt,
          ...(item.settings || {}),
        });
      } else {
        throw new Error('缺少目标会话或工作区信息，请编辑后重新发送');
      }
      promptQueue.remove(item.id);
      changed();
      return { ok: true, job: submitted };
    } catch (err) {
      const message = String(err?.message || '发送失败，请重试或编辑后发送');
      promptQueue.pause(item.id, message);
      changed();
      return { ok: false, error: message };
    }
  };

  const prefs = () => ({ ...defaults, ...store.get('preferences', {}) });
  const agyCatalogGrouped = () => {
    const raw = modelCatalog.snapshot('antigravity', commands.antigravity);
    return raw ? { ...raw, models: groupAntigravityModels(raw.models) } : null;
  };
  const resolveModelForAgent = (agent, modelId, effort) => {
    if (agent !== 'antigravity') return { modelId, effort };
    const grouped = agyCatalogGrouped()?.models;
    return resolveAntigravityModel(grouped, modelId, effort);
  };
  const workspaces = () => store.get('workspaces', []);
  let nativeChatsCache = null;
  let nativeChatsSummaryCache = null;
  const imported = () => {
    if (nativeChatsCache === null) nativeChatsCache = store.get('nativeChats', []);
    return nativeChatsCache;
  };
  const setNativeChats = chats => {
    store.set('nativeChats', chats);
    nativeChatsCache = null;
    nativeChatsSummaryCache = null;
  };
  const importedSummary = () => {
    if (nativeChatsSummaryCache === null) {
      nativeChatsSummaryCache = imported().map(({ id: chatId, agent, source, title, workspaceId, workspaceName, updated, created, preview: text, archived }) => ({
        id: chatId, agent, source, title, workspaceId, workspaceName, updated, created, archived, preview: text?.slice(0, 180),
      }));
    }
    return nativeChatsSummaryCache;
  };
  const chosen = () => store.get('executables', {});

  const claudeKey = () => {
    const encrypted = store.get('claudeKey', null);
    if (encrypted && platform.secretBox?.isAvailable?.()) {
      try {
        const decrypted = platform.secretBox.decrypt(encrypted);
        if (decrypted) return decrypted;
      } catch {
        // Fall through to env fallback
      }
    }
    return env.ANTHROPIC_API_KEY || '';
  };

  const jobById = value => {
    const job = store.job(id.parse(value));
    if (!job) throw new Error('任务不存在');
    return job;
  };

  function getOrCreateWebToken() {
    let token = store.get('webToken', null);
    if (!token || typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) {
      token = createIdentity();
      store.set('webToken', token);
    }
    return token;
  }

  function resetWebToken() {
    const token = createIdentity();
    store.set('webToken', token);
    onWebTokenReset?.(token);
    return token;
  }

  function getRemoteConfig() {
    const raw = prefs().remoteAccess;
    const bindMode = raw?.bindMode === 'tailscale' || raw?.bindMode === 'all' ? raw.bindMode : 'loopback';
    const allowedHosts = typeof raw?.allowedHosts === 'string' ? raw.allowedHosts : '';
    return { bindMode, allowedHosts };
  }

  async function buildRemoteStatus() {
    const serverInfo = getServerInfo();
    const config = getRemoteConfig();
    const tailscale = await probeTailscale({ env });
    const port = serverInfo.port || Number(env.TRIODOCK_PORT || 3777);
    const token = mode === 'desktop' ? getOrCreateWebToken() : null;
    const pairingUrls = [];
    if (token) {
      if (tailscale.dnsName) {
        pairingUrls.push({
          id: 'tailscale-https',
          label: 'Tailscale HTTPS（推荐）',
          baseUrl: `https://${tailscale.dnsName}`,
          url: `https://${tailscale.dnsName}/?token=${token}`,
          recommended: true,
        });
      }
      if (tailscale.ipv4) {
        pairingUrls.push({
          id: 'tailscale-ip',
          label: 'Tailscale IP 直连',
          baseUrl: `http://${tailscale.ipv4}:${port}`,
          url: `http://${tailscale.ipv4}:${port}/?token=${token}`,
          recommended: !tailscale.dnsName,
        });
      }
      pairingUrls.push({
        id: 'local',
        label: '本机回环',
        baseUrl: `http://127.0.0.1:${port}`,
        url: `http://127.0.0.1:${port}/?token=${token}`,
        recommended: false,
      });
    }
    return {
      mode,
      config,
      server: {
        httpEnabled: Boolean(serverInfo.httpEnabled),
        host: serverInfo.host || null,
        port: serverInfo.port || null,
        httpUrl: serverInfo.httpUrl || null,
        allowedHosts: Array.isArray(serverInfo.allowedHosts) ? serverInfo.allowedHosts : normalizeAllowedHosts(config.allowedHosts),
        warning: serverInfo.warning || null,
      },
      tailscale,
      token: mode === 'desktop' ? token : null,
      pairingUrls,
    };
  }

  function refreshNativeHistory() {
    if (nativeImport) return nativeImport;
    nativeImportStatus = { ...nativeImportStatus, running: true };
    changed();
    const override = env.TRIODOCK_NATIVE_HISTORY_HOME;
    const previous = imported();
    const initial = workspaces();
    const exportFolder = store.get('claudeExportFolder', '');
    nativeImport = (async () => {
      const result = await scanNativeHistory({
        home: nativeHistoryHome,
        codexRoot: (!override && env.CODEX_HOME) || join(nativeHistoryHome, '.codex'),
        claudeRoot: !override && env.CLAUDE_CONFIG_DIR,
        opencodeRoot: (!override && env.XDG_DATA_HOME && join(env.XDG_DATA_HOME, 'opencode')) || join(nativeHistoryHome, '.local', 'share', 'opencode'),
        codebuddyRoot: join(nativeHistoryHome, '.codebuddy'),
        deepseekRoot: override ? join(nativeHistoryHome, '.dsh') : resolveDshHome({ env, home: nativeHistoryHome }),
        exportFolder,
        previous,
      });
      const data = await mergeNativeHistory(result, { home: nativeHistoryHome, workspaces: initial, previous, uuid: randomUUID });
      if (closed) return;
      store.transaction(() => {
        const list = workspaces();
        const paths = new Map(list.map(workspace => [workspace.path.toLowerCase(), workspace]));
        const ignored = new Set(store.get('dismissedNativeWorkspaces', []));
        const ids = new Map();
        for (const workspace of data.workspaces) {
          const key = workspace.path.toLowerCase();
          const current = paths.get(key);
          if (current) paths.set(key, { ...current, nativeAgents: workspace.nativeAgents });
          else if (!ignored.has(key) && workspace.nativeAgents?.length) paths.set(key, workspace);
          ids.set(workspace.id, paths.get(key)?.id || null);
        }
        const previousChats = store.get('nativeChats', []);
        const errorSources = new Set(Object.keys(data.errors || {}).filter(k => data.errors[k]));
        const errorMap = { claude: new Set(['claude-code', 'claude-desktop']), codex: new Set(['codex']), antigravity: new Set(['agy-ide', 'agy-cli']), opencode: new Set(['opencode']), codebuddy: new Set(['codebuddy']), deepseek: new Set(['deepseek']) };
        const failedSources = new Set();
        for (const key of errorSources) for (const src of errorMap[key] || []) failedSources.add(src);
        const keptChats = failedSources.size ? previousChats.filter(c => failedSources.has(c.source)) : [];
        const chats = [...keptChats, ...data.chats.filter(c => !failedSources.has(c.source)).map(chat => ({ ...chat, workspaceId: ids.get(chat.workspaceId) || null }))];
        store.set('workspaces', [...paths.values()]);
        setNativeChats(chats);
        if (!data.errors.claude) store.set('claudeImportedProjects', data.collections);
      });
      nativeImportStatus = { running: false, errors: data.errors };
    })().catch(error => {
      console.warn('Native history import:', error.code || error.name);
      nativeImportStatus = { running: false, errors: { import: true } };
    }).finally(() => { nativeImport = null; changed(); });
    return nativeImport;
  }

  function discover() {
    return discoveryRequest ??= scanExecutors().finally(() => {
      discoveryRequest = null;
      initialDiscoverySettled = true;
    });
  }

  async function scanExecutors() {
    const catalog = windowsCatalog();
    const firstScan = !Object.keys(discovered).length;
    if (firstScan) publishDiscovery(await findExecutors(chosen(), {}));
    if (closed) return;
    const earlyCommand = firstScan && !signIn ? commands.codex : '';
    const earlyLogin = earlyCommand ? verifyCodexLogin(earlyCommand) : null;
    executiveCatalog = await catalog;
    if (closed) return;
    publishDiscovery(await findExecutors(chosen(), executiveCatalog));
    if (closed) return;
    if (!signIn) await (earlyLogin && earlyCommand === commands.codex ? earlyLogin : verifyCodexLogin());
    changed();
  }

  function publishDiscovery(next) {
    if (next.codex.cli !== commands.codex) codexReady = false;
    for (const agent of agents) {
      if (commands[agent] && next[agent].cli !== commands[agent]) modelCatalog.invalidate(agent);
    }
    for (const agent of agents) if (next[agent].cli !== commands[agent]) delete connections[agent];
    discovered = next;
    commands = Object.fromEntries(Object.entries(next).map(([name, entry]) => [name, entry.cli]));
    nodePath = packagedRuntime ? (nodeExecutable || process.execPath) : (commands.node || nodeExecutable || process.execPath);
    changed();
  }

  async function verifyCodexLogin(command = commands.codex) {
    let ready = false;
    try {
      if (!command) return false;
      if (!(await stat(join(codexProfile, 'auth.json'))).isFile()) return false;
      await run(command, [...codexProfileArgs, 'login', 'status'], { cwd: codexProfile, env: codexEnvironment(codexProfile), timeout: 6000 });
      ready = true;
      return true;
    } catch {
      return false;
    } finally {
      if (command === commands.codex && codexReady !== ready) {
        if (codexReady && !ready) modelCatalog.invalidate('codex');
        codexReady = ready;
        changed();
      }
    }
  }

  function mcpConfigFor(token, agent) {
    if (!nodePath) throw new Error('找不到 Node.js，请安装 Node.js 24 或使用 Windows 安装版');
    return {
      command: nodePath,
      args: [mcpScriptPath],
      env: {
        TRIODOCK_PIPE: socketPath,
        TRIODOCK_MCP_TOKEN: token,
        TRIODOCK_MCP_AGENT: agent,
        ...(packagedRuntime ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      },
    };
  }

  function configureNativeMcp() {
    if (closed) return Promise.resolve(mcpRegistration);
    const fixture = env.TRIODOCK_NATIVE_HISTORY_HOME;
    return mcpRegistrationRequest ??= registerNativeMcp({
      home: nativeHistoryHome,
      appData: fixture ? join(fixture, 'AppData', 'Roaming') : env.APPDATA,
      localAppData: fixture ? join(fixture, 'AppData', 'Local') : env.LOCALAPPDATA,
      codexHome: fixture ? undefined : env.CODEX_HOME,
      geminiHome: fixture ? undefined : env.GEMINI_HOME,
      xdgConfigHome: fixture ? undefined : env.XDG_CONFIG_HOME,
      installed: {
        claude: executiveCatalog.desktop?.claude,
        claudeCode: Boolean(commands.claude),
        codex: executiveCatalog.desktop?.codex || commands.codex,
        antigravity: executiveCatalog.desktop?.antigravity || commands.antigravity,
        opencode: Boolean(executiveCatalog.desktop?.opencode || commands.opencode),
        codebuddy: Boolean(executiveCatalog.desktop?.codebuddy || commands.codebuddy),
        deepseek: Boolean(commands.deepseek),
      },
      appId: executiveCatalog.claudeDesktopId,
      config: agent => mcpConfigFor(tokens[agent], agent),
    }).then(result => { mcpRegistration = result; changed(); return result; })
      .finally(() => { mcpRegistrationRequest = null; });
  }

  function taskMcp(job) {
    const workspace = scheduler.workspace(job.workspaceId);
    if (!nodePath || !workspace.shared.includes(job.agent)) return null;
    const token = createIdentity();
    const existingPrincipal = taskTokens.get(job.id);
    if (existingPrincipal) taskTokenIndex.delete(existingPrincipal.token);
    const principal = {
      token,
      jobId: job.id,
      agent: job.agent,
      workspaceId: job.workspaceId,
      cwd: job.cwd,
      depth: job.depth,
      isolated: job.isolated,
      baseCommit: job.baseCommit,
    };
    taskTokens.set(job.id, principal);
    taskTokenIndex.set(token, principal);
    return mcpConfigFor(token, job.agent);
  }

  function authorize(token) {
    if (typeof token === 'string' && token) {
      const hit = taskTokenIndex.get(token);
      if (hit && matchToken(hit.token, token)) return hit;
    }
    for (const agent of agents) if (matchToken(tokens[agent], token)) return { agent };
    return null;
  }

  function snapshot() {
    const serverInfo = getServerInfo();
    const agyCatalog = agyCatalogGrouped();
    const rawPrefs = prefs();
    const normalizedPrefs = rawPrefs.composerModels?.antigravity && agyCatalog?.models
      ? {
          ...rawPrefs,
          composerModels: {
            ...rawPrefs.composerModels,
            antigravity: normalizeAntigravitySelection(
              agyCatalog.models,
              rawPrefs.composerModels.antigravity.modelId,
              rawPrefs.composerModels.antigravity.effort,
            ),
          },
        }
      : rawPrefs;
    const activeCodexProvider = commands.codex ? resolveActiveCodexProvider(store, platform.secretBox) : null;
    const codexEffectiveReady = Boolean(commands.codex && (codexReady || activeCodexProvider));
    return {
      mode,
      serverInfo: {
        mode: serverInfo.mode || mode,
        httpEnabled: Boolean(serverInfo.httpEnabled),
        httpUrl: serverInfo.httpUrl || null,
        host: serverInfo.host || null,
        port: serverInfo.port || null,
        warning: serverInfo.warning || null,
      },
      preferences: normalizedPrefs,
      promptQueues: promptQueue ? promptQueue.list() : [],
      mcpRegistration,
      workspaces: workspaces().map(item => ({
        ...item,
        missing: item.path ? !existsSync(item.path) : true,
      })),
      jobs: store.jobs().map(({ importedSeed: _seed, ...rest }) => rest),
      hub: hub.snapshot(),
      conversationArchives: store.get('conversationArchives', {}),
      nativeChats: importedSummary(),
      nativeImport: nativeImportStatus,
      claudeImportedProjects: store.get('claudeImportedProjects', []),
      modelCatalogs: {
        claude: modelCatalog.snapshot('claude', commands.claude),
        codex: modelCatalog.snapshot('codex', codexEffectiveReady && !signIn && commands.codex),
        antigravity: agyCatalog,
        opencode: modelCatalog.snapshot('opencode', commands.opencode),
        codebuddy: modelCatalog.snapshot('codebuddy', commands.codebuddy),
        deepseek: modelCatalog.snapshot('deepseek', commands.deepseek),
      },
      connections: Object.fromEntries(agents.map(agent => [agent, {
        cli: commands[agent] || '',
        source: discovered[agent]?.source || '',
        desktop: discovered[agent]?.desktop || '',
        check: connections[agent] || null,
        login: agent === 'codex' ? loginStatus : null,
        ...(agent === 'claude' ? (() => {
          const activeCp = resolveActiveClaudeProvider(store, platform.secretBox);
          return {
            desktopAutomation: Boolean(commands.desktopAutomation),
            hasClaudeKey: Boolean(claudeKey()),
            activeProviderId: activeCp?.id || '',
            activeProviderName: activeCp?.displayName || '',
          };
        })() : {}),
        ...(agent === 'codex' ? {
          oauthReady: codexReady,
          activeProviderId: activeCodexProvider?.id || '',
          activeProviderName: activeCodexProvider?.displayName || '',
        } : {}),
        automatic: agent === 'codex' ? codexEffectiveReady : agent === 'claude' ? Boolean(commands.claude) : Boolean(commands[agent]),
      }])),
    };
  }

  function normalizeTargetPath(rawValue, workspaceId) {
    const raw = z.string().min(1).max(2000).parse(rawValue).trim();
    const isFileUri = /^file:\/\//i.test(raw);
    let cleanPath = raw;
    if (isFileUri) {
      cleanPath = cleanPath.replace(/^file:\/\/(?:localhost)?/i, '');
      if (/^\/+[a-zA-Z]:[\\/]/.test(cleanPath)) cleanPath = cleanPath.replace(/^\/+/, '');
      try { cleanPath = decodeURIComponent(cleanPath); } catch { /* leave as-is */ }
    }
    const hashIdx = cleanPath.indexOf('#');
    if (hashIdx >= 0) cleanPath = cleanPath.slice(0, hashIdx);
    const lineColMatch = /^(\/?[a-zA-Z]:[\\/].*?|[^:]+):(\d+)(?::\d+)?$/.exec(cleanPath);
    if (lineColMatch && !/^\/?[a-zA-Z]$/.test(lineColMatch[1])) cleanPath = lineColMatch[1];
    if (process.platform === 'win32') {
      cleanPath = cleanPath.replace(/^\/([a-zA-Z]:[\\/])/, '$1').replaceAll('/', '\\');
    } else if (!cleanPath.startsWith('/') && isFileUri) {
      cleanPath = '/' + cleanPath;
    }
    if (isAbsolute(cleanPath)) return cleanPath;
    const ws = workspaceId ? workspaces().find(w => w.id === workspaceId) : null;
    return ws?.path ? join(ws.path, cleanPath) : cleanPath;
  }

  async function isPathWithinAuthorizedWorkspaces(resolvedPath, workspaceId) {
    const realTarget = await realpath(resolvedPath).catch(() => null);
    if (!realTarget) return null;
    const allWs = workspaces();
    const preferred = workspaceId ? allWs.filter(w => w.id === workspaceId) : [];
    const listToCheck = [...preferred, ...allWs.filter(w => !workspaceId || w.id !== workspaceId)];
    for (const ws of listToCheck) {
      if (!ws?.path) continue;
      const realRoot = await realpath(ws.path).catch(() => null);
      if (!realRoot) continue;
      const rel = relative(realRoot, realTarget);
      if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
        return realTarget;
      }
    }
    return null;
  }

  async function findFileInWorkspace(workspaceId, targetPath) {
    const ws = workspaceId ? workspaces().find(w => w.id === workspaceId) : null;
    if (!ws?.path) return null;
    let suffix = String(targetPath || '').trim();
    if (/^file:\/\//i.test(suffix)) suffix = suffix.replace(/^file:\/\/(?:localhost)?/i, '');
    const hashIdx = suffix.indexOf('#');
    if (hashIdx >= 0) suffix = suffix.slice(0, hashIdx);
    const lineColMatch = /^(\/?[a-zA-Z]:[\\/].*?|[^:]+):(\d+)(?::\d+)?$/.exec(suffix);
    if (lineColMatch && !/^\/?[a-zA-Z]$/.test(lineColMatch[1])) suffix = lineColMatch[1];
    if (isAbsolute(suffix)) return null;
    const norm = s => s.replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+/, '');
    const needleRaw = norm(suffix);
    if (!needleRaw) return null;
    const needle = process.platform === 'win32' ? needleRaw.toLowerCase() : needleRaw;
    const skipDirs = new Set(['.git', 'node_modules', 'dist', 'build', 'bin', 'obj', '.vs', '.next', 'target', '__pycache__']);
    const queue = [{ dir: ws.path, rel: '' }];
    let head = 0;
    let visited = 0;
    while (head < queue.length && visited < 3500) {
      const current = queue[head++];
      const entries = await readdir(current.dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (visited++ >= 3500) break;
        if (entry.isDirectory()) {
          if (!skipDirs.has(entry.name)) {
            queue.push({ dir: join(current.dir, entry.name), rel: current.rel ? `${current.rel}/${entry.name}` : entry.name });
          }
          continue;
        }
        if (!entry.isFile()) continue;
        const relPath = current.rel ? `${current.rel}/${entry.name}` : entry.name;
        const cmp = process.platform === 'win32' ? relPath.toLowerCase() : relPath;
        if (cmp === needle || cmp.endsWith('/' + needle)) {
          return join(current.dir, entry.name);
        }
      }
    }
    return null;
  }

  async function pickWorkspaceDir(value, explicitPath) {
    const requestedAgents = value === undefined ? agents : [agentId.parse(value)];
    let selectedPath = explicitPath ? z.string().trim().min(1).max(1000).parse(explicitPath) : null;
    if (!selectedPath) {
      if (!platform.pickDirectory) throw new Error('网页端请填写本地项目目录路径');
      selectedPath = await platform.pickDirectory({ title: '选择一个项目目录' });
      if (!selectedPath) return null;
    }
    const path = await realpath(selectedPath);
    if (path === parse(path).root) throw new Error('请选择项目子目录');
    const list = workspaces();
    const existing = list.find(item => item.path.toLowerCase() === path.toLowerCase());
    const workspace = existing
      ? { ...existing, manualAgents: [...new Set([...(existing.manualAgents || []), ...requestedAgents])] }
      : { id: randomUUID(), name: basename(path), path, shared: [...agents], manualAgents: requestedAgents };
    store.transaction(() => {
      store.set('dismissedNativeWorkspaces', store.get('dismissedNativeWorkspaces', []).filter(entry => entry !== path.toLowerCase()));
      store.set('workspaces', existing ? list.map(item => item.id === workspace.id ? workspace : item) : [...list, workspace]);
    });
    changed();
    return workspace;
  }

  const handlers = {
    claudeTerminal: action => claudeTerminal.handle(action),
    openClaudeDesktop: () => openClaudeDesktop(executiveCatalog.claudeDesktopId),
    prefillClaudeDesktop: async (value, chatId, automatic) => {
      const prompt = z.string().trim().min(1).max(12000).parse(value);
      if (!executiveCatalog.claudeDesktopId) throw new Error('找不到 Claude Desktop，请先在设置中重新扫描。');
      const recordId = z.string().max(170).optional().parse(chatId);
      const autoSend = z.boolean().optional().parse(automatic);
      const chat = recordId && imported().find(item => item.id === recordId && item.source === 'claude-desktop');
      const nativeId = chat && id.safeParse(chat.nativeId).success ? chat.nativeId : undefined;
      if (openingClaudeDraft) throw new Error('Claude Desktop 正在处理上一条草稿');
      openingClaudeDraft = true;
      try {
        const opened = await openClaudeDraft(prompt, nativeId, {
          open: async url => {
            if (!platform.openExternal) throw new Error('当前运行模式无法直接唤起 Claude Desktop，请复制草稿后粘贴。');
            await platform.openExternal(url);
          },
          copy: async text => {
            if (platform.clipboardWrite) await platform.clipboardWrite(text);
          },
        });
        if (opened !== 'prefilled' || !autoSend || recordId || !commands.desktopAutomation) return opened;
        const automation = agentDesktopClient(commands.desktopAutomation, join(dataDir, 'claude-automation'));
        return await submitPrefilledClaudeDraft(automation, prompt);
      } finally {
        openingClaudeDraft = false;
      }
    },
    preview: (kind, value) => {
      if (!preview) throw new Error('预览服务未初始化');
      return preview.build(kind, value);
    },
    releasePreview: url => preview?.release(url),
    snapshot,
    serverInfo: () => getServerInfo(),
    remoteStatus: () => buildRemoteStatus(),
    remoteConfigure: async input => {
      if (mode !== 'desktop' || !onRemoteConfigure) {
        throw new Error('仅桌面端支持在线修改远程访问绑定配置');
      }
      const parsed = z.object({
        bindMode: z.enum(['loopback', 'tailscale', 'all']).optional(),
        allowedHosts: z.string().max(1000).optional(),
      }).parse(input || {});
      const prev = getRemoteConfig();
      const next = {
        bindMode: parsed.bindMode ?? prev.bindMode,
        allowedHosts: parsed.allowedHosts !== undefined ? normalizeAllowedHosts(parsed.allowedHosts).join(', ') : prev.allowedHosts,
      };
      store.set('preferences', { ...prefs(), remoteAccess: next });
      const tailscale = await probeTailscale({ env });
      await onRemoteConfigure(next, tailscale);
      changed();
      return buildRemoteStatus();
    },
    remoteResetToken: async () => {
      if (mode !== 'desktop') throw new Error('仅桌面端支持重置访问令牌');
      resetWebToken();
      changed();
      return buildRemoteStatus();
    },
    discover: async () => {
      for (const a of agents) delete connections[a];
      await discover();
      if (!closed && commands.claude) void handlers.claudeModels(true).catch(() => {});
      if (!closed && commands.codex) void handlers.codexModels(true).catch(() => {});
      if (!closed && commands.codebuddy) void handlers.codebuddyModels(true).catch(() => {});
      if (!closed && commands.deepseek) void handlers.deepseekModels(true).catch(() => {});
      void configureNativeMcp().catch(err => console.warn('MCP registration:', err.message));
      void refreshNativeHistory();
      return snapshot().connections;
    },
    configureNativeMcp: async () => { await discover(); return configureNativeMcp(); },
    refreshNativeHistory,
    setConversationArchive: (value, archived) => {
      const key = z.string().max(170).parse(value);
      const status = z.boolean().parse(archived);
      const jobs = store.jobs().filter(item => (item.conversationId || item.id) === key);
      const native = imported().some(item => item.id === key);
      if (!jobs.length && !native) throw new Error('找不到对话');
      if (status && jobs.some(item => [...activeStates, 'blocked', 'gate', 'permission', 'manual'].includes(item.state))) {
        throw new Error('请先完成或停止当前对话中的任务');
      }
      store.set('conversationArchives', { ...store.get('conversationArchives', {}), [key]: status });
      changed();
    },
    readNativeCodexChanges: value => {
      const chat = imported().find(item => item.id === z.string().max(170).parse(value));
      if (!chat) throw new Error('找不到历史对话');
      return readNativeCodexChanges(chat);
    },
    readNativeHistory: (chatId, before) => {
      const key = z.string().max(170).parse(chatId);
      const chat = imported().find(item => item.id === key);
      if (!chat) throw new Error('找不到该导入会话');
      return readNativeHistory(chat, z.number().int().positive().nullish().parse(before), {
        agy: env.TRIODOCK_NATIVE_HISTORY_HOME ? null : commands.antigravity,
        home: nativeHistoryHome,
      });
    },
    pickClaudeExport: async explicitFolder => {
      let folder = explicitFolder ? z.string().trim().min(1).max(1000).parse(explicitFolder) : null;
      if (!folder) {
        if (!platform.pickDirectory) throw new Error('网页端请填写 Claude 数据导出目录路径');
        folder = await platform.pickDirectory({ title: '选择已解压的 Claude 数据导出目录' });
        if (!folder) return false;
      }
      await readClaudeExport(folder);
      if (nativeImport) await nativeImport;
      store.set('claudeExportFolder', folder);
      await refreshNativeHistory();
      if (nativeImportStatus.errors.claude) throw new Error('Claude 数据导出无法读取');
      return true;
    },
    events: value => store.events(id.parse(value)),
    connect: async value => {
      const agent = agentId.parse(value);
      if (!commands[agent]) publishDiscovery(await findExecutors(chosen(), executiveCatalog));
      const command = commands[agent];
      if (!command) {
        connections[agent] = { ok: false, text: '找不到执行程序，请重新扫描或手动选择' };
      } else {
        try {
          const useNode = (agent === 'codebuddy' || agent === 'deepseek') && nodeScriptExecutable(command);
          let launchFile = useNode ? nodePath : command;
          const launchArgs = useNode ? [command, '--version'] : ['--version'];
          let launchEnv;
          if (agent === 'deepseek' && useNode) {
            launchFile = resolveSystemNodeExecutable({ env, preferred: commands.node || '', packagedRuntime });
            launchEnv = { ...env };
            delete launchEnv.ELECTRON_RUN_AS_NODE;
          } else if (useNode && packagedRuntime) {
            launchEnv = { ...env, ELECTRON_RUN_AS_NODE: '1' };
          }
          const { stdout, stderr } = await run(launchFile, launchArgs, {
            timeout: 7500,
            ...(agent === 'codex' ? { cwd: codexProfile, env: codexEnvironment(codexProfile) } : {}),
            ...(launchEnv ? { env: launchEnv } : {}),
          });
          if (agent === 'codex' && !signIn) await verifyCodexLogin(command);
          const version = (stdout || stderr).trim().split(/\r?\n/)[0].slice(0, 140);
          let detail = '已启动 CLI，首次运行时会验证登录。';
          if (agent === 'claude') {
            const activeCp = resolveActiveClaudeProvider(store, platform.secretBox);
            detail = activeCp
              ? `已就绪（当前供应商：${activeCp.displayName}）。`
              : (claudeKey() ? '已配置 Console API Key。' : '已就绪（使用本机 Claude Code 配置）。');
          }
          if (agent === 'opencode') detail = '已就绪（使用本机 OpenCode 配置）。';
          if (agent === 'codebuddy') detail = '已就绪（使用本机 CodeBuddy 配置）。';
          if (agent === 'deepseek') {
            const pSnap = await getDeepSeekProvidersSnapshot({ env, home: nativeHistoryHome }).catch(() => null);
            const acpCount = pSnap ? pSnap.providers.filter(p => p.inAcp).length : 0;
            const unsynced = pSnap?.unsyncedWebProviders?.length || 0;
            const defTxt = pSnap?.defaultModel?.provider && pSnap?.defaultModel?.model
              ? `，默认 ${pSnap.defaultModel.provider}/${pSnap.defaultModel.model}`
              : '';
            detail = `已就绪（ACP 自定义供应商 ${acpCount} 个${unsynced ? `，另有 ${unsynced} 个 Web 供应商待同步` : ''}${defTxt}）。`;
          }
          if (agent === 'codex') {
            const activeCodex = resolveActiveCodexProvider(store, platform.secretBox);
            detail = activeCodex
              ? `已就绪（当前供应商：${activeCodex.displayName}）。`
              : (codexReady ? 'TrioDock 独立 CLI 已登录。' : '检测到 CLI，请先登录或切换供应商。');
          }
          connections[agent] = { ok: true, text: `${version} ${detail}` };
          void refreshNativeHistory();
        } catch (error) {
          connections[agent] = { ok: false, text: error.killed ? '执行器测试超时，请重试。' : (error.stderr?.trim() || error.message).slice(0, 500) };
        }
      }
      changed();
      return connections[agent];
    },
    pickWorkspace: (value, explicitPath) => pickWorkspaceDir(value, explicitPath),
    knowledge: async (workspaceId, remove, explicitFiles) => {
      const workspace = scheduler.workspace(id.parse(workspaceId));
      let files = workspace.knowledge || [];
      if (typeof remove === 'string') {
        files = files.filter(file => file !== remove);
      } else {
        let picked = Array.isArray(explicitFiles) ? explicitFiles : null;
        if (!picked) {
          if (!platform.pickFiles) throw new Error('网页端请传入工程内的相对文件路径');
          picked = await platform.pickFiles({ defaultPath: workspace.path, multi: true, title: '添加项目参考文件' });
          if (!picked) return files;
        }
        for (const file of picked) {
          const target = isAbsolute(file) ? file : join(workspace.path, file);
          const rel = relative(workspace.path, await realpath(target));
          if (isAbsolute(rel) || rel === '..' || rel.startsWith('..\\') || rel.startsWith('../')) {
            throw new Error('请选择当前工程中的文件');
          }
          files = [...new Set([...files, rel])];
        }
      }
      store.set('workspaces', workspaces().map(w => w.id === workspace.id ? { ...w, knowledge: files } : w));
      changed();
      return files;
    },
    gitState: async (workspaceId, jobId) => {
      const workspace = scheduler.workspace(id.parse(workspaceId));
      const job = jobId ? jobById(jobId) : null;
      if (job && job.workspaceId !== workspace.id) throw new Error('工程与任务不匹配');
      if (!commands.git) return null;
      const cwd = job?.cwd || workspace.path;
      try {
        const [head, branch] = await Promise.all([
          run(commands.git, ['rev-parse', '--verify', 'HEAD'], { cwd }),
          run(commands.git, ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd }).catch(() => null),
        ]);
        return { commit: head.stdout.trim(), branch: branch?.stdout.trim() || null };
      } catch {
        return null;
      }
    },
    gitWorkspaceStatus: async workspaceId => {
      const workspace = scheduler.workspace(id.parse(workspaceId));
      return readGitWorkspaceStatus(commands.git, workspace.path);
    },
    gitWorkspaceDiff: async (workspaceId, relPath) => {
      const workspace = scheduler.workspace(id.parse(workspaceId));
      return readGitWorkspaceDiff(commands.git, workspace.path, z.string().min(1).max(500).parse(relPath));
    },
    workspaceSharing: (workspaceId, value, enabled) => {
      const workspace = scheduler.workspace(id.parse(workspaceId));
      const agent = agentId.parse(value);
      const shared = new Set(workspace.shared);
      if (enabled === true) shared.add(agent);
      else shared.delete(agent);
      store.set('workspaces', workspaces().map(item => item.id === workspace.id ? { ...item, shared: [...shared] } : item));
      changed();
    },
    removeWorkspace: value => {
      const workspaceId = id.parse(value);
      if (store.jobs().some(job => job.workspaceId === workspaceId && [...activeStates, 'manual', 'permission', 'blocked', 'gate'].includes(job.state))) {
        throw new Error('工作区仍有未完成任务');
      }
      const removed = workspaces().find(item => item.id === workspaceId);
      if (removed) store.transaction(() => {
        store.set('dismissedNativeWorkspaces', [...new Set([...store.get('dismissedNativeWorkspaces', []), removed.path.toLowerCase()])]);
        store.set('workspaces', workspaces().filter(item => item.id !== workspaceId));
        setNativeChats(imported().map(chat => chat.workspaceId === workspaceId ? { ...chat, workspaceId: null } : chat));
      });
      workspaceFileCache.delete(workspaceId);
      changed();
    },
    relocateWorkspace: async (workspaceIdValue, explicitPath) => {
      const workspaceId = id.parse(workspaceIdValue);
      const list = workspaces();
      const existing = list.find(item => item.id === workspaceId);
      if (!existing) throw new Error('工作区不存在');
      if (store.jobs().some(job => job.workspaceId === workspaceId && [...activeStates, 'manual', 'permission', 'blocked', 'gate'].includes(job.state))) {
        throw new Error('工作区仍有未完成任务，请先等待或取消后再重新定位');
      }
      let selectedPath = explicitPath ? z.string().trim().min(1).max(1000).parse(explicitPath) : null;
      if (!selectedPath) {
        if (!platform.pickDirectory) throw new Error('网页端请填写新的项目目录路径');
        selectedPath = await platform.pickDirectory({ title: `重新定位工作区：${existing.name}` });
        if (!selectedPath) return null;
      }
      const nextPath = await realpath(selectedPath);
      if (nextPath === parse(nextPath).root) throw new Error('请选择项目子目录');
      const conflict = list.find(item => item.id !== workspaceId && item.path.toLowerCase() === nextPath.toLowerCase());
      if (conflict) throw new Error(`该目录已绑定到工作区「${conflict.name}」，请先移除重复项或选择原目录`);
      const oldPath = existing.path;
      const updated = { ...existing, name: basename(nextPath), path: nextPath };
      store.transaction(() => {
        store.set('dismissedNativeWorkspaces', store.get('dismissedNativeWorkspaces', []).filter(entry => (
          entry !== nextPath.toLowerCase() && entry !== oldPath.toLowerCase()
        )));
        store.set('workspaces', list.map(item => item.id === workspaceId ? updated : item));
        const oldNorm = oldPath.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
        if (oldNorm) {
          const taskRows = store.db.prepare('SELECT id, workspace FROM hub_tasks').all();
          const updTask = store.db.prepare('UPDATE hub_tasks SET workspace = ? WHERE id = ?');
          for (const row of taskRows) {
            const rowNorm = String(row.workspace || '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
            if (rowNorm === oldNorm) updTask.run(nextPath, row.id);
          }
          const agentRows = store.db.prepare('SELECT id, workspace FROM hub_agents').all();
          const updAgent = store.db.prepare('UPDATE hub_agents SET workspace = ? WHERE id = ?');
          for (const row of agentRows) {
            const rowNorm = String(row.workspace || '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
            if (rowNorm === oldNorm) updAgent.run(nextPath, row.id);
          }
        }
      });
      workspaceFileCache.delete(workspaceId);
      changed();
      return { ...updated, missing: false };
    },
    pickExecutable: async (value, explicitPath) => {
      const agent = agentId.parse(value);
      if (explicitPath === '') {
        const complete = { ...chosen() };
        delete complete[agent];
        store.set('executables', complete);
        delete connections[agent];
        modelCatalog.invalidate(agent);
        await discover();
        return;
      }
      let filePath = explicitPath ? z.string().trim().min(1).max(1000).parse(explicitPath) : null;
      if (!filePath) {
        if (!platform.pickFiles) throw new Error('网页端请填写可执行文件路径');
        const picked = await platform.pickFiles({
          multi: false,
          ...(agent === 'codebuddy' || agent === 'deepseek' ? {} : { filters: [{ name: 'Windows executable', extensions: ['exe'] }] }),
          title: '选择执行器',
        });
        if (!picked?.length) return;
        filePath = picked[0];
      }
      const resolved = await realpath(filePath);
      const validScript = (agent === 'codebuddy' || agent === 'deepseek') && nodeScriptExecutable(resolved);
      if (!nativeExecutable(resolved) && !validScript) {
        throw new Error(agent === 'codebuddy' || agent === 'deepseek' ? '请选择官方可执行文件或 Node 脚本入口' : '请选择官方 .exe 文件');
      }
      const complete = chosen();
      store.set('executables', { ...complete, [agent]: { cli: resolved } });
      delete connections[agent];
      await discover();
    },
    route: (from, to, enabled) => {
      agentId.parse(from); agentId.parse(to); z.boolean().parse(enabled);
      if (from === to) throw new Error('请选择其他 Agent');
      const current = store.get('preferences', {});
      const disabled = new Set(current.disabledRoutes || []);
      const route = from + '>' + to;
      if (enabled) disabled.delete(route); else disabled.add(route);
      store.set('preferences', { ...current, disabledRoutes: [...disabled] });
      changed();
    },
    preferences: input => {
      const prefPage = z.enum(['board', 'flow', 'agents', 'inbox', 'settings', ...agents]);
      const { composerModel, sessionModel, composerPermission, agentProject, layout, readMarker, pinnedConversation, conversationTitle, ...changes } = z.object({
        motion: z.boolean(),
        theme: z.enum(['system', 'light', 'dark']),
        colorTheme: z.enum(['auto', 'wisteria', 'sakura', 'iris', 'gardenia', 'lotus']),
        wallpaperStyle: z.enum(['soft', 'subtle', 'off']),
        linkOpenMode: z.enum(['sidebar', 'external']),
        externalBrowser: z.enum(['chrome', 'edge']),
        autoTitle: z.boolean(),
        autoPredictPrompt: z.boolean(),
        lastPage: prefPage,
        lastWorkspace: z.string().max(120),
        sidebarCollapsed: z.boolean(),
        composerModel: z.object({ agent: agentId, modelId: z.string().max(160), effort: z.string().max(32), serviceTier: z.enum(['default', 'fast']).optional() }),
        sessionModel: z.object({ agent: agentId, sessionId: z.string().min(1).max(170), modelId: z.string().max(160), effort: z.string().max(32), serviceTier: z.enum(['default', 'fast']).optional() }),
        composerPermission: z.object({
          agent: agentId,
          write: z.boolean().optional(),
          review: taskReview.optional(),
          followUp: z.boolean().optional(),
          useKnowledge: z.boolean().optional(),
        }),
        agentProject: z.object({ agent: agentId, workspaceId: z.string().max(120) }),
        layout: z.object({
          sidebarWidth: z.number().int().min(180).max(520).optional(),
          changesWidth: z.number().int().min(260).max(1200).optional(),
          artifactWidth: z.number().int().min(320).max(1200).optional(),
        }),
        readMarker: z.object({ id: z.string().max(170), updated: z.string().max(80) }),
        pinnedConversation: z.object({ key: z.string().min(1).max(170), pinned: z.boolean() }),
        conversationTitle: z.object({ key: z.string().min(1).max(170), title: z.string().max(120) }),
      }).partial().parse(input);
      const next = { ...prefs(), ...changes };
      if (composerModel) {
        const { agent, ...selection } = composerModel;
        next.composerModels = { ...next.composerModels, [agent]: selection };
      }
      if (sessionModel) {
        const { agent, sessionId, ...selection } = sessionModel;
        const entries = Object.entries({ ...next.sessionModels, [`${agent}:${sessionId}`]: selection });
        next.sessionModels = Object.fromEntries(entries.slice(-200));
      }
      if (composerPermission) {
        const { agent, ...perm } = composerPermission;
        next.composerPermissions = { ...next.composerPermissions, [agent]: { ...next.composerPermissions?.[agent], ...perm } };
      }
      if (agentProject) {
        next.agentProjects = { ...next.agentProjects, [agentProject.agent]: agentProject.workspaceId };
      }
      if (layout) {
        next.layout = { ...next.layout, ...layout };
      }
      if (readMarker) {
        const entries = Object.entries({ ...next.readMarkers, [readMarker.id]: readMarker.updated });
        next.readMarkers = Object.fromEntries(entries.slice(-300));
      }
      if (pinnedConversation) {
        const set = new Set(Array.isArray(next.pinnedConversations) ? next.pinnedConversations : []);
        if (pinnedConversation.pinned) set.add(pinnedConversation.key);
        else set.delete(pinnedConversation.key);
        next.pinnedConversations = [...set].slice(-100);
      }
      if (conversationTitle) {
        const map = { ...(next.conversationTitles && typeof next.conversationTitles === 'object' ? next.conversationTitles : {}) };
        const cleaned = conversationTitle.title.trim();
        if (cleaned) map[conversationTitle.key] = cleaned;
        else delete map[conversationTitle.key];
        next.conversationTitles = Object.fromEntries(Object.entries(map).slice(-300));
      }
      store.set('preferences', next);
      changed();
    },
    claudeKey: input => {
      const value = z.string().trim().max(512).parse(input);
      if (!platform.secretBox?.isAvailable?.()) {
        if (!value) {
          store.set('claudeKey', null);
          delete connections.claude;
          changed();
          return;
        }
        throw new Error('当前运行环境不支持系统凭据加密，请在桌面端保存或使用环境变量 ANTHROPIC_API_KEY');
      }
      store.set('claudeKey', value ? platform.secretBox.encrypt(value) : null);
      delete connections.claude;
      changed();
    },
    loginCodex: () => {
      const command = commands.codex;
      if (!command) throw new Error('请先选择 Codex CLI 可执行文件');
      if (signIn) return;
      const attempt = new AbortController();
      signIn = attempt;
      loginStatus = { state: 'starting', text: '正在准备浏览器登录…' };
      changed();
      void loginCodex(command, codexProfile, async url => {
        if (platform.openExternal) {
          await platform.openExternal(url);
          loginStatus = { state: 'waiting', text: '请在浏览器完成 ChatGPT 授权。' };
        } else {
          loginStatus = { state: 'waiting', text: '请打开以下授权链接完成登录：' + url, url };
        }
        changed();
      }, attempt.signal).then(async success => {
        if (success) {
          modelCatalog.invalidate('codex');
          if (!(await verifyCodexLogin(command))) throw new Error('浏览器授权已返回，但独立执行器尚未确认登录');
          void refreshNativeHistory();
        }
        loginStatus = success
          ? { state: 'success', text: 'Codex 独立执行器已登录。' }
          : { state: 'idle', text: '已取消登录。' };
      }).catch(error => {
        const detail = error.message.replace(/https?:\/\/\S+/g, '[授权地址]').slice(0, 350);
        loginStatus = { state: 'error', text: '登录失败 · ' + detail };
      }).finally(() => { signIn = null; changed(); });
    },
    cancelCodexLogin: () => signIn?.abort(),
    mcpConfig: value => {
      const agent = agentId.parse(value);
      const data = mcpConfigFor(tokens[agent], agent);
      if (agent === 'codex') return codexMcpSnippet(data);
      if (agent === 'opencode') return JSON.stringify({ mcp: { servers: { triodock: opencodeMcpConfig(data) } } }, null, 2);
      return JSON.stringify({ mcpServers: { triodock: data } }, null, 2);
    },
    pickAttachments: async () => {
      if (!platform.pickFiles) throw new Error('请在浏览器中使用文件选择器添加附件');
      const filePaths = await platform.pickFiles({ title: '添加文件或图片附件', multi: true });
      if (!filePaths?.length) return { items: [], errors: [] };
      const imgMimes = {
        '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
        '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
      };
      const attachDir = join(dataDir, 'attachments');
      const items = [];
      const errors = [];
      const capped = filePaths.slice(0, 8);
      if (filePaths.length > 8) {
        errors.push(`一次最多选择 8 个附件，已忽略多余的 ${filePaths.length - 8} 个文件`);
      }
      for (const filePath of capped) {
        const name = basename(filePath);
        let writtenPath = '';
        try {
          const st = await stat(filePath);
          if (!st.isFile()) throw new Error(`${name} 不是普通文件`);
          const ext = parse(name).ext.toLowerCase();
          if (imgMimes[ext]) {
            if (!st.size) throw new Error(`${name} 图片内容为空`);
            if (st.size > 10 * 1024 * 1024) throw new Error(`${name} 图片超过 10MB 限制`);
            const buffer = await readFile(filePath);
            await mkdir(attachDir, { recursive: true });
            const savedPath = join(attachDir, `${randomUUID()}${ext}`);
            await writeFile(savedPath, buffer);
            writtenPath = savedPath;
            const mimeType = imgMimes[ext];
            const dataUrl = buffer.length <= 2 * 1024 * 1024
              ? `data:${mimeType};base64,${buffer.toString('base64')}`
              : '';
            items.push({ name, kind: 'image', mimeType, path: savedPath, size: buffer.length, dataUrl });
            continue;
          }
          if (!st.size) throw new Error(`${name} 文件为空`);
          const file = await open(filePath, 'r');
          try {
            const buffer = Buffer.alloc(49153);
            const { bytesRead } = await file.read(buffer);
            if (bytesRead === buffer.length) throw new Error(`${name} 超过文本附件大小限制（48KB）`);
            let text;
            try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead)); }
            catch { throw new Error(`${name} 需要使用 UTF-8 文本格式或常见图片格式`); }
            if (!text.trim() || text.includes('\0')) throw new Error(`${name} 不是可用的文本附件`);
            items.push({ name, text });
          } finally { await file.close(); }
        } catch (err) {
          if (writtenPath) await unlink(writtenPath).catch(() => {});
          errors.push(err instanceof Error ? err.message : `${name} 添加失败`);
        }
      }
      return { items, errors };
    },
    removeAttachment: async filePath => {
      const target = z.string().trim().min(1).max(1000).parse(filePath);
      const attachDir = resolve(join(dataDir, 'attachments'));
      const resolved = resolve(target);
      const rel = relative(attachDir, resolved);
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) return { removed: false };
      const needle = resolved.toLowerCase();
      const inJobs = store.jobs().some(job => (
        (typeof job.prompt === 'string' && job.prompt.toLowerCase().includes(needle))
        || (Array.isArray(job.attachments) && job.attachments.some(att => String(att?.path || '').toLowerCase() === needle))
      ));
      const inQueue = promptQueue
        ? promptQueue.list().some(q => Array.isArray(q.attachments) && q.attachments.some(att => String(att?.path || '').toLowerCase() === needle))
        : false;
      if (inJobs || inQueue) return { removed: false, reason: 'referenced' };
      try {
        await unlink(resolved);
        return { removed: true };
      } catch {
        return { removed: false };
      }
    },
    saveImageAttachment: async payload => {
      const data = z.object({
        name: z.string().trim().max(180).optional(),
        mimeType: z.string().trim().regex(/^image\/(png|jpeg|jpg|gif|webp|bmp)$/i),
        dataBase64: z.string().min(4).max(14_000_000),
      }).parse(payload);
      const mime = data.mimeType.toLowerCase() === 'image/jpg' ? 'image/jpeg' : data.mimeType.toLowerCase();
      const extMap = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/bmp': '.bmp' };
      const ext = extMap[mime] || '.png';
      const rawName = (data.name || `粘贴图片-${Date.now()}${ext}`).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
      const name = parse(rawName).ext ? rawName : `${rawName}${ext}`;
      const buffer = Buffer.from(data.dataBase64, 'base64');
      if (!buffer.length) throw new Error('图片内容为空');
      if (buffer.length > 10 * 1024 * 1024) throw new Error('图片超过 10MB 限制');
      const attachDir = join(dataDir, 'attachments');
      await mkdir(attachDir, { recursive: true });
      const savedPath = join(attachDir, `${randomUUID()}${ext}`);
      await writeFile(savedPath, buffer);
      const dataUrl = buffer.length <= 2 * 1024 * 1024
        ? `data:${mime};base64,${buffer.toString('base64')}`
        : '';
      return { name, kind: 'image', mimeType: mime, path: savedPath, size: buffer.length, dataUrl };
    },
    pasteAttachment: async () => {
      if (!platform.clipboardRead) throw new Error('请在浏览器中使用粘贴读取剪贴板');
      const text = await platform.clipboardRead();
      if (!text.trim()) throw new Error('剪贴板中没有可用的文本');
      if (text.length > 12000) throw new Error('剪贴板文本超过任务长度限制');
      return { name: '剪贴板文本', text };
    },
    claudeModels: force => {
      const file = commands.claude;
      if (!file) throw new Error('请先配置 Claude Code 执行器');
      const activeCp = resolveActiveClaudeProvider(store, platform.secretBox);
      const baseEnv = env.TRIODOCK_NATIVE_HISTORY_HOME ? { ...env, CLAUDE_CONFIG_DIR: undefined } : { ...env };
      const mergedEnv = activeCp ? { ...baseEnv, ...buildClaudeProviderEnv(activeCp) } : baseEnv;
      return modelCatalog.refresh('claude', file, async () => {
        let fetchedProviderModels = [];
        if (activeCp && force) {
          try {
            const res = await testClaudeProviderConnection(
              { id: activeCp.id, baseURL: activeCp.baseURL, authMode: activeCp.authMode },
              { store, secretBox: platform.secretBox },
            );
            if (res?.ok && Array.isArray(res.models) && res.models.length) {
              fetchedProviderModels = res.models;
              const existing = Array.isArray(activeCp.models) ? activeCp.models : [];
              const seenP = new Set(existing.map(m => m?.id).filter(Boolean));
              const merged = [...existing];
              for (const fm of res.models) {
                const fid = String(fm?.id || '').trim();
                if (!fid || seenP.has(fid)) continue;
                seenP.add(fid);
                merged.push({ id: fid, name: fm.name || fid });
              }
              if (merged.length > existing.length) {
                try {
                  saveClaudeProvider(store, platform.secretBox, {
                    id: activeCp.id,
                    displayName: activeCp.displayName,
                    baseURL: activeCp.baseURL,
                    authMode: activeCp.authMode,
                    models: merged,
                  });
                } catch {}
              }
            }
          } catch {}
        }
        const info = await readClaudeModelInfo({ home: nativeHistoryHome, env: mergedEnv });
        const list = [...info.models];
        if (activeCp) {
          const seen = new Set(list.map(m => m.id));
          if (activeCp.defaultModel && !seen.has(activeCp.defaultModel)) {
            seen.add(activeCp.defaultModel);
            list.unshift({
              id: activeCp.defaultModel,
              label: activeCp.defaultModel,
              description: `${activeCp.displayName} 默认`,
              efforts: ['low', 'medium', 'high', 'max'],
              defaultEffort: 'high',
              isDefault: true,
            });
          }
          for (const cm of [...(activeCp.models || []), ...fetchedProviderModels]) {
            if (!cm?.id || seen.has(cm.id)) continue;
            seen.add(cm.id);
            list.push({
              id: cm.id,
              label: cm.name || cm.id,
              description: activeCp.displayName,
              efforts: ['low', 'medium', 'high', 'max'],
              defaultEffort: 'high',
              isDefault: false,
            });
          }
        }
        return list;
      }, z.boolean().optional().parse(force));
    },
    claudeProviders: () => getClaudeProvidersSnapshot(store, platform.secretBox),
    claudeSaveProvider: input => {
      const snap = saveClaudeProvider(store, platform.secretBox, input);
      delete connections.claude;
      modelCatalog.invalidate('claude');
      if (commands.claude) void handlers.claudeModels(true).catch(() => {});
      changed();
      return snap;
    },
    claudeDeleteProvider: providerId => {
      const snap = deleteClaudeProvider(store, platform.secretBox, z.string().min(1).max(60).parse(providerId));
      delete connections.claude;
      modelCatalog.invalidate('claude');
      if (commands.claude) void handlers.claudeModels(true).catch(() => {});
      changed();
      return snap;
    },
    claudeSetActiveProvider: providerId => {
      const snap = setActiveClaudeProvider(store, platform.secretBox, z.string().max(60).optional().parse(providerId));
      delete connections.claude;
      modelCatalog.invalidate('claude');
      if (commands.claude) void handlers.claudeModels(true).catch(() => {});
      changed();
      return snap;
    },
    claudeTestProvider: input => testClaudeProviderConnection(input, { store, secretBox: platform.secretBox }),
    antigravityModels: force => {
      const file = commands.antigravity;
      if (!file) throw new Error('请先配置 Antigravity 执行器');
      return modelCatalog.refresh('antigravity', file, async signal => {
        const { stdout } = await run(file, ['models'], { timeout: 16000, signal });
        const rawModels = stdout.split(/\r?\n/).flatMap(line => {
          const match = /^([\w.-]+)\t+(.+)$/.exec(line.trim());
          return match ? [{ id: match[1], label: match[2] }] : [];
        });
        if (!rawModels.length) throw new Error('执行器未返回可用模型');
        return groupAntigravityModels(rawModels);
      }, z.boolean().optional().parse(force));
    },
    terminal: (jobId, action) => scheduler.terminal(jobId, action),
    codexModels: force => {
      const file = commands.codex;
      const activeCodex = resolveActiveCodexProvider(store, platform.secretBox);
      if ((!codexReady && !activeCodex) || signIn || !file) throw new Error('请先登录 TrioDock 独立 Codex 执行器或切换供应商');
      const defaultCodexEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];
      return modelCatalog.refresh('codex', file, async signal => {
        if (activeCodex) {
          let fetchedProviderModels = [];
          if (force) {
            try {
              const res = await testCodexProviderConnection(
                { id: activeCodex.id, baseURL: activeCodex.baseURL, authMode: activeCodex.authMode },
                { store, secretBox: platform.secretBox },
              );
              if (res?.ok && Array.isArray(res.models) && res.models.length) {
                fetchedProviderModels = res.models;
                const existing = Array.isArray(activeCodex.models) ? activeCodex.models : [];
                const seenP = new Set(existing.map(m => m?.id).filter(Boolean));
                const merged = [...existing];
                for (const fm of res.models) {
                  const fid = String(fm?.id || '').trim();
                  if (!fid || seenP.has(fid)) continue;
                  seenP.add(fid);
                  merged.push({ id: fid, name: fm.name || fid });
                }
                if (merged.length > existing.length) {
                  try {
                    saveCodexProvider(store, platform.secretBox, {
                      id: activeCodex.id,
                      displayName: activeCodex.displayName,
                      baseURL: activeCodex.baseURL,
                      wireApi: activeCodex.wireApi,
                      authMode: activeCodex.authMode,
                      defaultModel: activeCodex.defaultModel || merged[0]?.id || '',
                      models: merged,
                    });
                  } catch {}
                }
              }
            } catch {}
          }
          let listed = [];
          try {
            const raw = await listCodexModels(file, codexProfile, undefined, signal, activeCodex);
            if (Array.isArray(raw)) listed = raw;
          } catch {
            listed = [];
          }
          const listedMap = new Map(listed.filter(m => m?.id).map(m => [m.id, m]));
          const custom = [];
          const seen = new Set();
          const push = (modelId, label, isDefault = false, extra = null) => {
            if (!modelId || seen.has(modelId)) return;
            seen.add(modelId);
            const matched = extra || listedMap.get(modelId) || null;
            const efforts = Array.isArray(matched?.efforts) && matched.efforts.length
              ? matched.efforts
              : defaultCodexEfforts;
            const defaultEffort = (matched?.defaultEffort && efforts.includes(matched.defaultEffort))
              ? matched.defaultEffort
              : (efforts.includes('medium') ? 'medium' : efforts[0]);
            custom.push({
              id: modelId,
              label: label || matched?.label || modelId,
              description: activeCodex.displayName,
              efforts,
              defaultEffort,
              isDefault,
            });
          };
          if (activeCodex.defaultModel) push(activeCodex.defaultModel, activeCodex.defaultModel, true);
          for (const m of [...(activeCodex.models || []), ...fetchedProviderModels]) push(m.id, m.name || m.id, false);
          // Only fall back to Codex CLI's full model listing when the provider hasn't defined its own list;
          // otherwise use listedMap purely to enrich reasoning efforts on the configured models.
          if (!custom.length) {
            for (const m of listed) push(m.id, m.label || m.id, !custom.length && Boolean(m.isDefault), m);
          }
          if (!custom.length) {
            throw new Error(`无法从供应商「${activeCodex.displayName}」获取模型列表，请在供应商配置中手动填写`);
          }
          return custom;
        }
        return listCodexModels(file, codexProfile, undefined, signal);
      }, z.boolean().optional().parse(force));
    },
    codexProviders: () => getCodexProvidersSnapshot(store, platform.secretBox),
    codexHomeProviders: () => ({
      ...importCodexProvidersFromHome(nativeHistoryHome),
      runnerConfigPath: codexProfile ? join(codexProfile, 'config.toml') : '',
    }),
    codexSaveProvider: input => {
      const snap = saveCodexProvider(store, platform.secretBox, input);
      syncCodexRunnerConfig(codexProfile, resolveActiveCodexProvider(store, platform.secretBox));
      balanceService.invalidate?.('codex');
      delete connections.codex;
      modelCatalog.invalidate('codex');
      if (commands.codex) void handlers.codexModels(true).catch(() => {});
      changed();
      return snap;
    },
    codexDeleteProvider: providerId => {
      const snap = deleteCodexProvider(store, platform.secretBox, z.string().min(1).max(60).parse(providerId));
      syncCodexRunnerConfig(codexProfile, resolveActiveCodexProvider(store, platform.secretBox));
      balanceService.invalidate?.('codex');
      delete connections.codex;
      modelCatalog.invalidate('codex');
      if (commands.codex) void handlers.codexModels(true).catch(() => {});
      changed();
      return snap;
    },
    codexSetActiveProvider: providerId => {
      const snap = setActiveCodexProvider(store, platform.secretBox, z.string().max(60).optional().parse(providerId));
      syncCodexRunnerConfig(codexProfile, resolveActiveCodexProvider(store, platform.secretBox));
      balanceService.invalidate?.('codex');
      delete connections.codex;
      modelCatalog.invalidate('codex');
      if (commands.codex) void handlers.codexModels(true).catch(() => {});
      changed();
      return snap;
    },
    codexTestProvider: input => testCodexProviderConnection(input, { store, secretBox: platform.secretBox }),
    opencodeModels: force => {
      const file = commands.opencode;
      if (!file) throw new Error('请先配置 OpenCode 执行器');
      return modelCatalog.refresh('opencode', file, async signal => {
        const { stdout } = await run(file, ['models'], { timeout: 25000, signal });
        const models = stdout.split(/\r?\n/).map(line => line.trim()).filter(line => /^[a-z0-9_.-]+\/[a-z0-9_.:@/-]+$/i.test(line))
          .map(modelId => ({ id: modelId, label: modelId }));
        if (!models.length) throw new Error('执行器未返回可用模型');
        return models;
      }, z.boolean().optional().parse(force));
    },
    codebuddyModels: force => {
      const file = commands.codebuddy;
      if (!file) throw new Error('请先配置 CodeBuddy 执行器');
      return modelCatalog.refresh('codebuddy', file, async () => {
        const info = await readCodeBuddyModelInfo({ home: nativeHistoryHome, env });
        return info.models;
      }, z.boolean().optional().parse(force));
    },
    deepseekModels: force => {
      const file = commands.deepseek;
      if (!file) throw new Error('请先配置 DeepSeek Harness 执行器');
      return modelCatalog.refresh('deepseek', file, async () => {
        const info = await readDeepSeekModelInfo({ env, home: nativeHistoryHome });
        return info.models;
      }, z.boolean().optional().parse(force));
    },
    deepseekProviders: () => getDeepSeekProvidersSnapshot({ env, home: nativeHistoryHome }),
    deepseekSaveProvider: async input => {
      const snap = await saveDeepSeekProvider(input, { env, home: nativeHistoryHome });
      void invalidateDeepSeekWarmPool().catch(() => {});
      modelCatalog.invalidate('deepseek');
      if (commands.deepseek) void handlers.deepseekModels(true).catch(() => {});
      changed();
      return snap;
    },
    deepseekDeleteProvider: async (providerId, options) => {
      const snap = await deleteDeepSeekProvider(
        z.string().min(1).max(60).parse(providerId),
        { removeCredential: Boolean(options?.removeCredential), env, home: nativeHistoryHome },
      );
      void invalidateDeepSeekWarmPool().catch(() => {});
      modelCatalog.invalidate('deepseek');
      if (commands.deepseek) void handlers.deepseekModels(true).catch(() => {});
      changed();
      return snap;
    },
    deepseekSyncProviders: async () => {
      const snap = await syncDeepSeekProvidersToAcp({ env, home: nativeHistoryHome });
      void invalidateDeepSeekWarmPool().catch(() => {});
      modelCatalog.invalidate('deepseek');
      if (commands.deepseek) void handlers.deepseekModels(true).catch(() => {});
      changed();
      return snap;
    },
    deepseekSetDefaultModel: async input => {
      const snap = await setDeepSeekDefaultModel(input, { env, home: nativeHistoryHome });
      void invalidateDeepSeekWarmPool().catch(() => {});
      modelCatalog.invalidate('deepseek');
      if (commands.deepseek) void handlers.deepseekModels(true).catch(() => {});
      changed();
      return snap;
    },
    deepseekFetchProviderModels: input => fetchDeepSeekProviderModels(input, { env, home: nativeHistoryHome }),
    replay: (sessionId, after = 0, limit = 100) => store.replay(id.parse(sessionId), z.number().int().nonnegative().parse(after), z.number().int().min(1).max(250).parse(limit)),
    startHandoff: input => scheduler.startHandoff(input),
    handoff: (source, target, text, requestId, selection, options) => scheduler.handoff(
      id.parse(source),
      agentId.parse(target),
      text,
      id.parse(requestId),
      z.object({ throughSeq: z.number().int().nonnegative().optional(), blockIds: z.array(z.string().max(1024)).max(24) }).optional().parse(selection),
      z.object({
        title: z.string().trim().min(1).max(100).optional(),
        write: z.boolean().optional(),
        followUp: z.boolean().optional(),
        attachContext: z.boolean().optional(),
      }).optional().parse(options),
    ),
    pipelines: () => listDefinitions(store),
    savePipeline: graph => saveDefinition(store, graph),
    startPipeline: input => scheduler.startPipeline(input.definition || input.template ? input : { ...input, definition: reviewPipeline }),
    submit: input => {
      const cleanModel = input?.modelId ? String(input.modelId).trim() : undefined;
      const cleanEffort = input?.effort ? String(input.effort).trim() : undefined;
      const resolved = resolveModelForAgent(input?.agent, cleanModel, cleanEffort);
      return scheduler.submit({ ...input, modelId: resolved.modelId || undefined, effort: resolved.effort || undefined }, undefined, { requireAutomatic: true });
    },
    continueImported: async (chatId, payload) => {
      const key = z.string().max(170).parse(chatId);
      const chat = imported().find(entry => entry.id === key);
      if (!chat) throw new Error('找不到导入的对话');
      const data = z.object({
        workspaceId: id,
        prompt: z.string().trim().min(1).max(12000),
        modelId: z.string().max(160).optional(),
        effort: z.string().max(32).optional(),
        serviceTier: z.enum(['default', 'fast']).optional(),
        write: z.boolean().optional(),
        review: taskReview.optional(),
        followUp: z.boolean().optional(),
      }).parse(payload);
      if (continuingImports.has(chat.id)) throw new Error('正在接续此对话，请稍候');
      continuingImports.add(chat.id);
      try {
        const existing = store.jobs().find(job => job.importedFrom === chat.id);
        if (existing) throw new Error('此记录已在 TrioDock 中接续，请从该对话发送');
        const canResumeClaude = (chat.source === 'claude-code' || chat.source === 'codebuddy') && id.safeParse(chat.nativeId).success;
        const canResumeOpenCode = chat.source === 'opencode' && /^[\w-]{1,120}$/.test(chat.nativeId);
        const canResumeDeepSeek = chat.source === 'deepseek' && /^[\w-]{1,120}$/.test(chat.nativeId);
        const canResumeNative = canResumeClaude || canResumeOpenCode || canResumeDeepSeek;
        const seed = canResumeNative
          ? []
          : await nativeTranscriptSeed(chat, { agy: env.TRIODOCK_NATIVE_HISTORY_HOME ? null : commands.antigravity, home: nativeHistoryHome });
        if (!seed.length && !canResumeNative) throw new Error('找不到足够的本地会话正文来接续');
        const normModelId = data.modelId || undefined;
        const normEffort = data.effort || undefined;
        const resolved = resolveModelForAgent(chat.agent, normModelId, normEffort);
        const cleanResolved = {};
        if (Object.hasOwn(data, 'modelId')) cleanResolved.modelId = resolved.modelId || undefined;
        if (Object.hasOwn(data, 'effort')) cleanResolved.effort = resolved.effort || undefined;
        const promptTitle = extractPromptTaskTitle(data.prompt);
        const jobTitle = (!isMeaninglessTaskText(data.prompt) && promptTitle)
          ? promptTitle.slice(0, 100)
          : chat.title.slice(0, 100);
        return scheduler.submit({
          ...data,
          modelId: normModelId,
          effort: normEffort,
          ...cleanResolved,
          workspaceId: chat.workspaceId || data.workspaceId,
          agent: chat.agent,
          title: jobTitle,
        }, undefined, {
          requireAutomatic: true,
          importedThread: { id: chat.id, seed: canResumeNative ? [] : seed },
          ...(canResumeNative ? { resumeSessionId: chat.nativeId, resumeTransport: (chat.source === 'opencode' || chat.source === 'deepseek') ? 'acp' : 'stream-json' } : {}),
        });
      } finally {
        continuingImports.delete(chat.id);
      }
    },
    continueAgent: (jobId, prompt, settings) => {
      const existing = jobById(jobId);
      if (!settings) return scheduler.continueAgent(jobId, prompt, undefined, settings);
      const nextSettings = { ...settings };
      if (Object.hasOwn(nextSettings, 'modelId') && !nextSettings.modelId) nextSettings.modelId = undefined;
      if (Object.hasOwn(nextSettings, 'effort') && !nextSettings.effort) nextSettings.effort = undefined;
      if (Object.hasOwn(settings, 'modelId') || Object.hasOwn(settings, 'effort')) {
        const resolved = resolveModelForAgent(existing.agent, nextSettings.modelId, nextSettings.effort);
        if (Object.hasOwn(settings, 'modelId')) nextSettings.modelId = resolved.modelId || undefined;
        if (Object.hasOwn(settings, 'effort')) nextSettings.effort = resolved.effort || undefined;
      }
      return scheduler.continueAgent(jobId, prompt, undefined, nextSettings);
    },
    continueCodex: (jobId, prompt) => scheduler.continueCodex(jobId, prompt),
    cancel: value => scheduler.cancel(value),
    retry: value => scheduler.retry(value),
    approve: (value, accepted, requestId) => scheduler.approve(value, z.boolean().parse(accepted), z.string().max(250).optional().parse(requestId)),
    promptQueue: async input => {
      if (!promptQueue) throw new Error('待发送队列尚未初始化');
      const action = z.object({
        op: z.enum(['list', 'enqueue', 'remove', 'clear', 'move', 'retry', 'send-now']),
        id: z.string().max(120).optional(),
        queueKey: z.string().max(240).optional(),
        direction: z.enum(['up', 'down']).optional(),
        agent: agentId.optional(),
        sessionKey: z.string().max(200).optional(),
        workspaceId: z.string().max(120).optional(),
        jobId: z.string().max(170).optional(),
        nativeId: z.string().max(170).optional(),
        prompt: z.string().max(12000).optional(),
        attachments: z.array(z.any()).max(8).optional(),
        settings: z.any().optional(),
      }).parse(input);
      if (action.op === 'list') return promptQueue.list(action.queueKey);
      if (action.op === 'enqueue') {
        const item = promptQueue.enqueue(action);
        changed();
        return { item, items: promptQueue.list(item.queueKey) };
      }
      if (action.op === 'remove') {
        promptQueue.remove(action.id);
        changed();
        return { ok: true };
      }
      if (action.op === 'clear') {
        promptQueue.clear(action.queueKey);
        changed();
        return { ok: true };
      }
      if (action.op === 'move') {
        const items = promptQueue.move(action.id, action.direction || 'up');
        changed();
        return { items };
      }
      if (action.op === 'retry') {
        const item = promptQueue.resume(action.id);
        const queueKey = buildQueueKey(item.agent, item.sessionKey);
        if (drainingQueues.has(queueKey)) {
          changed();
          return { item, ok: false, busy: true };
        }
        drainingQueues.add(queueKey);
        try {
          const result = await dispatchQueueItem(item);
          changed();
          return { item, ...result };
        } finally {
          drainingQueues.delete(queueKey);
        }
      }
      if (action.op === 'send-now') {
        const item = promptQueue.markUrgent(action.id);
        const queueKey = buildQueueKey(item.agent, item.sessionKey);
        const active = findActiveConversationJob(item.agent, item.sessionKey);
        if (active) {
          try {
            await scheduler.cancel(active.id, '中断当前执行并立即发送排队消息');
            changed();
            return { item, interrupting: true };
          } catch (err) {
            const msg = String(err?.message || '');
            if (!/已结束/.test(msg)) {
              promptQueue.pause(item.id, msg || '中断当前执行失败');
              changed();
              throw err;
            }
          }
        }
        if (drainingQueues.has(queueKey)) {
          changed();
          return { item, ok: false, busy: true };
        }
        drainingQueues.add(queueKey);
        try {
          const result = await dispatchQueueItem(item);
          changed();
          return { item, ...result };
        } finally {
          drainingQueues.delete(queueKey);
        }
      }
      throw new Error('未知队列操作');
    },
    searchConversations: async input => {
      const currentPrefs = prefs();
      const titleMap = currentPrefs.conversationTitles && typeof currentPrefs.conversationTitles === 'object'
        ? currentPrefs.conversationTitles : {};
      const readNativeTurns = async chat => {
        const key = `${chat.id}:${chat.updated || ''}`;
        const cached = nativeSearchCache.get(key);
        if (cached && Date.now() - cached.at < 60_000) return cached.turns;
        const page = await readNativeHistory(chat, null, {
          agy: env.TRIODOCK_NATIVE_HISTORY_HOME ? null : commands.antigravity,
          home: nativeHistoryHome,
        });
        const turns = Array.isArray(page?.turns) ? page.turns : [];
        if (nativeSearchCache.size >= 120) {
          const oldest = nativeSearchCache.keys().next().value;
          if (oldest) nativeSearchCache.delete(oldest);
        }
        nativeSearchCache.set(key, { at: Date.now(), turns });
        return turns;
      };
      return searchConversations({
        jobs: store.jobs(),
        nativeChats: imported(),
        archives: store.get('conversationArchives', {}),
        titleMap,
        workspaces: workspaces(),
        readNativeTurns,
        nativeTurnScanLimit: 40,
      }, input);
    },
    manualComplete: (value, output) => scheduler.finishManual(value, output),
    manualOpen: value => {
      const job = jobById(value);
      if (job.agent !== 'claude' || job.state !== 'manual') throw new Error('该任务无需预填');
      const url = new URL('claude://code/new');
      url.searchParams.set('q', job.prompt);
      url.searchParams.set('folder', job.cwd);
      if (!platform.openExternal) throw new Error('当前运行模式无法直接唤起 Claude Desktop');
      return platform.openExternal(url.toString());
    },
    openFolder: async value => {
      const job = jobById(value);
      if (!platform.openPath) throw new Error(`网页端无法直接打开系统目录：${job.cwd}`);
      const result = await platform.openPath(job.cwd);
      if (result) throw new Error(result);
    },
    listWorkspaceFiles: async (workspaceId, query = '') => {
      const ws = workspaces().find(item => item.id === workspaceId);
      if (!ws?.path) return [];
      const root = await realpath(ws.path).catch(() => null);
      if (!root) return [];
      const q = String(query || '').trim().toLocaleLowerCase();
      const cached = workspaceFileCache.get(workspaceId);
      let allFiles;
      if (cached && cached.root === root && Date.now() - cached.at < 12_000) {
        allFiles = cached.files;
      } else {
        const ignoreDirs = new Set(['node_modules', '.git', 'dist', 'out', 'release', 'build', 'target', '__pycache__', '.next', '.cache', '.turbo', 'coverage', '.venv', 'venv']);
        const binaryExts = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.pdf', '.zip', '.tar', '.gz', '.7z', '.exe', '.dll', '.so', '.dylib', '.woff', '.woff2', '.ttf', '.eot', '.mp3', '.mp4', '.mov', '.avi', '.sqlite', '.db', '.bin', '.lock']);
        allFiles = [];
        const queue = [{ dir: root, depth: 0 }];
        let head = 0;
        let scanned = 0;
        while (head < queue.length && scanned < 2500 && allFiles.length < 400) {
          const { dir, depth } = queue[head++];
          const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
          for (const entry of entries) {
            if (++scanned > 2500) break;
            const name = entry.name;
            if (name === '.DS_Store' || name === 'Thumbs.db') continue;
            if (entry.isDirectory()) {
              if (ignoreDirs.has(name) || depth >= 5) continue;
              queue.push({ dir: join(dir, name), depth: depth + 1 });
            } else if (entry.isFile()) {
              const ext = parse(name).ext.toLowerCase();
              if (binaryExts.has(ext) || name.endsWith('.min.js') || name.endsWith('.min.css') || name.endsWith('.map')) continue;
              const full = join(dir, name);
              const rel = relative(root, full).replaceAll('\\', '/');
              allFiles.push({ path: rel, name });
            }
          }
        }
        workspaceFileCache.set(workspaceId, { root, at: Date.now(), files: allFiles });
      }
      const found = q ? allFiles.filter(item => item.path.toLocaleLowerCase().includes(q)) : [...allFiles];
      found.sort((a, b) => {
        if (q) {
          const ab = a.name.toLocaleLowerCase().includes(q) ? 0 : 1;
          const bb = b.name.toLocaleLowerCase().includes(q) ? 0 : 1;
          if (ab !== bb) return ab - bb;
        }
        return a.path.length - b.path.length || a.path.localeCompare(b.path);
      });
      return found.slice(0, 32);
    },
    readFile: async (targetPath, workspaceId) => {
      try {
        let resolved = normalizeTargetPath(targetPath, workspaceId);
        let fileStat = await stat(resolved).catch(() => null);
        if (!fileStat || !fileStat.isFile()) {
          const fallback = await findFileInWorkspace(workspaceId, targetPath);
          if (!fallback) return null;
          resolved = fallback;
          fileStat = await stat(resolved).catch(() => null);
          if (!fileStat || !fileStat.isFile()) return null;
        }
        const attachRoot = await realpath(join(dataDir, 'attachments')).catch(() => null);
        const agyBrainRoot = await realpath(join(nativeHistoryHome, '.gemini', 'antigravity', 'brain')).catch(() => null);
        const isImgExt = /\.(png|jpe?g|gif|webp|bmp|svg|ico)$/i.test(resolved);
        const withinDir = async (dir) => {
          if (!dir) return null;
          return realpath(resolved).then(r => {
            const normRoot = dir.toLowerCase();
            const normR = r.toLowerCase();
            return (normR.startsWith(`${normRoot}\\`) || normR.startsWith(`${normRoot}/`)) ? r : null;
          }).catch(() => null);
        };
        const safeReal = (await isPathWithinAuthorizedWorkspaces(resolved, workspaceId))
          || (await withinDir(attachRoot))
          || (isImgExt ? await withinDir(agyBrainRoot) : null);
        if (!safeReal) return null;
        resolved = safeReal;

        const ext = parse(resolved).ext.toLowerCase();
        const imageExts = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico', '.bmp'];
        if (imageExts.includes(ext)) {
          if (fileStat.size > 10 * 1024 * 1024) {
            return { kind: 'text', content: '图片体积超过 10MB，暂不加载完整预览。', path: resolved, size: fileStat.size, name: basename(resolved), truncated: true };
          }
          const buffer = await readFile(resolved);
          const mime = ext === '.svg' ? 'image/svg+xml' : ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.gif' ? 'image/gif' : ext === '.webp' ? 'image/webp' : ext === '.bmp' ? 'image/bmp' : ext === '.ico' ? 'image/x-icon' : 'application/octet-stream';
          return { kind: 'image', dataUrl: `data:${mime};base64,${buffer.toString('base64')}`, path: resolved, size: fileStat.size, name: basename(resolved) };
        }
        if (fileStat.size > 8 * 1024 * 1024) {
          return { kind: 'text', content: '文件体积超过 8MB，暂不加载完整预览。', path: resolved, size: fileStat.size, name: basename(resolved), truncated: true };
        }
        const text = await readFile(resolved, 'utf8');
        return { kind: 'text', content: text, path: resolved, size: fileStat.size, name: basename(resolved) };
      } catch {
        return null;
      }
    },
    externalBrowserStatus: async () => {
      const installed = findExternalBrowsers({ env });
      const bridge = await probeAgyBrowserStatus();
      return {
        installed: { chrome: Boolean(installed.chrome), edge: Boolean(installed.edge) },
        preferred: prefs().externalBrowser === 'edge' ? 'edge' : 'chrome',
        bridge,
      };
    },
    openExternal: async (rawUrl, browserChoice) => {
      let parsed;
      try { parsed = new URL(String(rawUrl || '')); } catch { return false; }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      const result = await launchExternalBrowser(parsed.href, {
        browser: browserChoice,
        preferred: prefs().externalBrowser === 'edge' ? 'edge' : 'chrome',
        env,
        fallbackOpen: platform.openExternal,
      });
      return result.opened;
    },
    openPath: async targetPath => {
      try {
        const cleanPath = normalizeTargetPath(targetPath);
        // Reject UNC network paths to prevent unintended SMB/NTLM credential leaks.
        if (/^\\\\/.test(cleanPath) || /^\/\//.test(cleanPath)) return false;
        const allowed = await isPathWithinAuthorizedWorkspaces(cleanPath);
        if (!allowed) return false;
        const fileStat = await stat(cleanPath).catch(() => null);
        if (!fileStat) return false;
        if (fileStat.isDirectory()) {
          if (!platform.openPath) return false;
          await platform.openPath(cleanPath);
        } else {
          if (!platform.showItemInFolder) return false;
          platform.showItemInFolder(cleanPath);
        }
        return true;
      } catch {
        return false;
      }
    },
    copy: async text => {
      const value = z.string().max(150000).parse(text);
      if (platform.clipboardWrite) return platform.clipboardWrite(value);
      return value;
    },
    chrome: command => platform.chrome?.(command),
    // Multi-agent balance & quota RPCs
    balances: options => balanceService.getAll({ force: Boolean(options?.force) }),
    balance: (agent, force) => balanceService.getOne(agentId.parse(agent), { force: Boolean(force) }),
    contextStats: options => collectContextStatsAsync({
      ...(options && typeof options === 'object' ? options : {}),
      ...(codexProfile ? { codexProfile } : {}),
    }),
    predictNextPrompt: async input => {
      if (closed || prefs().autoPredictPrompt === false) return { text: '' };
      const data = z.object({
        jobId: z.string().max(120).optional(),
        turns: z.array(z.object({
          role: z.enum(['user', 'assistant']),
          text: z.string().max(4000),
        })).max(6).optional(),
      }).parse(input || {});
      let turns = data.turns || [];
      let cacheKey = '';
      if (data.jobId) {
        const target = store.job(data.jobId);
        if (target) {
          const convId = target.conversationId || target.id;
          cacheKey = `${convId}:${target.id}:${target.updated || ''}`;
          if (predictionCache.has(cacheKey)) {
            return { text: predictionCache.get(cacheKey), cached: true };
          }
          const convJobs = store.jobs()
            .filter(j => (j.conversationId || j.id) === convId && (j.prompt || j.output))
            .slice(0, 2)
            .reverse();
          const built = [];
          for (const j of convJobs) {
            if (j.prompt) built.push({ role: 'user', text: String(j.prompt).slice(0, 1000) });
            if (j.output) built.push({ role: 'assistant', text: String(j.output).slice(-1400) });
          }
          if (built.length) turns = built;
        }
      }
      if (!turns.length) return { text: '' };
      if (!commands.claude && !commands.codebuddy && !commands.opencode) {
        try { await (discoveryRequest || discover()); } catch {}
      }
      const text = await generateNextPromptPrediction({
        turns,
        commands: { ...commands },
        nodePath,
        packagedRuntime,
        timeoutMs: 14_000,
      });
      if (cacheKey && text) {
        predictionCache.set(cacheKey, text);
        if (predictionCache.size > MAX_PREDICTION_CACHE) {
          const oldest = predictionCache.keys().next().value;
          predictionCache.delete(oldest);
        }
      }
      return { text };
    },
    // Multi-agent Progress Hub RPCs
    hubSnapshot: (workspaceFilter, options) => hub.snapshot(workspaceFilter, options),
    hubCheckin: input => hub.checkin({ agent: 'user' }, input),
    hubCreateTask: input => hub.createTask(input),
    hubClaimTask: input => hub.claimTask({ agent: 'user' }, input),
    hubReportProgress: input => hub.reportProgress({ agent: 'user' }, input),
    hubFinishTask: input => hub.finishTask({ agent: 'user' }, input),
    hubUpdateTask: input => hub.updateTask(input),
    hubDeleteTask: taskId => hub.deleteTask(taskId),
    hubRestoreTask: backup => hub.restoreTask(backup),
    hubClearOffline: () => hub.clearOfflineAgents(),
    // agy-ssh-desktop bridge RPCs
    sshStatus: () => sshBridge.status(),
    sshStartBackend: () => sshBridge.startBackend(),
    sshTest: server => sshBridge.test(z.string().min(1).max(160).parse(server)),
    sshHealthCheck: (server, detailed = false) => sshBridge.healthCheck(z.string().min(1).max(160).parse(server), Boolean(detailed)),
    sshSessionStart: (server, name = '') => sshBridge.sessionStart(z.string().min(1).max(160).parse(server), String(name || '').slice(0, 80)),
    sshSessionClose: session => sshBridge.sessionClose(z.string().min(1).max(160).parse(session)),
    sshExec: input => sshBridge.exec(z.object({
      server: z.string().max(160).optional(),
      session: z.string().max(160).optional(),
      command: z.string().min(1).max(8000),
      timeout: z.number().int().min(1000).max(120_000).optional(),
    }).parse(input)),
    sshHistory: (server = '', limit = 12) => sshBridge.history(String(server || '').slice(0, 160), Number(limit) || 12),
    // Extensions (Plugins / MCP / Skills) & Obsidian vault RPCs
    extensionsSnapshot: () => extensionsHub.snapshot(),
    extensionTogglePlugin: (pluginId, enabled) => extensionsHub.togglePlugin(
      z.string().min(1).max(80).parse(pluginId),
      z.boolean().parse(enabled),
    ),
    extensionCreateSamplePlugin: () => extensionsHub.createSamplePlugin(),
    extensionPluginSpec: () => extensionsHub.readPluginSpec(),
    extensionReadSkill: skillPath => extensionsHub.readSkill(z.string().min(1).max(1024).parse(skillPath)),
    extensionSyncMcp: input => extensionsHub.syncMcp(z.object({
      name: z.string().min(1).max(120),
      clients: z.array(z.enum(['antigravity', 'claude', 'codex', 'opencode', 'codebuddy'])).min(1),
    }).parse(input)),
    obsidianList: (relPath = '') => extensionsHub.obsidianList(String(relPath || '').slice(0, 512)),
    obsidianSearch: query => extensionsHub.obsidianSearch(z.string().max(200).parse(query ?? '')),
    obsidianRead: relPath => extensionsHub.obsidianRead(z.string().min(1).max(512).parse(relPath)),
    obsidianWrite: (relPath, content) => extensionsHub.obsidianWrite(
      z.string().min(1).max(512).parse(relPath),
      z.string().max(200 * 1024).parse(content ?? ''),
    ),
    obsidianOpen: async (relPath = '') => {
      const url = extensionsHub.obsidianOpenUrl(String(relPath || '').slice(0, 512));
      if (platform.openExternal) {
        await platform.openExternal(url);
        return { opened: true, url };
      }
      return { opened: false, url };
    },
  };

  async function start() {
    await mkdir(dataDir, { recursive: true });
    store = new Store(join(dataDir, 'triodock.sqlite'));
    promptQueue = new PromptQueueManager(store);
    hub = new ProgressHub(store, {
      changed,
      getConversationTitle: convId => prefs().conversationTitles?.[convId] || '',
    });
    modelCatalog = createModelCatalog(store, changed);
    codexProfile = join(dataDir, 'codex-runner');
    await mkdir(codexProfile, { recursive: true });
    codexProfile = await realpath(codexProfile);
    const name = `triodock-${createHash('sha256').update(dataDir).digest('hex').slice(0, 20)}`;
    socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : join(tempDir, `${name}.sock`);
    const storedTokens = store.get('tokens', null);
    tokens = storedTokens && typeof storedTokens === 'object' ? { ...storedTokens } : {};
    let tokensChanged = !storedTokens;
    for (const agent of agents) {
      if (typeof tokens[agent] !== 'string' || !/^[0-9a-f]{64}$/.test(tokens[agent])) {
        tokens[agent] = createIdentity();
        tokensChanged = true;
      }
    }
    if (tokensChanged) store.set('tokens', tokens);
    saveDefinition(store, reviewPipeline);
    syncCodexRunnerConfig(codexProfile, resolveActiveCodexProvider(store, platform.secretBox));
    const claudeProfile = join(dataDir, 'claude-runner');
    await mkdir(claudeProfile, { recursive: true });
    scheduler = new Scheduler(store, {
      hub,
      notify: payload => {
        if (!closed) events.emit('job-attention', payload);
      },
      onJobSettled: job => {
        if (closed || !promptQueue || !job || job.sideQuestion) return;
        const queueKey = buildQueueKey(job.agent, job.conversationId || job.id);
        if (drainingQueues.has(queueKey)) return;
        const urgent = promptQueue.peekDispatchable(queueKey, { onlyUrgent: true });
        if (urgent) {
          drainingQueues.add(queueKey);
          void dispatchQueueItem(urgent, { anchorJobId: job.id })
            .finally(() => drainingQueues.delete(queueKey));
          return;
        }
        if (job.state === 'done') {
          const nextItem = promptQueue.peekDispatchable(queueKey);
          if (nextItem) {
            drainingQueues.add(queueKey);
            void dispatchQueueItem(nextItem, { anchorJobId: job.id })
              .finally(() => drainingQueues.delete(queueKey));
          }
          return;
        }
        if (job.state === 'failed' || job.state === 'interrupted') {
          promptQueue.pauseAllPending(queueKey, '上一回合执行失败或中断，待发送队列已暂停，请确认后点击重试');
          changed();
        } else if (job.state === 'canceled') {
          promptQueue.pauseAllPending(queueKey, '上一回合已取消，待发送队列已暂停，请确认后点击重试');
          changed();
        }
      },
      claudeProfile,
      nodePath: () => nodePath,
      systemNodePath: () => commands.node || '',
      packagedRuntime,
      commands: () => ({ ...commands, codex: (codexReady || resolveActiveCodexProvider(store, platform.secretBox)) ? commands.codex : '' }),
      codexProvider: () => (commands.codex ? resolveActiveCodexProvider(store, platform.secretBox) : null),
      codexProfile,
      changed,
      worktreeRoot: join(dataDir, 'worktrees'),
      taskMcp,
      claudeReady: () => Boolean(commands.claude),
      claudeProvider: () => (commands.claude ? resolveActiveClaudeProvider(store, platform.secretBox) : null),
      claudeKey: () => (commands.claude && !resolveActiveClaudeProvider(store, platform.secretBox) ? claudeKey() : ''),
      releaseMcp: jobId => {
        const existingPrincipal = taskTokens.get(jobId);
        if (existingPrincipal) taskTokenIndex.delete(existingPrincipal.token);
        taskTokens.delete(jobId);
      },
      onNewConversation: job => {
        if (closed || prefs().autoTitle === false) return;
        if (isMeaninglessTaskText(job.prompt)) return;
        const convKey = job.conversationId || job.id;
        if (prefs().conversationTitles?.[convKey]) return;
        void (async () => {
          // Cold start: discovery may still be in flight; wait once so CLI title backends are ready.
          if (autoDiscover && !initialDiscoverySettled) {
            try { await (discoveryRequest || discover()); } catch {}
          }
          if (closed || prefs().autoTitle === false) return;
          const summary = await generateConversationTitle({
            prompt: job.prompt,
            commands: { ...commands },
            nodePath,
            packagedRuntime,
          });
          if (closed || !summary) return;
          const current = prefs();
          if (current.autoTitle === false) return;
          const titles = current.conversationTitles && typeof current.conversationTitles === 'object'
            ? { ...current.conversationTitles }
            : {};
          // Respect manual rename if the user already renamed while AI was summarizing.
          if (titles[convKey]) return;
          titles[convKey] = summary;
          store.set('preferences', {
            ...current,
            conversationTitles: Object.fromEntries(Object.entries(titles).slice(-300)),
          });
          hub?.setTaskTitle?.(convKey, summary);
          changed();
        })().catch(() => {});
      },
    });
    claudeTerminal = createClaudeTerminal({
      executable: () => commands.claude,
      workspace: workspaceId => scheduler.workspace(workspaceId),
      send: payload => {
        if (!closed) events.emit('claude-terminal', payload);
      },
    });
    stopBridge = await listenBridge(socketPath, authorize, (...params) => dispatchMcp(...params));
    void refreshNativeHistory();
    if (autoDiscover) {
      void discover().then(() => {
        if (closed) return;
        if (commands.claude) void handlers.claudeModels(true).catch(() => {});
        if (commands.codebuddy) void handlers.codebuddyModels(true).catch(() => {});
        if (commands.deepseek) void handlers.deepseekModels(true).catch(() => {});
        return configureNativeMcp();
      }).catch(err => console.warn('Auto discovery / MCP registration:', err.message));
    }
    scheduler.pump();
    return api;
  }

  async function invoke(action, ...args) {
    if (!Object.hasOwn(handlers, action)) throw new Error(`未知操作: ${action}`);
    return handlers[action](...args);
  }

  async function dispatchMcp(principal, action, input) {
    if (action === 'get_link_open_mode') {
      return {
        mode: prefs().linkOpenMode === 'external' ? 'external' : 'sidebar',
        externalBrowser: prefs().externalBrowser === 'edge' ? 'edge' : 'chrome',
      };
    }
    if (action === 'open_browser_url') {
      const data = z.object({
        url: z.string().trim().min(1).max(2048),
        browser: z.enum(['chrome', 'edge']).optional(),
        reason: z.string().trim().max(200).optional(),
      }).parse(input);
      let parsed;
      try { parsed = new URL(data.url); } catch { throw new Error('请输入有效的 http:// 或 https:// 网址'); }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('仅支持打开 http:// 或 https:// 网页');
      }
      const mode = prefs().linkOpenMode === 'external' ? 'external' : 'sidebar';
      if (data.browser || mode === 'external') {
        const res = await launchExternalBrowser(parsed.href, {
          browser: data.browser,
          preferred: prefs().externalBrowser === 'edge' ? 'edge' : 'chrome',
          env,
          fallbackOpen: platform.openExternal,
        });
        return { opened: true, mode: 'external', browser: res.browser, fallback: res.fallback, url: parsed.href };
      }
      const ownerJob = principal?.jobId ? store.job(principal.jobId) : null;
      const sessionKey = ownerJob
        ? `${ownerJob.agent}:${ownerJob.conversationId || ownerJob.id}`
        : (principal?.agent ? `${principal.agent}:${principal.jobId || 'default'}` : 'default');
      let bgResult = null;
      if (typeof platform.sidebarBrowser?.openUrl === 'function') {
        bgResult = await platform.sidebarBrowser.openUrl(parsed.href, { sessionKey });
      }
      if (!closed) {
        events.emit('open-browser', {
          url: parsed.href,
          reason: data.reason || '',
          nonce: Date.now(),
          ...(principal?.jobId ? { jobId: principal.jobId } : {}),
          ...(principal?.agent ? { agent: principal.agent } : {}),
          ...(ownerJob ? { conversationId: ownerJob.conversationId || ownerJob.id } : {}),
          ...(ownerJob?.workspaceId || principal?.workspaceId ? { workspaceId: ownerJob?.workspaceId || principal.workspaceId } : {}),
        });
      }
      return {
        opened: true,
        mode: 'sidebar',
        url: bgResult?.url || parsed.href,
        ...(bgResult?.title ? { title: bgResult.title } : {}),
        sessionKey,
        ready: bgResult ? Boolean(bgResult.ready) : true,
        background: Boolean(bgResult?.background),
        hint: bgResult?.background
          ? '已在后台独立会话浏览器中打开并就绪（共享登录态，切走页面或看板不会断开）'
          : '已在 TrioDock 右侧边栏「网页」中打开',
      };
    }
    if (action.startsWith('browser_') && AGY_BROWSER_ACTIONS.includes(action.slice('browser_'.length))) {
      return callAgyBrowser(action, input || {});
    }
    const browserMap = {
      sidebar_browser_snapshot: 'snapshot',
      sidebar_browser_click: 'click',
      sidebar_browser_type: 'type',
      sidebar_browser_hover: 'hover',
      sidebar_browser_scroll: 'scroll',
      sidebar_browser_press_key: 'pressKey',
      sidebar_browser_eval: 'eval',
      sidebar_browser_screenshot: 'screenshot',
    };
    if (Object.hasOwn(browserMap, action)) {
      const ctl = platform.sidebarBrowser;
      if (!ctl) throw new Error('当前运行模式（非桌面端）不支持侧边栏网页自动化操作。');
      const ownerJob = principal?.jobId ? store.job(principal.jobId) : null;
      const sessionKey = ownerJob
        ? `${ownerJob.agent}:${ownerJob.conversationId || ownerJob.id}`
        : (principal?.agent ? `${principal.agent}:${principal.jobId || 'default'}` : 'default');
      return ctl[browserMap[action]](input || {}, { sessionKey });
    }
    if (action === 'ssh_status') return sshBridge.status();
    if (action === 'ssh_list_servers') {
      const s = await sshBridge.status();
      return {
        running: Boolean(s.running),
        installed: Boolean(s.installed),
        servers: s.servers || [],
        sessions: s.sessions || [],
      };
    }
    if (action === 'ssh_test') {
      const data = z.object({ server: z.string().trim().min(1).max(160) }).parse(input || {});
      return sshBridge.test(data.server);
    }
    if (action === 'ssh_health_check') {
      const data = z.object({
        server: z.string().trim().min(1).max(160),
        detailed: z.boolean().optional(),
      }).parse(input || {});
      return sshBridge.healthCheck(data.server, Boolean(data.detailed));
    }
    if (action === 'ssh_session_start') {
      const data = z.object({
        server: z.string().trim().min(1).max(160),
        name: z.string().trim().max(80).optional(),
      }).parse(input || {});
      return sshBridge.sessionStart(data.server, data.name || '');
    }
    if (action === 'ssh_session_close') {
      const data = z.object({ session: z.string().trim().min(1).max(160) }).parse(input || {});
      return sshBridge.sessionClose(data.session);
    }
    if (action === 'ssh_exec') {
      const data = z.object({
        server: z.string().trim().max(160).optional(),
        session: z.string().trim().max(160).optional(),
        command: z.string().min(1).max(12000),
        timeout: z.number().int().min(1000).max(40_000).optional(),
      }).parse(input || {});
      return sshBridge.exec(data);
    }
    if (action === 'ssh_history') {
      const data = z.object({
        server: z.string().trim().max(160).optional(),
        limit: z.number().int().min(1).max(50).optional(),
      }).parse(input || {});
      return sshBridge.history(data.server || '', data.limit || 12);
    }
    if (CUA_ACTIONS.has(action)) {
      const payload = input && typeof input === 'object' && !Array.isArray(input) ? { ...input } : {};
      if (action !== 'computer_status' && payload.session === undefined) {
        payload.session = `triodock-${principal?.agent || 'default'}`;
      }
      return cuaComputer.handle(action, payload);
    }
    if (HUB_ACTIONS.has(action)) return hub.dispatch(principal, action, input);
    return scheduler.dispatch(principal, action, input);
  }

  async function stop() {
    if (closed) return;
    closed = true;
    clearTimeout(changeTimer);
    stopBridge?.();
    sshBridge.stop();
    signIn?.abort();
    claudeTerminal?.stop();
    await Promise.allSettled([scheduler?.stopAll(), modelCatalog?.stop()]);
    try { store?.db?.close(); } catch {}
  }

  const api = {
    start,
    stop,
    invoke,
    dispatchMcp,
    snapshot,
    discover,
    configureNativeMcp,
    refreshNativeHistory,
    getOrCreateWebToken,
    resetWebToken,
    getRemoteConfig,
    events,
    getWorkspaces: () => workspaces(),
    get dataDir() { return dataDir; },
    get socketPath() { return socketPath; },
    get store() { return store; },
    get hub() { return hub; },
    get scheduler() { return scheduler; },
    allowedActions: Object.keys(handlers),
  };

  return api;
}

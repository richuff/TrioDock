import { existsSync, readFileSync, statSync } from 'node:fs';
import { access, readdir, readFile, stat } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { zstdDecompress } from 'node:zlib';
import { resolveDshHome } from '../deepseek-providers.mjs';
import { nodeScriptExecutable, worker } from '../process.mjs';
import { appendStreamSegment } from './stream-text.mjs';
import { formatToolOutputText, mergeToolCallUpdate, resolveAcpApprovalDetails } from './acp-approval.mjs';

const zstdDecompressAsync = typeof zstdDecompress === 'function' ? promisify(zstdDecompress) : null;
const usageLogCache = new Map();
const USAGE_LOG_CACHE_MAX = 16;

function isElectronBinary(filePath) {
  return /(?:^|[\\/])(?:triodock|electron)(?:\.exe)?$/i.test(String(filePath || '').trim());
}

export function resolveSystemNodeExecutable({ env = globalThis.process.env, preferred = '', packagedRuntime = false } = {}) {
  const candidates = [];
  if (preferred && !isElectronBinary(preferred)) candidates.push(preferred);

  const safeEnv = env && typeof env === 'object' ? env : {};
  const pathKey = Object.keys(safeEnv).find(k => k.toUpperCase() === 'PATH');
  const rawPath = pathKey ? String(safeEnv[pathKey] || '') : '';
  const exeName = globalThis.process.platform === 'win32' ? 'node.exe' : 'node';
  for (const dir of rawPath.split(delimiter)) {
    const cleanDir = dir.trim().replace(/^"|"$/g, '');
    if (cleanDir) candidates.push(join(cleanDir, exeName));
  }
  if (globalThis.process.platform === 'win32') {
    candidates.push(
      'C:\\Program Files\\nodejs\\node.exe',
      'C:\\Program Files (x86)\\nodejs\\node.exe',
      'D:\\nodejs\\node.exe',
    );
  } else {
    candidates.push('/usr/local/bin/node', '/usr/bin/node', '/opt/homebrew/bin/node');
  }

  for (const candidate of candidates) {
    if (candidate && !isElectronBinary(candidate) && existsSync(candidate)) return candidate;
  }
  if (!packagedRuntime && !globalThis.process.versions?.electron && !isElectronBinary(globalThis.process.execPath)) {
    return globalThis.process.execPath;
  }
  throw new Error('DeepSeek Harness 需要本机独立 Node.js 运行（当前 Electron 45 运行时不受 dsh 原生加载器支持），请确认已安装 Node.js 22/24 并加入 PATH 后重试。');
}

const maxResult = 120000;
const INIT_TIMEOUT_MS = 120000;
const SESSION_TIMEOUT_MS = 90000;
const PROMPT_TIMEOUT_MS = 1200000;
const WARM_IDLE_TTL_MS = 10 * 60 * 1000;

export function computeDshConfigFingerprint(dshHome) {
  if (!dshHome) return 'none';
  const parts = [];
  for (const rel of [['profiles', 'acp', 'cordis.patch.yml'], ['.credentials.yaml']]) {
    const targetPath = join(dshHome, ...rel);
    try {
      const st = statSync(targetPath);
      parts.push(`${st.mtimeMs}:${st.size}`);
    } catch {
      parts.push('missing');
    }
  }
  return parts.join('|');
}

async function terminateWarmSlot(slot) {
  if (!slot) return;
  if (slot.idleTimer) {
    clearTimeout(slot.idleTimer);
    slot.idleTimer = null;
  }
  slot.alive = false;
  slot.setHandlers(null, null);
  try { slot.proc.end(); } catch {}
  let timer;
  try {
    await Promise.race([
      slot.proc.done.catch(() => {}),
      new Promise(resolve => {
        timer = setTimeout(resolve, 1200);
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
    await slot.proc.stop();
  }
}

export function createDeepSeekWarmPool({ idleTtlMs = WARM_IDLE_TTL_MS } = {}) {
  let slot = null;
  return {
    hasIdle() {
      return Boolean(slot && slot.alive);
    },
    take(key) {
      if (slot && slot.alive && slot.key === key) {
        if (slot.idleTimer) {
          clearTimeout(slot.idleTimer);
          slot.idleTimer = null;
        }
        const reused = slot;
        slot = null;
        return reused;
      }
      if (slot) {
        const stale = slot;
        slot = null;
        void terminateWarmSlot(stale).catch(() => {});
      }
      return null;
    },
    async park(nextSlot) {
      if (!nextSlot?.alive || slot) {
        await terminateWarmSlot(nextSlot);
        return false;
      }
      nextSlot.setHandlers(null, null);
      nextSlot.idleTimer = setTimeout(() => {
        if (slot === nextSlot) {
          slot = null;
          void terminateWarmSlot(nextSlot).catch(() => {});
        }
      }, idleTtlMs);
      nextSlot.idleTimer.unref?.();
      slot = nextSlot;
      if (!nextSlot.doneBound) {
        nextSlot.doneBound = true;
        nextSlot.proc.done.finally(() => {
          if (slot === nextSlot) {
            if (nextSlot.idleTimer) {
              clearTimeout(nextSlot.idleTimer);
              nextSlot.idleTimer = null;
            }
            slot = null;
          }
        });
      }
      return true;
    },
    async dispose() {
      if (!slot) return;
      const stale = slot;
      slot = null;
      await terminateWarmSlot(stale);
    },
  };
}

const defaultWarmPool = createDeepSeekWarmPool();
export const invalidateDeepSeekWarmPool = () => defaultWarmPool.dispose();
export const disposeDeepSeekWarmPool = () => defaultWarmPool.dispose();

function flattenConfigOptions(options) {
  if (!Array.isArray(options)) return [];
  const out = [];
  for (const item of options) {
    if (Array.isArray(item?.options)) {
      for (const nested of item.options) out.push(nested);
    } else if (item && typeof item === 'object') {
      out.push(item);
    }
  }
  return out;
}

function parseAcpRouteTuple(value) {
  if (typeof value !== 'string' || !value.startsWith('[')) return null;
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === 'string' && typeof parsed[1] === 'string') {
      return [parsed[0], parsed[1]];
    }
  } catch { /* not a JSON tuple */ }
  return null;
}

export function resolveDeepSeekOptionValue(option, requested) {
  if (!option || !requested) return null;
  const req = String(requested).trim();
  if (!req) return null;
  const flat = flattenConfigOptions(option.options);
  if (!flat.length) return req;

  // 1. Exact value match (handles raw JSON tuple '["prov","model"]' or scalar like 'high'/'off')
  const exact = flat.find(item => item?.value === req);
  if (exact) return exact.value;

  // 2. Alias 'none' -> 'off' for thought_level / reasoning_effort options
  if (req === 'none') {
    const offItem = flat.find(item => item?.value === 'off');
    if (offItem) return offItem.value;
  }

  // 3. Parse JSON [provider, model] tuple values used by @deepseek-ai/dsh-acp
  const tuples = flat
    .map(item => ({ item, tuple: parseAcpRouteTuple(item?.value) }))
    .filter(entry => entry.tuple);

  if (tuples.length) {
    const slashIdx = req.indexOf('/');
    if (slashIdx > 0) {
      const reqProv = req.slice(0, slashIdx);
      const reqModel = req.slice(slashIdx + 1);
      const exactPair = tuples.find(({ tuple }) => tuple[0] === reqProv && tuple[1] === reqModel)
        || tuples.find(({ tuple }) => tuple[0].toLowerCase() === reqProv.toLowerCase() && tuple[1].toLowerCase() === reqModel.toLowerCase());
      if (exactPair) return exactPair.item.value;
    }

    // Prefer same provider as currentValue when user passed bare model id
    const currentTuple = parseAcpRouteTuple(option.currentValue);
    if (currentTuple) {
      const sameProv = tuples.find(({ tuple }) => tuple[0] === currentTuple[0] && tuple[1] === req);
      if (sameProv) return sameProv.item.value;
    }

    const byModel = tuples.find(({ tuple }) => tuple[1] === req)
      || tuples.find(({ tuple }) => tuple[1].toLowerCase() === req.toLowerCase());
    if (byModel) return byModel.item.value;

    const byName = tuples.find(({ item }) => typeof item?.name === 'string' && item.name.toLowerCase() === req.toLowerCase());
    if (byName) return byName.item.value;
  }

  // 4. Fallback suffix matching for legacy string-encoded provider/model values
  const suffix = flat.find(item => typeof item?.value === 'string' && item.value.endsWith('/' + req));
  if (suffix) return suffix.value;
  return null;
}

async function findSessionLogPath(dshHome, sessionId) {
  if (!dshHome || !sessionId) return '';
  const sessionsRoot = join(dshHome, 'sessions');
  try {
    const entries = await readdir(sessionsRoot, { withFileTypes: true });
    for (const wsDir of entries) {
      if (!wsDir.isDirectory()) continue;
      const candidate = join(sessionsRoot, wsDir.name, sessionId, 'session.v4.jsonl.zstd');
      try {
        await access(candidate);
        return candidate;
      } catch {}
    }
  } catch { /* ignore fs errors */ }
  return '';
}

async function readDeepSeekTurnUsage(dshHome, sessionId, turnStartedAt) {
  if (!zstdDecompressAsync) return null;
  const logPath = await findSessionLogPath(dshHome, sessionId);
  if (!logPath) return null;
  try {
    const st = await stat(logPath);
    const cacheKey = logPath;
    const cached = usageLogCache.get(cacheKey);
    let raw;
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      raw = cached.raw;
      // Refresh LRU position
      usageLogCache.delete(cacheKey);
      usageLogCache.set(cacheKey, cached);
    } else {
      const compressed = await readFile(logPath);
      raw = (await zstdDecompressAsync(compressed)).toString('utf8');
      if (usageLogCache.size >= USAGE_LOG_CACHE_MAX) {
        const oldestKey = usageLogCache.keys().next().value;
        if (oldestKey !== undefined) usageLogCache.delete(oldestKey);
      }
      usageLogCache.set(cacheKey, { mtimeMs: st.mtimeMs, size: st.size, raw });
    }
    const lines = raw.split(/\r?\n/);
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let matchedSteps = 0;
    let activeModel = '';
    const cutoff = turnStartedAt - 2000;

    for (const line of lines) {
      if (!line) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === 'request/context' && ev.data?.model) {
        activeModel = ev.data.provider ? `${ev.data.provider}/${ev.data.model}` : String(ev.data.model);
      } else if (ev.type === 'request/header' && ev.data?.header?.config?.model) {
        const cfg = ev.data.header.config;
        activeModel = cfg.provider ? `${cfg.provider}/${cfg.model}` : String(cfg.model);
      } else if (ev.type === 'assistant/message' && ev.data?.usage) {
        const ts = Number(ev.time);
        if (Number.isFinite(ts) && ts < cutoff) continue;
        const u = ev.data.usage;
        const inT = Number(u.inputTokens ?? u.input_tokens ?? 0) || 0;
        const outT = Number(u.outputTokens ?? u.output_tokens ?? 0) || 0;
        const cacheT = Number(u.cacheReadTokens ?? u.cache_read_input_tokens ?? 0) || 0;
        if (inT || outT || cacheT) {
          inputTokens += inT;
          outputTokens += outT;
          cacheReadTokens += cacheT;
          matchedSteps += 1;
        }
      }
    }
    if (!matchedSteps) return null;
    return { inputTokens, outputTokens, cacheReadTokens, model: activeModel || null };
  } catch {
    return null;
  }
}

export function extractDeepSeekRpcErrorMessage(error) {
  if (!error) return 'ACP 请求失败';
  const base = String(error.message || '').trim();
  const details = String(error.data?.details ?? error.data?.message ?? '').trim();
  if (details && (!base || base === 'Internal error' || base === 'ACP 请求失败')) {
    return details;
  }
  if (details && !base.includes(details)) {
    return `${base}: ${details}`;
  }
  return base || 'ACP 请求失败';
}

function formatDeepSeekError(message) {
  const raw = String(message || 'DeepSeek Harness 执行失败');
  if (/has no configured model|provider\s+["']?[^"']+["']?\s+has no/i.test(raw)) {
    return `${raw}（该历史会话上次使用的模型或供应商已从 DSH 配置中移除；请恢复该模型后重试，或新开会话继续）`;
  }
  if (/MISSING_CREDENTIAL|INVALID_CREDENTIAL|api.?key|401|unauthorized/i.test(raw)) {
    return `${raw}（请在「设置 → DeepSeek 供应商」检查对应供应商的 API Key 或凭证变量名）`;
  }
  if (/ENDPOINT_NOT_FOUND/i.test(raw)) {
    return `${raw}（所选端点在当前工作区不存在，请在「设置 → DeepSeek 供应商」重新拉取可用模型）`;
  }
  if (/unknown field\s*["']?store["']?|max_new_tokens.*max_output_tokens|max_tokens.*cannot exceed/i.test(raw)) {
    return `${raw}（请在「设置 → DeepSeek 供应商」重新保存该供应商以写入兼容参数与安全的最大输出上限）`;
  }
  if (/text-delta text must be a string/i.test(raw)) {
    return `${raw}（该端点返回了数组格式的流式思考内容，当前 DSH OpenAI 兼容层暂不支持，请切换同供应商其他对话模型）`;
  }
  if (/endpoint\b.*deprecated|is deprecated/i.test(raw)) {
    return `${raw}（该模型端点已被服务端下线，请在「设置 → DeepSeek 供应商」移除或改选其他端点）`;
  }
  if (/429|rate[_ -]?limit|\b(tpm|rpm)\b.*exceeded/i.test(raw)) {
    return `${raw}（触发供应商速率限制 TPM/RPM，请稍后重试或切换其他模型/供应商）`;
  }
  if (/econnrefused|enotfound|etimedout|fetch failed/i.test(raw)) {
    return `${raw}（网络或代理连接失败，请检查供应商 Base URL 与代理设置）`;
  }
  return raw;
}

export async function runDeepSeek(file, job, context, mcp) {
  if (globalThis.process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(file)) {
    throw new Error('请选择 DeepSeek Harness Node 脚本入口（lib/bin.js），不支持 .cmd 包装器');
  }

  const waiting = new Map();
  const tools = new Map();
  let sessionId;
  let output = '';
  let needsBreak = false;
  let userRejected = false;
  let closing = false;
  let canReuse = false;
  let lastUsage = null;

  const effectiveReview = job.review ?? job.policy?.review;
  const fullAccess = Boolean(job.write && job.policy?.access === 'full-access');
  const autoApprove = Boolean(job.write && effectiveReview === 'auto');

  const args = ['--profile', 'acp'];
  const useNode = nodeScriptExecutable(file);
  const env = { ...globalThis.process.env };
  const dshHome = resolveDshHome({ env });
  if (dshHome) env.DSH_HOME = dshHome;
  // @deepseek-ai/dsh ships node-addon-require-builtin, which rejects Electron 45's V8 fingerprint.
  // Always spawn dsh using standalone system Node.js without ELECTRON_RUN_AS_NODE.
  delete env.ELECTRON_RUN_AS_NODE;
  const command = useNode
    ? resolveSystemNodeExecutable({
      env,
      preferred: context.systemNodePath || context.nodePath || '',
      packagedRuntime: Boolean(context.packagedRuntime),
    })
    : file;
  const launchArgs = useNode ? [file, ...args] : args;

  const warmPool = context.warmPool ?? (!context.launch ? defaultWarmPool : null);
  const configFingerprint = warmPool ? computeDshConfigFingerprint(dshHome) : '';
  const poolKey = warmPool ? `${command}\0${file}\0${dshHome || ''}\0${configFingerprint}` : '';

  let slot = warmPool ? warmPool.take(poolKey) : null;
  const reused = Boolean(slot);
  if (!slot) {
    const handlers = { onMessage: null, onDiagnostic: null };
    const spawnCwd = warmPool && dshHome && existsSync(dshHome) ? dshHome : job.cwd;
    const spawned = (context.launch || worker)(command, launchArgs, {
      cwd: spawnCwd,
      env,
      onDiagnostic: line => handlers.onDiagnostic?.(line),
      onMessage: msg => handlers.onMessage?.(msg),
    });
    slot = {
      key: poolKey,
      proc: spawned,
      nextId: 0,
      resumeSupported: false,
      closeSupported: false,
      alive: true,
      idleTimer: null,
      setHandlers(onMsg, onDiag) {
        handlers.onMessage = onMsg;
        handlers.onDiagnostic = onDiag;
      },
    };
    spawned.done.then(
      () => { slot.alive = false; },
      () => { slot.alive = false; },
    );
  }
  const proc = slot.proc;

  slot.setHandlers(({ id, method, params, result, error }) => {
    if (!method) {
      const pending = waiting.get(id);
      if (pending) {
        waiting.delete(id);
        error ? pending.reject(new Error(formatDeepSeekError(extractDeepSeekRpcErrorMessage(error)))) : pending.resolve(result);
      }
      return;
    }
    const reply = payload => { try { proc.send({ jsonrpc: '2.0', id, result: payload }); } catch {} };
    if (method === 'session/request_permission' && id !== undefined && params?.sessionId === sessionId) {
      const resolved = resolveAcpApprovalDetails(params.toolCall, tools);
      const allow = params.options?.find(option => option.kind === 'allow_once')
        || params.options?.find(option => option.kind === 'allow_always');
      const reject = params.options?.find(option => option.kind === 'reject_once')
        || params.options?.find(option => option.kind === 'reject_always');
      const respond = (accepted, fromUser = false) => {
        if (!accepted && fromUser) userRejected = true;
        const choice = accepted ? allow : reject;
        reply({ outcome: choice ? { outcome: 'selected', optionId: choice.optionId } : { outcome: 'cancelled' } });
      };
      const kind = resolved.kind;
      const prohibited = (!job.write && ['edit', 'delete', 'move', 'execute'].includes(kind))
        || (job.policy?.commands === 'deny' && kind === 'execute')
        || kind === 'switch_mode'
        || (kind === 'fetch' && (!job.write || job.policy?.network === 'deny'));
      if (closing || !allow || prohibited) return respond(false, false);
      if (fullAccess || (autoApprove && kind !== 'delete')) return respond(true, false);
      context.approval(
        {
          requestId: String(id),
          method,
          itemId: resolved.itemId,
          command: resolved.command,
          reason: resolved.reason,
          cwd: job.cwd,
        },
        decision => respond(decision, true),
      );
      return;
    }
    if (id !== undefined) {
      try { proc.send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unsupported client method' } }); } catch {}
      return;
    }
    if (method !== 'session/update' || params?.sessionId !== sessionId) return;
    const update = params?.update;
    if (!update) return;
    if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
      context.stream?.text?.('response', update.content.text);
      output = appendStreamSegment(output, update.content.text, needsBreak, maxResult);
      if (update.content.text) needsBreak = false;
      context.output?.(output);
    } else if (update.sessionUpdate === 'agent_thought_chunk' && update.content?.type === 'text') {
      context.stream?.text?.('thinking', update.content.text);
    } else if (update.sessionUpdate === 'usage_update') {
      lastUsage = update;
    } else if (['tool_call', 'tool_call_update'].includes(update.sessionUpdate)) {
      if (update.sessionUpdate === 'tool_call' && output) needsBreak = true;
      const key = update.toolCallId;
      const call = mergeToolCallUpdate(tools.get(key), update);
      tools.set(key, call);
      const detail = formatToolOutputText(call);
      context.stream?.put?.('tool:' + key, {
        kind: 'tool',
        callId: key,
        name: call.title || call.name || 'tool',
        input: call.rawInput ?? null,
        output: { text: detail },
        failed: call.status === 'failed',
      });
      context.log?.('step', call.title || call.name || 'tool');
      for (const part of (Array.isArray(update.content) ? update.content : [])) {
        if (part.type === 'diff') {
          context.stream?.put?.(key + ':' + part.path, {
            kind: 'diff',
            path: part.path,
            binary: false,
            change: part.oldText == null ? 'created' : 'edited',
            before: part.oldText ?? '',
            after: part.newText ?? '',
          });
        }
      }
    }
  }, line => context.log?.('diagnostic', line));

  const exited = proc.done.then(info => {
    throw new Error(formatDeepSeekError(info?.diagnostic || 'DeepSeek Harness ACP 已退出'));
  });
  exited.catch(() => {});

  function request(method, params, timeout = 30000) {
    const id = ++slot.nextId;
    let timer;
    const response = new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      timer = setTimeout(() => reject(new Error('DeepSeek ACP 请求超时：' + method)), timeout);
      try {
        proc.send({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        reject(err);
      }
    });
    return Promise.race([response, exited]).finally(() => {
      clearTimeout(timer);
      waiting.delete(id);
    });
  }

  context.cancel?.(async () => {
    closing = true;
    canReuse = false;
    if (sessionId) try { proc.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } }); } catch {}
    await terminateWarmSlot(slot);
  });

  try {
    if (!reused) {
      const init = await request(
        'initialize',
        {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
          clientInfo: { name: 'TrioDock', version: '0.1.0' },
        },
        INIT_TIMEOUT_MS,
      );
      if (init.protocolVersion !== 1) throw new Error('不支持的 DeepSeek ACP 版本');
      slot.resumeSupported = Boolean(init.agentCapabilities?.sessionCapabilities?.resume);
      slot.closeSupported = Boolean(init.agentCapabilities?.sessionCapabilities?.close);
    } else {
      context.log?.('diagnostic', '[dsh-warm] 复用已初始化的 DeepSeek ACP 常驻进程');
    }
    const resumeSupported = slot.resumeSupported;
    const mcpServers = mcp ? [{
      name: 'triodock',
      command: mcp.command,
      args: mcp.args,
      env: Object.entries(mcp.env || {}).map(([name, value]) => ({ name, value })),
    }] : [];
    if (job.resumeSessionId && !resumeSupported) {
      throw new Error('此 DeepSeek Harness 版本无法恢复指定会话');
    }
    const session = job.resumeSessionId
      ? await request('session/resume', { sessionId: job.resumeSessionId, cwd: job.cwd, mcpServers }, SESSION_TIMEOUT_MS)
      : await request('session/new', { cwd: job.cwd, mcpServers }, SESSION_TIMEOUT_MS);
    sessionId = job.resumeSessionId || session.sessionId;
    context.session?.(sessionId);
    context.resumeSupport?.(resumeSupported, 'acp');

    let configOptions = Array.isArray(session.configOptions) ? session.configOptions : [];
    let resolvedModelLabel = job.modelId || null;
    if (job.modelId) {
      const modelOpt = configOptions.find(option => option.category === 'model' || option.id === 'model');
      const targetValue = resolveDeepSeekOptionValue(modelOpt, job.modelId);
      if (modelOpt && targetValue && modelOpt.currentValue !== targetValue) {
        const updated = await request(
          'session/set_config_option',
          { sessionId, configId: modelOpt.id, value: targetValue },
          SESSION_TIMEOUT_MS,
        );
        if (Array.isArray(updated?.configOptions) && updated.configOptions.length) configOptions = updated.configOptions;
        const pair = parseAcpRouteTuple(targetValue);
        if (pair) resolvedModelLabel = `${pair[0]}/${pair[1]}`;
      } else if (modelOpt && targetValue) {
        const pair = parseAcpRouteTuple(targetValue);
        if (pair) resolvedModelLabel = `${pair[0]}/${pair[1]}`;
      } else if (modelOpt && !targetValue) {
        context.permissionNotice?.(`DeepSeek Harness ACP 未找到模型「${job.modelId}」（若为 Web 供应商，请在「设置 → DeepSeek 供应商」同步到 ACP），已沿用默认模型。`);
      }
    }
    if (job.effort) {
      const effortOpt = configOptions.find(
        option => option.category === 'thought_level' || option.id === 'reasoning_effort' || option.id === 'effort',
      );
      const targetEffort = resolveDeepSeekOptionValue(effortOpt, job.effort);
      if (effortOpt && targetEffort && effortOpt.currentValue !== targetEffort) {
        await request(
          'session/set_config_option',
          { sessionId, configId: effortOpt.id, value: targetEffort },
          SESSION_TIMEOUT_MS,
        );
      }
    }

    const turnStartedAt = Date.now();
    const done = await request(
      'session/prompt',
      { sessionId, prompt: [{ type: 'text', text: job.prompt }] },
      PROMPT_TIMEOUT_MS,
    );
    if (done.stopReason !== 'end_turn' || userRejected) {
      throw new Error(userRejected ? '工具请求被拒绝' : 'DeepSeek Harness：' + done.stopReason);
    }
    if (!closing) canReuse = true;
    if (context.cost) {
      const hasAcpUsage = Number.isFinite(lastUsage?.inputTokens) && Number.isFinite(lastUsage?.outputTokens);
      const logUsage = (!context.launch && !hasAcpUsage)
        ? await readDeepSeekTurnUsage(dshHome, sessionId, turnStartedAt)
        : null;
      const inputTokens = logUsage
        ? logUsage.inputTokens
        : (Number.isFinite(lastUsage?.inputTokens) ? lastUsage.inputTokens : null);
      const outputTokens = logUsage
        ? logUsage.outputTokens
        : (Number.isFinite(lastUsage?.outputTokens) ? lastUsage.outputTokens : null);
      const cacheReadTokens = logUsage
        ? logUsage.cacheReadTokens
        : (Number.isFinite(lastUsage?.cacheReadTokens) ? lastUsage.cacheReadTokens : null);
      if (inputTokens !== null || outputTokens !== null) {
        context.cost({
          inputTokens,
          outputTokens,
          ...(cacheReadTokens !== null ? { cacheReadTokens } : {}),
          durationMs: Date.now() - turnStartedAt,
          model: logUsage?.model || resolvedModelLabel || null,
        });
      }
    }
    return output;
  } finally {
    closing = true;
    let sessionClosedOk = false;
    if (sessionId && slot.closeSupported && slot.alive) {
      let closeTimer;
      try {
        sessionClosedOk = await Promise.race([
          request('session/close', { sessionId }, 2500).then(() => true, () => false),
          new Promise(resolve => { closeTimer = setTimeout(() => resolve(false), 2500); closeTimer.unref?.(); }),
        ]);
      } catch {
        sessionClosedOk = false;
      } finally {
        clearTimeout(closeTimer);
      }
    }
    waiting.clear();
    const fingerprintStillValid = warmPool && computeDshConfigFingerprint(dshHome) === configFingerprint;
    if (warmPool && canReuse && sessionClosedOk && slot.alive && fingerprintStillValid) {
      await warmPool.park(slot);
    } else {
      await terminateWarmSlot(slot);
    }
  }
}

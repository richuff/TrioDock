import { CodexControls, listModels } from '../runtime/codex-controls.mjs';
import { worker } from '../process.mjs';
import { codexEnvironment, codexProfileArgs } from '../codex-profile.mjs';
import { buildCodexProviderArgs, buildCodexProviderEnv } from '../codex-providers.mjs';
const redactCodex = (text, token) => (token ? String(text).replaceAll(token, '[REDACTED]') : String(text));
const maxResult = 120000;
const approvalMethods = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval']);
const timeout = (action, milliseconds, error) => {
  let timer;
  return Promise.race([action, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(error)), milliseconds);
  })]).finally(() => clearTimeout(timer));
};

export async function listCodexModels(file, profile, launch, signal, codexProvider = null) {
  signal?.throwIfAborted();
  let abort;
  try {
    return await runCodex(file, { cwd: profile }, {
      launch,
      codexProvider,
      useServer: ({ request }) => listModels(request),
      cancel(stop) {
        abort = () => { void stop().catch(() => {}); };
        signal?.addEventListener('abort', abort, { once: true });
      },
    }, null, profile);
  } finally {
    if (abort) signal?.removeEventListener('abort', abort);
  }
}

export function loginCodex(file, profile, onAuthorize, signal, launch) {
  const completion = Promise.withResolvers();
  let loginId;
  const early = new Map();

  return runCodex(file, { cwd: profile }, {
    launch,
    onNotification(method, params) {
      if (method !== 'account/login/completed' || typeof params.loginId !== 'string') return;
      if (!loginId) early.set(params.loginId, params);
      else if (params.loginId === loginId) completion.resolve(params);
    },
    async useServer({ request, exited }) {
      const canceled = Promise.withResolvers();
      const abort = () => canceled.resolve(null);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      try {
        if (signal.aborted) return false;
        const login = await Promise.race([request('account/login/start', { type: 'chatgpt' }, 15000), canceled.promise]);
        if (!login) return false;
        if (typeof login.loginId !== 'string' || typeof login.authUrl !== 'string') throw new Error('Codex 未返回浏览器授权链接');
        loginId = login.loginId;
        const url = new URL(login.authUrl);
        if (url.protocol !== 'https:' || url.username || url.password ||
            !['auth.openai.com', 'chatgpt.com'].includes(url.host)) {
          throw new Error('Codex 返回了不受支持的授权地址');
        }
        if (early.has(loginId)) completion.resolve(early.get(loginId));
        if (!signal.aborted) await onAuthorize(url.href);
        const result = await timeout(Promise.race([completion.promise, canceled.promise, exited]), 300000, '浏览器授权已超时，请重新登录');
        if (!result) return false;
        if (!result.success) throw new Error(result.error || 'Codex 授权未完成');
        return true;
      } finally {
        signal.removeEventListener('abort', abort);
        if (loginId) await request('account/login/cancel', { loginId }, 1200).catch(() => {});
      }
    },
  }, null, profile);
}

export async function runCodex(file, job, context, mcp, profile) {
  let threadId;
  let turnId;
  let nextId = 0;
  let output = '';
  const completedMessages = new Map();
  const streamedMessages = new Map();
  let completed;
  const finished = new Promise(resolve => { completed = resolve; });
  const pending = new Map();
  const args = [...codexProfileArgs, 'app-server', '--listen', 'stdio://'];
  const activeProvider = context.codexProvider && typeof context.codexProvider === 'object' ? context.codexProvider : null;
  const providerToken = activeProvider?.token || '';
  if (activeProvider) {
    args.unshift(...buildCodexProviderArgs(activeProvider));
  }
  if (job.serviceTier === 'fast') {
    args.unshift('-c', 'service_tier="fast"');
  }
  if (mcp) {
    const fields = [
      `command = ${JSON.stringify(mcp.command)}`,
      `args = ${JSON.stringify(mcp.args)}`,
      `env = { ${Object.entries(mcp.env).map(([key, value]) => `${key} = ${JSON.stringify(value)}`).join(', ')} }`,
      'enabled = true',
    ];
    args.unshift('-c', `mcp_servers.triodock={ ${fields.join(', ')} }`);
  }

  const process = (context.launch || worker)(file, args, {
    cwd: job.cwd, env: codexEnvironment(profile, globalThis.process.env, activeProvider ? buildCodexProviderEnv(activeProvider) : null),
    onMessage(message) {
      const id = message.id;
      const method = message.method;
      const params = message.params && typeof message.params === 'object' ? message.params : {};
      if (method && id === undefined) context.onNotification?.(method, params);
      if (method) context.stream?.codex(method, params);
      if (method === 'command/exec/outputDelta') terminals.onOutput(params);
      if (!method && pending.has(id)) {
        const { resolve, reject } = pending.get(id);
        pending.delete(id);
        if (message.error) reject(new Error(redactCodex(message.error.message, providerToken)));
        else resolve(message.result);
        return;
      }
      if (id !== undefined) {
        if (method === 'item/permissions/requestApproval') {
          const permissions = Object.fromEntries(['network', 'fileSystem']
            .filter(key => params.permissions?.[key]).map(key => [key, params.permissions[key]]));
          const respond = decision => { try { process.send({ id, result: { permissions: decision ? permissions : {}, scope: 'turn' } }); } catch {} };
          if (!job.write) return respond(false);
          context.approval({ requestId: String(id), method, cwd: params.cwd || job.cwd, itemId: params.itemId,
            reason: [params.reason, JSON.stringify(permissions, null, 2)].filter(Boolean).join('\n') }, respond);
          return;
        }
        if (approvalMethods.has(method) && !job.write) {
          try { process.send({ id, result: { decision: 'decline' } }); } catch {}
          context.log('notice', '只读任务拒绝权限升级');
          return;
        }
        if (approvalMethods.has(method)) {
          const command = Array.isArray(params.command) ? params.command.join(' ') : params.command;
          const networkHost = params.networkApprovalContext?.host;
          const reason = [params.reason, networkHost && '请求访问网络 · ' + networkHost].filter(Boolean).join('\n');
          context.approval({ requestId: String(id), method, command, itemId: params.itemId, grantRoot: params.grantRoot, cwd: params.cwd || job.cwd, reason }, decision => {
            try { process.send({ id, result: { decision: decision ? 'accept' : 'decline' } }); } catch {}
          });
        } else {
          try { process.send({ id, error: { code: -32601, message: `Unsupported TrioDock request: ${method}` } }); } catch {}
          context.log?.('notice', `此交互需在官方客户端完成：${method}`);
        }
        return;
      }
      if (method === 'item/completed' && params.item?.type === 'agentMessage' && typeof params.item.text === 'string') {
        completedMessages.set(params.item.id, params.item.text);
        streamedMessages.set(params.item.id, params.item.text);
        context.output([...streamedMessages.values()].join('\n\n').slice(-maxResult));
      }
      if (method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
        output = (output + params.delta).slice(-maxResult);
        if (params.itemId) {
          streamedMessages.set(params.itemId, (streamedMessages.get(params.itemId) || '') + params.delta);
          context.output([...streamedMessages.values()].join('\n\n').slice(-maxResult));
        } else {
          context.output(output);
        }
      } else if (method === 'item/started' && params.item?.type !== 'agentMessage') {
        context.log('step', params.item?.command || params.item?.type);
      } else if (method === 'item/commandExecution/outputDelta') {
        context.log('command', params.delta);
      } else if (method === 'item/completed' && params.item?.type === 'fileChange') {
        for (const change of params.item.changes || []) context.log('file', change.path);
      } else if (method === 'thread/tokenUsage/updated') {
        const usage = params.tokenUsage?.last || params.tokenUsage?.total || params.usage;
        if (usage && typeof usage === 'object') {
          const inputTokens = Number.isFinite(usage.inputTokens ?? usage.input_tokens) ? Number(usage.inputTokens ?? usage.input_tokens) : null;
          const outputTokens = Number.isFinite(usage.outputTokens ?? usage.output_tokens) ? Number(usage.outputTokens ?? usage.output_tokens) : null;
          const cacheReadTokens = Number.isFinite(usage.cachedInputTokens ?? usage.cached_input_tokens ?? usage.cacheReadTokens)
            ? Number(usage.cachedInputTokens ?? usage.cached_input_tokens ?? usage.cacheReadTokens) : null;
          if (inputTokens !== null || outputTokens !== null) {
            context.cost?.({ inputTokens, outputTokens, cacheReadTokens, inputIncludesCache: true });
          }
        }
      } else if (method === 'turn/completed') {
        completed(params.turn);
      }
    },
    onDiagnostic: line => context.log?.('diagnostic', redactCodex(line, providerToken)),
  });

  function request(method, params, milliseconds = 30000) {
    const id = ++nextId;
    const response = new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        process.send({ id, method, params });
      } catch (err) {
        pending.delete(id);
        reject(err);
      }
    });
    return timeout(Promise.race([response, exited]), milliseconds, `Codex 请求超时：${method}`).finally(() => pending.delete(id));
  }

  const effectiveReview = job.review ?? job.policy?.review;
  const fullAccess = job.write && job.policy?.access === 'full-access';
  const autoReview = job.write && effectiveReview === 'auto';
  const approvalPolicy = !job.write || fullAccess ? 'never' : autoReview ? 'never' : 'on-request';
  const reviewSettings = autoReview ? { approvalsReviewer: 'auto_review' } : job.write && effectiveReview === 'request-review' ? { approvalsReviewer: 'user' } : {};
  const sandbox = fullAccess ? 'danger-full-access' : job.write ? 'workspace-write' : 'read-only';
  const sandboxPolicy = fullAccess ? { type: 'dangerFullAccess' } : job.write
    ? { type: 'workspaceWrite', writableRoots: [job.cwd], networkAccess: false }
    : { type: 'readOnly', access: { type: 'fullAccess' }, networkAccess: false };
  const terminals = new CodexControls(request, job.cwd, sandboxPolicy, context);
  const exited = process.done.then(info => {
    throw new Error(redactCodex(info.diagnostic || `Codex 提前退出（${info.code ?? info.signal}）`, providerToken));
  });
  exited.catch(() => {});
  context.cancel?.(async () => {
    if (threadId && turnId) {
      await timeout(request('turn/interrupt', { threadId, turnId }).then(() => finished), 3500, '取消超时')
        .catch(() => process.stop());
    } else await process.stop();
  });

  try {
    await Promise.race([request('initialize', { clientInfo: { name: 'triodock', title: 'TrioDock', version: '0.1.0' } }), exited]);
    process.send({ method: 'initialized', params: {} });
    if (context.useServer) return await context.useServer({ request, exited });
    context.controls?.(terminals);
    const permissions = { cwd: job.cwd, sandbox, approvalPolicy, ...reviewSettings };
    const startThread = job.resumeSessionId
      ? request('thread/resume', { threadId: job.resumeSessionId, excludeTurns: true, ...permissions })
      : request('thread/start', permissions);
    const start = await Promise.race([startThread, exited]);
    threadId = start.thread.id;
    if (!job.resumeSessionId && job.importedSeed?.length) {
      await request('thread/inject_items', { threadId, items: job.importedSeed.map(item => ({
        type: 'message', role: item.role,
        content: [{ type: item.role === 'assistant' ? 'output_text' : 'input_text', text: item.text }],
      })) });
    }
    context.session(threadId);
    const started = await Promise.race([request('turn/start', {
      ...(job.modelId ? { model: job.modelId } : {}), ...(job.effort ? { effort: job.effort } : {}),
      threadId, input: [{ type: 'text', text: job.prompt }],
      cwd: job.cwd, approvalPolicy, sandboxPolicy, ...reviewSettings,
    }), exited]);
    turnId = started.turn.id;
    const turn = await Promise.race([finished, exited]);
    if (!turn || turn.status !== 'completed') throw new Error(redactCodex(turn?.error?.message || `Codex：${turn?.status || '未收到完成状态'}`, providerToken));
    for (const item of turn.items || []) context.stream.codex('item/completed', { item });
    return turn.items?.filter(item => item.type === 'agentMessage').map(item => item.text).join('\n') || [...completedMessages.values()].join('\n') || output;
  } finally {
    context.controls?.(null);
    try { await terminals.close(); } catch {}
    try { process.end(); } catch {}
    await timeout(process.done, 2000, 'Codex 退出超时').catch(() => process.stop());
  }
}

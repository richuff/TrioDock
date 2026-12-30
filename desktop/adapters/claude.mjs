import { worker } from '../process.mjs';
import { buildClaudeProviderEnv } from '../claude-providers.mjs';
import { createTurnTextAccumulator } from './stream-text.mjs';

const maxResult = 120000;
const redact = (text, secrets) => {
  let out = String(text);
  const list = Array.isArray(secrets) ? secrets : [secrets];
  for (const secret of list) {
    if (secret) out = out.replaceAll(secret, '[REDACTED]');
  }
  return out;
};

export function formatClaudeError(message, { hasActiveProvider = false } = {}) {
  const raw = String(message || 'Claude 执行未完成').trim() || 'Claude 执行未完成';
  if (/not logged in|please run\s+\/login/i.test(raw)) {
    return `${raw}（可点「供应商」配置或切换 Anthropic 兼容供应商，无需修改本机加密的 ~/.claude/settings.json）`;
  }
  if (/401|authentication_error|invalid\s+x-api-key|unauthorized|invalid_api_key/i.test(raw)) {
    return `${raw}（请检查「供应商」中的密钥与认证方式：Bearer / x-api-key）`;
  }
  if (/429|rate[_ -]?limit|quota|insufficient_quota/i.test(raw)) {
    return `${raw}（触发速率限制或额度上限，请稍后重试或切换供应商）`;
  }
  if (/model_not_found|unknown model|not_found_error.*model/i.test(raw)) {
    return `${raw}（请在「供应商」中检查默认模型及 Sonnet / Opus / Haiku 映射名称）`;
  }
  if (/econnrefused|enotfound|etimedout|fetch failed|network/i.test(raw)) {
    return `${raw}（${hasActiveProvider ? '请检查当前供应商的 Base URL 与网络/代理设置' : '请检查网络或代理设置'}）`;
  }
  return raw;
}

export function extractClaudeTurnCost(result, options = {}) {
  if (!result || typeof result !== 'object') return null;
  const usage = result.usage && typeof result.usage === 'object' ? result.usage : null;
  const inputTokens = Number.isFinite(usage?.input_tokens) ? usage.input_tokens : null;
  const outputTokens = Number.isFinite(usage?.output_tokens) ? usage.output_tokens : null;
  const cacheReadTokens = Number.isFinite(usage?.cache_read_input_tokens) ? usage.cache_read_input_tokens : null;
  const cacheWriteTokens = Number.isFinite(usage?.cache_creation_input_tokens) ? usage.cache_creation_input_tokens : null;
  const rawCostUsd = typeof result.total_cost_usd === 'number' && Number.isFinite(result.total_cost_usd)
    ? Math.round(result.total_cost_usd * 100000) / 100000
    : null;
  const durationMs = Number.isFinite(result.duration_ms) ? result.duration_ms : null;
  const durationApiMs = Number.isFinite(result.duration_api_ms) ? result.duration_api_ms : null;
  // Zero-token turns (e.g. failed /compact or immediate auth error) still echo the resumed
  // session's cumulative total_cost_usd — never attach that figure to a zero-token turn.
  const zeroTokenTurn = (inputTokens === 0 || inputTokens === null)
    && (outputTokens === 0 || outputTokens === null)
    && !cacheReadTokens
    && !cacheWriteTokens
    && (durationApiMs === 0 || durationApiMs === null);
  const isResumed = Boolean(options?.resumed);
  const costUsd = zeroTokenTurn || isResumed ? null : rawCostUsd;
  const sessionCostUsd = !zeroTokenTurn && isResumed && rawCostUsd !== null && rawCostUsd > 0 ? rawCostUsd : null;
  if (costUsd === null && sessionCostUsd === null && inputTokens === null && outputTokens === null) return null;
  return {
    credits: null,
    costUsd,
    ...(sessionCostUsd !== null ? { sessionCostUsd } : {}),
    inputTokens,
    outputTokens,
    cacheReadTokens,
    ...(cacheWriteTokens !== null ? { cacheWriteTokens } : {}),
    ...(durationApiMs !== null ? { durationApiMs } : {}),
    inputIncludesCache: false,
    durationMs,
    model: result.modelUsage && typeof result.modelUsage === 'object' ? Object.keys(result.modelUsage)[0] || null : null,
  };
}

export async function runClaude(file, job, context, key, mcp) {
  if (process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(String(file || ''))) {
    throw new Error('Windows 下 Claude Code 请选择 claude.exe（不支持 .cmd/.bat/.ps1 包装脚本）');
  }
  let result;
  const textAcc = createTurnTextAccumulator(maxResult);
  const effectiveReview = job.review ?? job.policy?.review;
  const fullAccess = Boolean(job.write && job.policy?.access === 'full-access');
  const autoApprove = Boolean(job.write && effectiveReview === 'auto');
  const needsControl = Boolean(job.write && !fullAccess);

  const args = [
    '--print', '--verbose',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--include-partial-messages',
    '--max-turns', '200',
    ...(job.write
      ? [
          '--permission-mode', fullAccess ? 'bypassPermissions' : autoApprove ? 'acceptEdits' : 'default',
          ...(needsControl ? ['--permission-prompt-tool', 'stdio'] : []),
        ]
      : ['--permission-mode', 'dontAsk', '--tools', 'Read,Glob,Grep']),
    ...(job.resumeSessionId ? ['--resume', job.resumeSessionId] : []),
    ...(job.modelId ? ['--model', job.modelId] : []),
    ...(job.effort ? ['--effort', job.effort] : []),
  ];
  if (mcp) {
    args.push('--mcp-config', JSON.stringify({ mcpServers: { triodock: mcp } }));
  }

  const env = { ...globalThis.process.env };
  const activeProvider = context.claudeProvider && typeof context.claudeProvider === 'object' ? context.claudeProvider : null;
  const secrets = [key, activeProvider?.token].filter(Boolean);
  if (activeProvider) {
    const providerEnv = buildClaudeProviderEnv(activeProvider);
    for (const name of [
      'ANTHROPIC_BASE_URL',
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'ANTHROPIC_MODEL',
      'ANTHROPIC_SMALL_FAST_MODEL',
      'ANTHROPIC_DEFAULT_SONNET_MODEL',
      'ANTHROPIC_DEFAULT_OPUS_MODEL',
      'ANTHROPIC_DEFAULT_HAIKU_MODEL',
    ]) {
      delete env[name];
    }
    Object.assign(env, providerEnv);
  } else if (key) {
    env.ANTHROPIC_API_KEY = key;
    for (const name of ['ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']) delete env[name];
  }
  if (context.isolateClaudeProfile && context.claudeProfile) {
    env.CLAUDE_CONFIG_DIR = context.claudeProfile;
  }

  const proc = (context.launch || worker)(file, args, {
    cwd: job.cwd,
    env,
    onMessage(message) {
      if (message.type === 'control_request' && message.request?.subtype === 'can_use_tool') {
        const req = message.request;
        const input = req.input && typeof req.input === 'object' ? req.input : {};
        const toolName = req.tool_name || 'tool';
        const reply = (allow, reason) => {
          try {
            proc.send({
              type: 'control_response',
              response: {
                subtype: 'success',
                request_id: message.request_id,
                response: allow
                  ? { behavior: 'allow', updatedInput: input }
                  : { behavior: 'deny', message: reason || '用户拒绝了该操作' },
              },
            });
          } catch {}
        };
        if (!job.write) return reply(false, '只读任务拒绝修改或执行操作');
        const command = input.command || input.file_path || input.path || req.description || toolName;
        const reason = [toolName, req.description].filter(Boolean).join(' · ');
        context.approval({
          requestId: String(message.request_id),
          method: 'claude/' + toolName,
          command: typeof command === 'string' ? command : JSON.stringify(command),
          itemId: req.tool_use_id,
          grantRoot: input.file_path || input.path,
          cwd: job.cwd,
          reason,
        }, decision => reply(decision));
        return;
      }
      if (message.type === 'control_request' && message.request?.subtype !== 'can_use_tool') {
        if (message.request_id !== undefined) {
          try {
            proc.send({
              type: 'control_response',
              response: { subtype: 'error', request_id: message.request_id, error: `Unsupported control_request subtype: ${message.request?.subtype || 'unknown'}` },
            });
          } catch {}
        }
        return;
      }
      if (message.type === 'control_response') return;
      context.stream.claude(message);
      if (message.type === 'system' && message.subtype === 'init') {
        context.session(message.session_id);
        context.resumeSupport?.(true, 'stream-json');
      }
      if (message.type === 'stream_event') {
        if (message.event?.type === 'message_start') {
          textAcc.startMessage(message.event?.message?.id);
        }
        if (message.event?.delta?.type === 'text_delta') {
          const next = textAcc.appendDelta(message.event.delta.text);
          if (next !== null) context.output(next);
        }
      }
      if (message.type === 'assistant') {
        const content = message.message?.content || [];
        const completed = textAcc.completeAssistant(message.message?.id, content);
        if (completed !== null) context.output(completed);
        let sawToolUse = false;
        for (const item of content) {
          if (item.type === 'tool_use') {
            sawToolUse = true;
            context.log('step', item.name);
            const target = item.input?.file_path || item.input?.path;
            if (['Write', 'Edit', 'MultiEdit'].includes(item.name) && typeof target === 'string') {
              context.log('file', target);
            }
          }
        }
        if (sawToolUse && completed === null) textAcc.markTurnBoundary();
      }
      if (message.type === 'result') {
        result = message;
        const cost = extractClaudeTurnCost(message, { resumed: Boolean(job.resumeSessionId) });
        if (cost) context.cost?.(cost);
        try { proc.end(); } catch {}
        resultTimer ??= setTimeout(() => { void Promise.resolve(proc.stop?.()).catch(() => {}); }, 3000);
      }
    },
    onDiagnostic: line => context.log('diagnostic', redact(line, secrets)),
  });
  let resultTimer = null;

  context.cancel(() => proc.stop());
  try {
    if (needsControl) {
      proc.send({ type: 'control_request', request_id: 'init-1', request: { subtype: 'initialize', hooks: null } });
    }
    proc.send({ type: 'user', message: { role: 'user', content: job.prompt }, parent_tool_use_id: null });
    // Keep stdin open while waiting for control_response if interactive tool approvals can arrive.
    if (!needsControl) proc.end();
    const status = await proc.done;
    const completedOk = result && !result.is_error && result.subtype === 'success';
    if ((!completedOk && status.code !== 0) || result?.is_error || result?.subtype !== 'success') {
      const errList = Array.isArray(result?.errors) ? result.errors.join('\n') : (result?.errors ? String(result.errors) : '');
      const detail = errList || result?.result || status.diagnostic || 'Claude 执行未完成';
      if (result?.subtype === 'error_max_turns') {
        throw new Error(redact(`已达到单轮最大工具步数上限（${detail}），点击「继续执行」可保留当前进度接着完成`, secrets));
      }
      throw new Error(formatClaudeError(redact(detail, secrets), { hasActiveProvider: Boolean(activeProvider) }));
    }
    context.resumeSupport?.(true, 'stream-json');
    return result.result || textAcc.value();
  } finally {
    if (resultTimer) clearTimeout(resultTimer);
    try { proc.end(); } catch {}
    await Promise.resolve(proc.stop?.()).catch(() => {});
  }
}

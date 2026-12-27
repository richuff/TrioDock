import { worker } from '../process.mjs';
import { createTurnTextAccumulator } from './stream-text.mjs';

const maxResult = 120000;
const redact = (text, key) => (key ? String(text).replaceAll(key, '[REDACTED]') : String(text));

export function extractClaudeTurnCost(result) {
  if (!result || typeof result !== 'object') return null;
  const usage = result.usage && typeof result.usage === 'object' ? result.usage : null;
  const inputTokens = Number.isFinite(usage?.input_tokens) ? usage.input_tokens : null;
  const outputTokens = Number.isFinite(usage?.output_tokens) ? usage.output_tokens : null;
  const cacheReadTokens = Number.isFinite(usage?.cache_read_input_tokens) ? usage.cache_read_input_tokens : null;
  const cacheWriteTokens = Number.isFinite(usage?.cache_creation_input_tokens) ? usage.cache_creation_input_tokens : null;
  const costUsd = typeof result.total_cost_usd === 'number' && Number.isFinite(result.total_cost_usd)
    ? Math.round(result.total_cost_usd * 100000) / 100000
    : null;
  const durationMs = Number.isFinite(result.duration_ms) ? result.duration_ms : null;
  const durationApiMs = Number.isFinite(result.duration_api_ms) ? result.duration_api_ms : null;
  if (costUsd === null && inputTokens === null && outputTokens === null) return null;
  return {
    credits: null,
    costUsd,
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
  if (key) {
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
        const cost = extractClaudeTurnCost(message);
        if (cost) context.cost?.(cost);
        try { proc.end(); } catch {}
        resultTimer ??= setTimeout(() => { void Promise.resolve(proc.stop?.()).catch(() => {}); }, 3000);
      }
    },
    onDiagnostic: line => context.log('diagnostic', redact(line, key)),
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
        throw new Error(redact(`已达到单轮最大工具步数上限（${detail}），点击「继续执行」可保留当前进度接着完成`, key));
      }
      throw new Error(redact(detail, key));
    }
    context.resumeSupport?.(true, 'stream-json');
    return result.result || textAcc.value();
  } finally {
    if (resultTimer) clearTimeout(resultTimer);
    try { proc.end(); } catch {}
    await Promise.resolve(proc.stop?.()).catch(() => {});
  }
}

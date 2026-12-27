import { nodeScriptExecutable, worker } from '../process.mjs';
import { createTurnTextAccumulator } from './stream-text.mjs';

const maxResult = 120000;

export function extractCodeBuddyTurnCost(result, isFreshSession = false) {
  if (!result || typeof result !== 'object') return null;
  const meta = result._meta && typeof result._meta === 'object' ? result._meta : {};
  const turnUsage = meta['codebuddy.ai/turnUsage'];
  const sessionCost = meta['codebuddy.ai/sessionCost'];
  const turnTotal = turnUsage?.total && typeof turnUsage.total === 'object' ? turnUsage.total : null;
  const sessionTotal = sessionCost?.total && typeof sessionCost.total === 'object' ? sessionCost.total : null;
  const round4 = value => Math.round(value * 10000) / 10000;
  let credits = null;
  if (turnTotal && typeof turnTotal.credits === 'number' && Number.isFinite(turnTotal.credits) && turnTotal.creditStatus !== 'unknown') {
    credits = round4(turnTotal.credits);
  } else if (isFreshSession && sessionTotal?.hasCredits && typeof sessionTotal.credits === 'number' && Number.isFinite(sessionTotal.credits)) {
    credits = round4(sessionTotal.credits);
  }
  const rawUsage = turnTotal?.usage || result.usage || null;
  const inputTokens = Number.isFinite(rawUsage?.input_tokens) ? rawUsage.input_tokens : null;
  const outputTokens = Number.isFinite(rawUsage?.output_tokens) ? rawUsage.output_tokens : null;
  const cacheReadTokens = Number.isFinite(rawUsage?.cache_read_input_tokens) ? rawUsage.cache_read_input_tokens : null;
  const cacheWriteTokens = Number.isFinite(rawUsage?.cache_creation_input_tokens) ? rawUsage.cache_creation_input_tokens : null;
  const sessionCredits = sessionTotal?.hasCredits && typeof sessionTotal.credits === 'number' && Number.isFinite(sessionTotal.credits)
    ? round4(sessionTotal.credits)
    : null;
  const durationMs = Number.isFinite(result.duration_ms) ? result.duration_ms : null;
  const durationApiMs = Number.isFinite(result.duration_api_ms) ? result.duration_api_ms : null;
  if (credits === null && inputTokens === null && outputTokens === null) return null;
  return {
    credits,
    creditStatus: turnTotal?.creditStatus || (credits !== null ? 'known' : 'unknown'),
    sessionCredits,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    ...(cacheWriteTokens !== null ? { cacheWriteTokens } : {}),
    ...(durationApiMs !== null ? { durationApiMs } : {}),
    inputIncludesCache: true,
    durationMs,
    model: result.modelUsage && typeof result.modelUsage === 'object' ? Object.keys(result.modelUsage)[0] || null : null,
  };
}

export async function runCodeBuddy(file, job, context, mcp) {
  if (process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(file)) {
    throw new Error('请选择 CodeBuddy 原生可执行文件或 Node 脚本入口（不支持 .cmd 包装器）');
  }

  let result;
  const textAcc = createTurnTextAccumulator(maxResult);
  const effectiveReview = job.review ?? job.policy?.review;
  const fullAccess = Boolean(job.write && job.policy?.access === 'full-access');
  const autoApprove = Boolean(job.write && effectiveReview === 'auto');
  if (job.write && !fullAccess && !autoApprove) {
    context.permissionNotice?.('CodeBuddy CLI 当前在无交互模式下不支持逐次工具审批；如需自动修改文件，请切换为「帮我批准」或「完全访问权限」。');
  }

  const args = [
    '--print', '--verbose',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--include-partial-messages',
    '--max-turns', '500',
    ...(job.write
      ? ['--permission-mode', fullAccess ? 'bypassPermissions' : autoApprove ? 'acceptEdits' : 'default']
      : ['--permission-mode', 'dontAsk', '--tools', 'Read,Glob,Grep']),
    ...(job.resumeSessionId ? ['--resume', job.resumeSessionId] : []),
    ...(job.modelId ? ['--model', job.modelId] : []),
    ...(job.effort ? ['--effort', job.effort] : []),
  ];
  if (mcp) {
    args.push('--mcp-config', JSON.stringify({ mcpServers: { triodock: mcp } }));
  }

  const useNode = nodeScriptExecutable(file);
  const command = useNode ? (context.nodePath || globalThis.process.execPath) : file;
  const launchArgs = useNode ? [file, ...args] : args;
  const env = { ...globalThis.process.env };
  if (useNode && context.packagedRuntime) env.ELECTRON_RUN_AS_NODE = '1';

  const proc = (context.launch || worker)(command, launchArgs, {
    cwd: job.cwd,
    env,
    onMessage(message) {
      context.stream?.claude?.(message);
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
        const cost = extractCodeBuddyTurnCost(message, !job.resumeSessionId);
        if (cost) context.cost?.(cost);
        try { proc.end(); } catch {}
        resultTimer ??= setTimeout(() => { void Promise.resolve(proc.stop?.()).catch(() => {}); }, 3000);
      }
    },
    onDiagnostic: line => context.log('diagnostic', line),
  });
  let resultTimer = null;

  context.cancel(() => proc.stop());
  try {
    try { proc.send({ type: 'user', message: { role: 'user', content: job.prompt }, parent_tool_use_id: null }); } catch {}
    try { proc.end(); } catch {}
    const status = await proc.done;
    const completedOk = result && !result.is_error && result.subtype === 'success';
    if ((!completedOk && status.code !== 0) || result?.is_error || result?.subtype !== 'success') {
      const errList = Array.isArray(result?.errors) ? result.errors.join('\n') : (result?.errors ? String(result.errors) : '');
      const detail = errList || result?.result || status.diagnostic || 'CodeBuddy 执行未完成（未收到完成帧）';
      if (result?.subtype === 'error_max_turns') {
        throw new Error(`已达到单轮最大工具步数上限（${detail}），点击「继续执行」可保留当前进度接着完成`);
      }
      throw new Error(detail);
    }
    context.resumeSupport?.(true, 'stream-json');
    return result?.result || textAcc.value();
  } finally {
    if (resultTimer) clearTimeout(resultTimer);
    try { proc.end(); } catch {}
    await Promise.resolve(proc.stop?.()).catch(() => {});
  }
}

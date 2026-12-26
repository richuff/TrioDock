import { nodeScriptExecutable, worker } from '../process.mjs';

const maxResult = 120000;

export async function runCodeBuddy(file, job, context, mcp) {
  if (process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(file)) {
    throw new Error('请选择 CodeBuddy 原生可执行文件或 Node 脚本入口（不支持 .cmd 包装器）');
  }

  let result;
  let output = '';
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
    '--max-turns', '30',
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
      }
      if (message.type === 'stream_event' && message.event?.delta?.type === 'text_delta') {
        output = (output + message.event.delta.text).slice(-maxResult);
        context.output(output);
      }
      if (message.type === 'assistant') {
        for (const item of message.message?.content || []) {
          if (item.type === 'text' && !output && item.text) {
            output = String(item.text).slice(-maxResult);
            context.output(output);
          }
          if (item.type === 'tool_use') {
            context.log('step', item.name);
            const target = item.input?.file_path || item.input?.path;
            if (['Write', 'Edit', 'MultiEdit'].includes(item.name) && typeof target === 'string') {
              context.log('file', target);
            }
          }
        }
      }
      if (message.type === 'result') {
        result = message;
        try { proc.end(); } catch {}
      }
    },
    onDiagnostic: line => context.log('diagnostic', line),
  });

  context.cancel(() => proc.stop());
  try { proc.send({ type: 'user', message: { role: 'user', content: job.prompt }, parent_tool_use_id: null }); } catch {}
  try { proc.end(); } catch {}
  const status = await proc.done;
  if (status.code !== 0 || result?.is_error || result?.subtype !== 'success') {
    const detail = result?.errors?.join('\n') || result?.result || status.diagnostic || 'CodeBuddy 执行未完成（未收到完成帧）';
    throw new Error(detail);
  }
  context.resumeSupport?.(true, 'stream-json');
  return result?.result || output;
}

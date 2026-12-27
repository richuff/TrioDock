import { worker } from '../process.mjs';
import { agyDenyRule, runAntigravityAcp } from './antigravity-acp.mjs';
import { appendStreamSegment, readAntigravityTurnCost } from './stream-text.mjs';
const maxResult = 120000;
export async function runAntigravity(file, job, context, mcp) {
  if (job.write || job.resumeTransport === 'acp' || (!job.resumeSessionId && mcp)) return runAntigravityAcp(file, job, context, mcp);
  let result;
  let output = '';
  let lastResponseStep = null;
  let blocked = false;
  let ruleNotice = false;
  const noteReadOnly = text => {
    if (ruleNotice || !agyDenyRule.test(text)) return;
    ruleNotice = true;
    context.permissionNotice?.('本轮是只读任务。若需要运行命令或修改文件，请为下一条消息选择执行权限。');
  };
  const settings = JSON.stringify({
    allowNonWorkspaceAccess: false,
    toolPermission: 'request-review',
    permissions: { deny: ['write_file(*)', 'command(*)', 'execute_url(*)', 'mcp(*)'] },
  });
  const process = (context.launch || worker)(file, [
    '--input-format', 'stream-json', '--output-format', 'stream-json', '--mode', 'plan',
    ...(job.modelId ? ['--model', job.modelId] : []), ...(job.effort ? ['--effort', job.effort] : []),
    ...(job.resumeSessionId ? ['--conversation', job.resumeSessionId] : []),
    '--settings', settings, '--sandbox', '--print-timeout', '15m',
  ], {
    cwd: job.cwd,
    onMessage(message) {
      context.stream.antigravity(message);
      if (message.event === 'init') {
        context.session(message.init?.conversation_id || message.conversation_id);
        context.resumeSupport?.(true, 'stream-json');
      }
      if (message.event === 'step_update') {
        const step = message.step_update;
        if (!step || typeof step !== 'object') return;
        if (step.step_type === 'agent_response' && step.text_delta) {
          const stepKey = step.step_index ?? null;
          const needsBreak = lastResponseStep !== null && stepKey !== null && stepKey !== lastResponseStep;
          if (stepKey !== null) lastResponseStep = stepKey;
          output = appendStreamSegment(output, step.text_delta, needsBreak, maxResult);
          context.output(output);
        } else if (step.step_type === 'tool' && step.state === 'DONE') {
          const detail = step.tool_info?.output;
          noteReadOnly(typeof detail === 'string' ? detail : JSON.stringify(detail ?? ''));
          context.log('step', `${step.tool_name || 'tool'}${typeof detail === 'string' && detail ? `\n${detail}` : ''}`);
        }
      }
      if (message.event === 'result') {
        result = message.result;
        process.end();
        resultTimer ??= setTimeout(() => { void Promise.resolve(process.stop?.()).catch(() => {}); }, 3000);
      }
    },
    onDiagnostic(line) {
      noteReadOnly(line);
      if (/soft.denied|permission denied|requires approval|approval required/i.test(line)) blocked = true;
      context.log('diagnostic', line);
    },
  });
  let resultTimer = null;
  context.cancel(() => process.stop());
  const turnStartedAt = Date.now();
  try {
    try { process.send({ event: 'user', message: { content: `TrioDock 只读任务\n\n${job.prompt}` } }); } catch {}
    const info = await process.done;
    const succeeded = result?.status === 'SUCCESS' && !blocked;
    if ((!succeeded && info.code !== 0) || !succeeded) {
      throw new Error(result?.error || info.diagnostic || `Antigravity 提前退出（${result?.status || info.code || info.signal}）`);
    }
    context.session(result.conversation_id);
    context.resumeSupport?.(true, 'stream-json');
    if (result.conversation_id && context.cost && !globalThis.process.env.TRIODOCK_NATIVE_HISTORY_HOME) {
      const cost = await readAntigravityTurnCost(result.conversation_id, turnStartedAt).catch(() => null);
      if (cost) context.cost({ ...cost, durationMs: Date.now() - turnStartedAt });
    }
    return result.response || output;
  } finally {
    if (resultTimer) clearTimeout(resultTimer);
    try { process.end(); } catch {}
    await Promise.resolve(process.stop?.()).catch(() => {});
  }
}

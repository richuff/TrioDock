import { worker } from '../process.mjs';
import { appendStreamSegment, readAntigravityTurnCost } from './stream-text.mjs';
import { formatToolOutputText, mergeToolCallUpdate, resolveAcpApprovalDetails } from './acp-approval.mjs';

export const agyDenyRule = /(?:matches |blocked by |explicit )[^\r\n]{0,60}deny rule/i;
const agyDenyNotice = '该操作命中了 Antigravity 的拒绝规则。请检查执行器对应的命令或文件规则。';

export async function runAntigravityAcp(file, job, context, mcp) {
  const waiting = new Map();
  const tools = new Map();
  let sessionId;
  let nextId = 0;
  let output = '';
  let needsBreak = false;
  let userRejected = false;
  let closing = false;
  const maxResult = 120000;
  const fullAccess = job.write && job.policy?.access === 'full-access';
  let explicitDeny = false;
  function noteRule(text) {
    if (explicitDeny || !agyDenyRule.test(text)) return;
    explicitDeny = true;
    context.permissionNotice?.(agyDenyNotice);
  }
  const args = ['acp', '--include-default-customizations=false',
    ...(fullAccess ? ['--sandbox=false', '--dangerously-skip-permissions'] : ['--sandbox'])];
  const proc = (context.launch || worker)(file, args, {
    cwd: job.cwd, onDiagnostic: line => { noteRule(line); context.log('diagnostic', line); },
    onMessage({ id, method, params, result, error }) {
      if (!method) {
        const pending = waiting.get(id);
        if (pending) { waiting.delete(id); error ? pending.reject(new Error(error.message)) : pending.resolve(result); }
        return;
      }
      const reply = result => { try { proc.send({ jsonrpc: '2.0', id, result }); } catch {} };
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
          || (job.policy?.commands === 'deny' && kind === 'execute') || kind === 'switch_mode'
          || (kind === 'fetch' && (!job.write || job.policy?.network === 'deny'));
        if (closing || !allow || prohibited) return respond(false, false);
        context.approval({
          requestId: String(id),
          method,
          itemId: resolved.itemId,
          command: resolved.command,
          reason: resolved.reason,
          cwd: job.cwd,
        }, decision => respond(decision, true));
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
        context.stream.text('response', update.content.text);
        output = appendStreamSegment(output, update.content.text, needsBreak, maxResult);
        if (update.content.text) needsBreak = false;
        context.output(output);
      }
      if (['tool_call', 'tool_call_update'].includes(update.sessionUpdate)) {
        if (update.sessionUpdate === 'tool_call' && output) needsBreak = true;
        const key = update.toolCallId;
        const call = mergeToolCallUpdate(tools.get(key), update);
        tools.set(key, call);
        const detail = formatToolOutputText(call);
        noteRule(detail);
        context.stream.put('tool:' + key, { kind: 'tool', callId: key, name: call.title || call.name || 'tool',
          input: call.rawInput ?? null, output: { text: detail }, failed: call.status === 'failed' });
        context.log('step', call.title || call.name || 'tool');
        for (const part of (Array.isArray(update.content) ? update.content : [])) if (part.type === 'diff') {
          context.stream.put(key + ':' + part.path, { kind: 'diff', path: part.path, binary: false,
            change: part.oldText == null ? 'created' : 'edited', before: part.oldText ?? '', after: part.newText ?? '' });
        }
      }
    },
  });
  const exited = proc.done.then(info => { throw new Error(info.diagnostic || 'Antigravity ACP 已退出'); });
  exited.catch(() => {});
  function request(method, params, timeout = 30000) {
    const id = ++nextId;
    let timer;
    const response = new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      timer = setTimeout(() => reject(new Error('ACP 请求超时：' + method)), timeout);
      try {
        proc.send({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        reject(err);
      }
    });
    return Promise.race([response, exited]).finally(() => { clearTimeout(timer); waiting.delete(id); });
  }
  context.cancel(async () => {
    closing = true;
    if (sessionId) try { proc.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } }); } catch {}
    await proc.stop();
  });
  try {
    const init = await request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'TrioDock', version: '0.1.0' } });
    if (init.protocolVersion !== 1) throw new Error('不支持的 ACP 版本');
    const mcpServers = mcp ? [{ name: 'triodock', command: mcp.command, args: mcp.args,
      env: Object.entries(mcp.env || {}).map(([name, value]) => ({ name, value })) }] : [];
    if (job.resumeSessionId && !init.agentCapabilities?.loadSession) throw new Error('此 ACP 版本无法恢复指定会话');
    const session = job.resumeSessionId
      ? await request('session/load', { sessionId: job.resumeSessionId, cwd: job.cwd, mcpServers })
      : await request('session/new', { cwd: job.cwd, mcpServers });
    sessionId = job.resumeSessionId || session.sessionId;
    context.session(sessionId);
    context.resumeSupport?.(Boolean(init.agentCapabilities?.loadSession), 'acp');
    let mode = !job.write ? 'plan' : (fullAccess || job.policy?.review === 'auto') ? 'auto' : 'default';
    const modes = session.modes?.availableModes || [];
    const currentMode = session.modes?.currentModeId;
    const supports = id => currentMode?.toLowerCase() === id || modes.some(entry => entry.id.toLowerCase() === id);
    if (mode === 'auto' && !supports(mode)) {
      mode = supports('accept-edits') ? 'accept-edits' : (fullAccess && currentMode ? currentMode.toLowerCase() : 'default');
      if (!fullAccess) {
        context.permissionNotice?.(mode === 'accept-edits'
          ? '此 Antigravity 执行器未提供风险自动审批。本轮自动批准工作区编辑，其余操作按执行器规则审批。'
          : '此 Antigravity 执行器未提供自动审批，本轮使用「请求批准」。');
      }
    }
    const selected = modes.find(entry => entry.id.toLowerCase() === mode);
    if (selected && selected.id !== currentMode) await request('session/set_mode', { sessionId, modeId: selected.id });
    if (!fullAccess && !supports(mode)) {
      throw new Error('当前 ACP 执行器无法确认权限模式：' + mode);
    }
    if (job.modelId) {
      const option = session.configOptions?.find(option => option.category === 'model' || option.id === 'model');
      if (option) {
        if (option.currentValue !== job.modelId) await request('session/set_config_option', { sessionId, configId: option.id, value: job.modelId });
      } else if (session.models?.availableModels?.some(model => model.modelId === job.modelId)) {
        if (session.models.currentModelId !== job.modelId) await request('session/set_model', { sessionId, modelId: job.modelId });
      } else throw new Error('当前 Antigravity 会话不支持所选模型，请使用执行器默认模型。');
    }
    if (job.effort && job.effort !== 'none' && job.effort !== 'off') {
      const effortOpt = session.configOptions?.find(option => option.category === 'thought_level' || option.id === 'effort');
      if (effortOpt && effortOpt.currentValue !== job.effort && (!Array.isArray(effortOpt.options) || effortOpt.options.some(o => o.value === job.effort))) {
        await request('session/set_config_option', { sessionId, configId: effortOpt.id, value: job.effort });
      }
    }
    const turnStartedAt = Date.now();
    const done = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: job.prompt }] }, 1200000);
    if (done.stopReason !== 'end_turn' || userRejected) throw new Error(userRejected ? '工具请求被拒绝' : 'Antigravity：' + done.stopReason);
    if (sessionId && context.cost && !process.env.TRIODOCK_NATIVE_HISTORY_HOME) {
      const cost = await readAntigravityTurnCost(sessionId, turnStartedAt).catch(() => null);
      if (cost) context.cost({ ...cost, durationMs: Date.now() - turnStartedAt });
    }
    return output;
  } finally {
    closing = true;
    try { proc.end(); } catch {}
    let timer;
    try { await Promise.race([proc.done, new Promise(resolve => { timer = setTimeout(resolve, 1200); })]); }
    finally { clearTimeout(timer); await proc.stop(); }
  }
}

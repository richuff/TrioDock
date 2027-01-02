import { worker } from '../process.mjs';
import { appendStreamSegment } from './stream-text.mjs';
import { formatToolOutputText, mergeToolCallUpdate, resolveAcpApprovalDetails } from './acp-approval.mjs';

const maxResult = 120000;

export async function runOpenCode(file, job, context, mcp) {
  if (process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(file)) {
    throw new Error('请选择 OpenCode 原生可执行文件 opencode.exe（不支持直接启动脚本包装器）');
  }

  const waiting = new Map();
  const tools = new Map();
  let sessionId;
  let nextId = 0;
  let output = '';
  let needsBreak = false;
  let userRejected = false;
  let closing = false;
  const effectiveReview = job.review ?? job.policy?.review;
  const fullAccess = Boolean(job.write && job.policy?.access === 'full-access');
  const autoApprove = Boolean(job.write && (effectiveReview === 'auto' || fullAccess));

  const safeSend = payload => {
    try { proc.send(payload); } catch {}
  };

  const proc = (context.launch || worker)(file, ['acp'], {
    cwd: job.cwd,
    env: { ...globalThis.process.env },
    onDiagnostic: line => context.log('diagnostic', line),
    onMessage(message) {
      if (!message || typeof message !== 'object') return;
      const { id, method, params, result, error } = message;
      if (!method) {
        const pending = waiting.get(id);
        if (pending) {
          waiting.delete(id);
          if (error) pending.reject(new Error(error.message || JSON.stringify(error)));
          else pending.resolve(result);
        }
        return;
      }
      const reply = res => safeSend({ jsonrpc: '2.0', id, result: res });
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
        const prohibited = kind === 'switch_mode'
          || (!job.write && ['edit', 'delete', 'move', 'execute', 'fetch'].includes(kind))
          || (kind === 'execute' && job.policy?.commands === 'deny')
          || (kind === 'fetch' && (!job.write || job.policy?.network === 'deny'));
        if (closing || !allow || prohibited) return respond(false, false);
        if (autoApprove && kind !== 'delete') return respond(true, false);
        context.approval({
          requestId: String(id),
          method: 'opencode/' + (kind || 'tool'),
          itemId: resolved.itemId,
          command: resolved.command || 'tool',
          reason: resolved.reason,
          cwd: job.cwd,
        }, decision => respond(decision, true));
        return;
      }
      if (id !== undefined) {
        safeSend({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unsupported client method' } });
        return;
      }
      if (method !== 'session/update' || params?.sessionId !== sessionId) return;
      const update = params?.update;
      if (!update) return;
      if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text' && typeof update.content.text === 'string') {
        context.stream?.text?.('response', update.content.text);
        output = appendStreamSegment(output, update.content.text, needsBreak, maxResult);
        if (update.content.text) needsBreak = false;
        context.output(output);
      } else if (update.sessionUpdate === 'agent_thought_chunk' && update.content?.type === 'text' && typeof update.content.text === 'string') {
        context.stream?.opencode?.({ type: 'reasoning', sessionID: sessionId, part: { id: 'thought', text: update.content.text } });
      } else if (['tool_call', 'tool_call_update'].includes(update.sessionUpdate)) {
        if (update.sessionUpdate === 'tool_call' && output) needsBreak = true;
        const key = update.toolCallId || 'tool';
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
        context.log('step', call.title || call.name || 'tool');
        for (const part of (Array.isArray(update.content) ? update.content : [])) {
          if (part?.type === 'diff' && part.path) {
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
    },
  });

  const exited = proc.done.then(info => {
    throw new Error(info.diagnostic || 'OpenCode ACP 已退出');
  });
  exited.catch(() => {});

  function request(method, params, timeout = 30000) {
    const id = ++nextId;
    let timer;
    const response = new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      timer = setTimeout(() => reject(new Error('OpenCode ACP 请求超时：' + method)), timeout);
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

  context.cancel(async () => {
    closing = true;
    if (sessionId) safeSend({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
    await proc.stop();
  });

  try {
    const init = await request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'TrioDock', version: '0.1.0' },
    });
    if (init?.protocolVersion !== 1) throw new Error('不支持的 OpenCode ACP 版本');

    const mcpServers = mcp ? [{
      name: 'triodock',
      command: mcp.command,
      args: mcp.args,
      env: Object.entries(mcp.env || {}).map(([name, value]) => ({ name, value })),
    }] : [];

    if (job.resumeSessionId && !init.agentCapabilities?.loadSession) {
      throw new Error('此 OpenCode ACP 版本无法恢复指定会话，请新建对话或检查版本');
    }
    const canResume = Boolean(job.resumeSessionId && init.agentCapabilities?.loadSession);
    const session = canResume
      ? await request('session/load', { sessionId: job.resumeSessionId, cwd: job.cwd, mcpServers })
      : await request('session/new', { cwd: job.cwd, mcpServers });

    sessionId = canResume ? job.resumeSessionId : session.sessionId;
    context.session(sessionId);
    context.resumeSupport?.(Boolean(init.agentCapabilities?.loadSession), 'acp');

    const configOptions = Array.isArray(session?.configOptions) ? session.configOptions : [];
    const modeOpt = configOptions.find(opt => opt.id === 'mode' || opt.category === 'mode');
    const wantedMode = job.write ? 'build' : 'plan';
    if (!job.write && !modeOpt) {
      throw new Error('当前 OpenCode ACP 未提供模式切换选项，已拒绝在无法确认只读模式时继续执行。');
    }
    if (modeOpt && modeOpt.currentValue !== wantedMode) {
      await request('session/set_config_option', { sessionId, configId: modeOpt.id, value: wantedMode });
    }

    if (job.modelId) {
      const modelOpt = configOptions.find(opt => opt.id === 'model' || opt.category === 'model');
      if (modelOpt && modelOpt.currentValue !== job.modelId) {
        const supported = !Array.isArray(modelOpt.options) || modelOpt.options.some(o => o.value === job.modelId);
        if (!supported) throw new Error(`当前 OpenCode 会话不支持模型：${job.modelId}`);
        await request('session/set_config_option', { sessionId, configId: modelOpt.id, value: job.modelId });
      }
    }

    if (job.effort && job.effort !== 'none' && job.effort !== 'off') {
      const effortOpt = configOptions.find(opt => opt.id === 'effort' || opt.category === 'thought_level');
      if (effortOpt && effortOpt.currentValue !== job.effort) {
        const supported = !Array.isArray(effortOpt.options) || effortOpt.options.some(o => o.value === job.effort);
        if (supported) {
          await request('session/set_config_option', { sessionId, configId: effortOpt.id, value: job.effort });
        }
      }
    }

    const done = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: job.prompt }] }, 1200000);
    if (done?.stopReason !== 'end_turn' || userRejected) {
      throw new Error(userRejected ? '工具请求被用户拒绝' : 'OpenCode：' + (done?.stopReason || '未完成'));
    }
    return output;
  } finally {
    closing = true;
    try { proc.end(); } catch {}
    let timer;
    try {
      await Promise.race([proc.done, new Promise(resolve => { timer = setTimeout(resolve, 1200); })]);
    } finally {
      clearTimeout(timer);
      await proc.stop();
    }
  }
}

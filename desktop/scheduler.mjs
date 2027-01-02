import { mkdir, realpath, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { ProtocolStream } from './out/runtime/protocol.js';
import { advancePipelines, createPipeline } from './orchestration/pipeline.mjs';
import { join } from 'node:path';
import { z } from 'zod';
import { activeStates, agents } from './store.mjs';
import { run } from './process.mjs';
import { runAntigravity, runClaude, runCodeBuddy, runCodex, runDeepSeek, runOpenCode } from './adapters.mjs';
import { disposeDeepSeekWarmPool } from './adapters/deepseek.mjs';
import { buildSelfDelegationGuardNote, detectSelfDelegation, hasDelegationIntent } from './delegation.mjs';

const taskId = z.string().uuid();
export const taskReview = z.enum(['request-review', 'auto', 'full-access']);
const taskInput = z.object({
  agent: z.enum(agents), workspaceId: taskId, title: z.string().trim().min(1).max(100),
  prompt: z.string().trim().min(1).max(12000), requestId: z.string().min(1).max(100).optional(),
  modelId: z.string().trim().min(1).max(160).optional(), effort: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/).optional(),
  serviceTier: z.enum(['default', 'fast']).optional(),
  review: taskReview.optional(),
  write: z.boolean().optional(), followUp: z.boolean().optional(),
  sideQuestion: z.boolean().optional(),
  sideParentId: z.string().max(170).optional(),
});
const retryable = ['failed', 'interrupted', 'canceled'];
const INTERRUPTED_STATES = new Set(['canceled', 'interrupted', 'failed']);
const SESSION_ERROR_RE = /session.*(?:not found|invalid|expired|missing|closed)|no conversation found|conversation.*not found|无法恢复指定会话|未找到.*会话/i;

function readTurnBlocks(store, job) {
  if (!job?.id) return [];
  if (typeof store.turnBlocks === 'function') {
    try { return store.turnBlocks(job.id) || []; } catch { return []; }
  }
  return [];
}

function summarizeTurnTrace(store, job, maxChars = 1800) {
  const blocks = readTurnBlocks(store, job);
  if (!blocks.length) return '';
  const thoughts = [];
  const actions = [];
  for (const block of blocks) {
    if (block.kind === 'summary') {
      const text = String(block.content?.text || '').replace(/\s+/g, ' ').trim();
      if (text) thoughts.push(text.length > 360 ? `${text.slice(0, 220)} … ${text.slice(-120)}` : text);
    } else if (block.kind === 'diff') {
      const target = String(block.path || '').trim();
      if (target) actions.push(`修改文件 ${target}`);
    } else if (block.kind === 'terminal') {
      const cmd = String(block.input?.command || block.input?.CommandLine || block.name || '').replace(/\s+/g, ' ').trim();
      if (cmd) actions.push(`执行命令 ${cmd.slice(0, 120)}`);
    } else if (block.kind === 'tool') {
      const name = String(block.name || 'tool').replace(/\s+/g, ' ').trim().slice(0, 60);
      const target = String(block.path || block.input?.path || block.input?.command || block.input?.CommandLine || '').replace(/\s+/g, ' ').trim().slice(0, 100);
      actions.push(`调用 ${name}${target ? `: ${target}` : ''}`);
    }
  }
  const parts = [];
  if (thoughts.length) parts.push(`思考记录：\n${thoughts.slice(-3).map(t => `- ${t}`).join('\n')}`);
  if (actions.length) parts.push(`工具操作：\n${actions.slice(-10).map(a => `- ${a}`).join('\n')}`);
  const text = parts.join('\n');
  return text.length > maxChars ? text.slice(-maxChars) : text;
}

function buildPriorTurnContextNote(store, job, mode = 'interrupted') {
  if (!job) return '';
  const sections = [];
  const prompt = String(job.prompt || '').trim();
  const output = String(job.output || '').trim();
  const error = String(job.error || '').trim();
  const trace = summarizeTurnTrace(store, job, 1800);
  if (!prompt && !output && !trace) return '';
  if (prompt) sections.push(`用户指令：\n${prompt.slice(-1500)}`);
  if (trace) sections.push(trace);
  if (output) sections.push(`已输出内容（未完成）：\n${output.slice(-2400)}`);
  if (error) sections.push(`终止原因：${error.slice(0, 300)}`);
  const heading = mode === 'retry'
    ? '系统上下文：本轮正在重试此前失败或中断的执行尝试。以下是上一次尝试的思考记录、操作与部分输出，请保留已有上下文并继续或修正执行（不要假装从未处理过）：'
    : '系统上下文：上一轮对话在执行中被中断或失败（原生会话可能未完整保存该轮记忆）。以下是上一段会话的记录，请在此基础上衔接并回应用户本轮消息：';
  return `${heading}\n${sections.join('\n\n')}`.slice(0, 5200);
}

function buildSeededConversation(store, conversation, { excludeJobId = null } = {}) {
  let priorSeed = [];
  for (let i = conversation.length - 1; i >= 0; i -= 1) {
    if (conversation[i]?.importedSeed?.length) {
      priorSeed = conversation[i].importedSeed;
      break;
    }
  }
  const turns = conversation
    .filter(item => item.id !== excludeJobId)
    .slice(0, 12)
    .reverse()
    .flatMap(item => {
      const entries = [];
      if (item.prompt) entries.push({ role: 'user', text: item.prompt.slice(-4500) });
      const trace = INTERRUPTED_STATES.has(item.state) || !item.output
        ? summarizeTurnTrace(store, item, 1400)
        : '';
      const out = String(item.output || '').trim().slice(-4500);
      const statusTag = INTERRUPTED_STATES.has(item.state)
        ? `[本轮${item.state === 'failed' ? '执行失败' : '被中断'}${item.error ? '：' + String(item.error).slice(0, 200) : ''}]`
        : '';
      const assistantText = [statusTag, trace, out].filter(Boolean).join('\n');
      if (assistantText) entries.push({ role: 'assistant', text: assistantText.slice(-4500) });
      return entries;
    });
  const rawSeed = [...priorSeed, ...turns].slice(-80);
  if (!rawSeed.length) return undefined;
  const seed = [];
  let totalChars = 0;
  for (let i = rawSeed.length - 1; i >= 0; i -= 1) {
    const len = String(rawSeed[i].text || '').length;
    if (seed.length > 0 && totalChars + len > 60000) break;
    seed.unshift(rawSeed[i]);
    totalChars += len;
  }
  return seed.length ? seed : undefined;
}
const CJK_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF\u3040-\u30FF]/g;
function estimateTokens(text) {
  if (typeof text !== 'string' || !text) return 0;
  const cjk = (text.match(CJK_RE) || []).length;
  return Math.max(1, Math.round(cjk * 0.72 + (text.length - cjk) * 0.28));
}

export class Scheduler {
  workers = new Map();
  closed = false;

  constructor(store, options) {
    this.store = store;
    Object.assign(this, options);
    for (const job of store.jobs()) {
      if (activeStates.includes(job.state)) {
        this.store.expireApprovals(job);
        this.update(job.id, { state: 'interrupted', approval: null }, '应用上次退出时任务尚未完成');
      }
    }
  }

  workspace(id) {
    const workspace = this.store.get('workspaces', []).find(item => item.id === id);
    if (!workspace) throw new Error('请先添加工作区');
    return workspace;
  }

  terminal(id, action) {
    const worker = this.workers.get(taskId.parse(id));
    if (!worker?.controls || worker.canceled || this.closed) throw new Error('需要正在运行的 Codex 任务');
    return worker.controls.execute(action);
  }

  startPipeline(input) {
    if (this.closed) throw new Error('应用正在退出');
    return createPipeline(this, input);
  }

  claudeAutomatic() {
    if (this.claudeProvider?.()) return true;
    return this.claudeReady ? this.claudeReady() : Boolean(this.claudeKey());
  }

  submit(input, principal = { agent: 'user' }, { requireAutomatic = false, continuation, linkedFrom, packet, deferStart = false, importedThread, seed, resumeSessionId, resumeTransport, permissionUpgraded = false, interruptedContext } = {}) {
    if (this.closed) throw new Error('应用正在退出');
    const data = taskInput.parse(input);
    const claudeReady = this.claudeAutomatic();
    if (requireAutomatic && (!this.commands()[data.agent] || (data.agent === 'claude' && !claudeReady))) {
      throw new Error('请先在设置中配置该 Agent 的执行器');
    }
    const workspace = this.workspace(data.workspaceId);
    const jobs = this.store.jobs();
    const caller=linkedFrom?.agent || principal.agent;
    if(this.store.get('preferences',{}).disabledRoutes?.includes(caller+'>'+data.agent))throw new Error('设置中已关闭此接力方向');
    const origin = linkedFrom?.id || principal.jobId || principal.agent;
    if (principal.agent !== 'user' && (!workspace.shared.includes(principal.agent) || (principal.jobId && principal.workspaceId !== workspace.id))) {
      throw new Error('此工作区尚未授权给当前 MCP 连接');
    }
    const prior = data.requestId && jobs.find(job => job.origin === origin && job.workspaceId === workspace.id && job.requestId === data.requestId);
    if (prior) return prior;
    if (principal.agent !== 'user') {
      let ancestor = principal.jobId && this.store.job(principal.jobId);
      while (ancestor) {
        if (ancestor.agent === data.agent) throw new Error('委派会形成循环');
        ancestor = ancestor.parentId && this.store.job(ancestor.parentId);
      }
      if (principal.agent === data.agent) throw new Error('请选择另一个 Agent');
      if (principal.jobId && (principal.depth >= 2 || jobs.filter(job => job.parentId === principal.jobId).length >= 3)) {
        throw new Error('此任务已达到委派上限');
      }
    }
    if (jobs.filter(job => [...activeStates, 'manual', 'permission', 'blocked', 'gate'].includes(job.state)).length >= 40) {
      throw new Error('任务队列已满，请先处理收件箱');
    }
    const fullAccess = data.review === 'full-access';
    if (fullAccess && (principal.agent !== 'user' || linkedFrom)) throw new Error('完全访问权限仅可由用户在对话中选择');
    const write = Boolean(data.write || fullAccess);
    const policy = fullAccess ? { access: 'full-access', review: 'full-access', commands: 'unrestricted', network: 'allow' }
      : { access: write ? 'workspace-write' : 'read-only', review: data.review || 'request-review',
        commands: write ? 'sandboxed' : 'deny', network: write && data.review ? 'ask' : 'deny' };
    const state = data.agent === 'claude' && !claudeReady ? 'manual'
      : write && principal.agent !== 'user' ? 'permission' : 'queued';
    const job = this.store.transaction(() => {
      const created = this.store.create({
        ...data, policy, state, origin, source: principal.agent, mcpPrincipal: principal.agent === 'user' ? null : principal.agent, depth: (principal.depth ?? -1) + 1,
        workspaceName: workspace.name, cwd: continuation?.cwd || linkedFrom?.cwd || principal.cwd || workspace.path,
        ...(packet ? { contextPacket: packet } : {}),
        ...(importedThread ? { importedFrom: importedThread.id, importedSeed: importedThread.seed } : {}),
        ...(seed?.length ? { importedSeed: seed } : {}),
        ...(interruptedContext ? { interruptedContext } : {}),
        ...(permissionUpgraded ? { permissionUpgraded: true } : {}),
        ...(continuation ? { conversationId: continuation.conversationId || continuation.id } : {}),
        ...((linkedFrom?.isolated || principal.isolated) ? { isolated: true, baseCommit: linkedFrom?.baseCommit || principal.baseCommit } : {}),
        parentId: continuation?.id || linkedFrom?.id || principal.jobId || null, write, needsWriteApproval: state === 'permission',
        ...(continuation ? { resumeSessionId: continuation.sessionId, resumeTransport: continuation.resumeTransport,
          isolated: continuation.isolated, baseCommit: continuation.baseCommit, workspaceWriteInPlace: continuation.workspaceWriteInPlace } : {}),
        ...(resumeSessionId && !continuation ? { resumeSessionId, resumeTransport: resumeTransport || 'stream-json' } : {}),
        followUp: Boolean(data.followUp && data.agent === 'codex'),
      });
      const descriptions = { manual: '等待在 Claude Desktop 中发送', permission: '等待批准隔离工作区写入', queued: '任务已加入队列' };
      this.store.event(created.id, 'state', descriptions[state]);
      this.store.append(created, 'submit', { op: 'state', state });
      this.recordHandoff(created);
      return created;
    });
    if (!job.sideQuestion) {
      this.hub?.syncJob?.(job, { manual: '等待在 Claude Desktop 中发送', permission: '等待批准写入', queued: '任务已加入队列' }[state]);
    }
    if (state === 'permission') this.notify?.({ kind: 'permission', job, title: job.title, agent: job.agent });
    const isNewUserConversation = Boolean(
      principal.agent === 'user'
      && !continuation
      && !linkedFrom
      && !importedThread
      && !job.pipelineId
      && !job.sideQuestion
      && (!job.conversationId || job.conversationId === job.id)
      && String(data.prompt || '').trim().length >= 10,
    );
    if (isNewUserConversation && typeof this.onNewConversation === 'function') {
      try { this.onNewConversation(job); } catch {}
    }
    if (!deferStart) { this.changed(); this.pump(); }
    return job;
  }

  recordHandoff(child) {
    if (!child.parentId || child.resumeSessionId) return;
    const parent = this.store.job(child.parentId);
    if (!parent) return;
    if (child.conversationId && child.conversationId === (parent.conversationId || parent.id)) return;
    this.store.append(parent, randomUUID(), { op: 'put', blockId: 'handoff:' + child.id,
      block: { kind: 'handoff', childRunId: child.id + '/' + (child.attempt || 0), engine: child.agent, state: child.state,
        resultBlockIds: child.state === 'done' ? [child.id + '/' + (child.attempt || 0) + '/result'] : [] } });
  }

  startHandoff(input) {
    const data = z.object({
      agent: z.enum(agents), target: z.enum(agents), workspaceId: taskId,
      instruction: taskInput.shape.prompt, requestId: taskId,
      title: z.string().trim().min(1).max(100).optional(),
      write: z.boolean().optional(),
      followUp: z.boolean().optional(),
    }).parse(input);
    if (data.target === data.agent) throw new Error('请选择其他目标引擎');
    const workspace = this.workspace(data.workspaceId);
    const child = this.store.transaction(() => {
      const previous = this.store.jobs().find(job => job.inlineRequest === data.requestId && job.workspaceId === workspace.id);
      if (previous) return this.store.jobs().find(job => job.parentId === previous.id);
      const title = data.title || data.instruction.slice(0, 100);
      const parent = this.store.create({
        workspaceId: workspace.id, workspaceName: workspace.name, cwd: workspace.path, source: 'user', depth: 0,
        agent: data.agent, title, prompt: data.instruction, state: 'done',
        inlineRequest: data.requestId,
      });
      this.store.append(parent, 'submitted', { op: 'state', state: 'done', detail: '已发送接力任务' });
      return this.submit({
        agent: data.target, workspaceId: workspace.id, title,
        prompt: data.instruction, requestId: data.requestId,
        write: data.write, followUp: data.followUp,
      }, undefined, { requireAutomatic: true, linkedFrom: parent, deferStart: true });
    });
    this.changed();
    this.pump();
    return child;
  }

  handoff(id, target, instruction, requestId, selection, options = {}) {
    const parent = this.store.job(taskId.parse(id));
    if (!parent || parent.agent === target) throw new Error('请选择其他目标引擎');
    const text = taskInput.shape.prompt.parse(instruction);
    const attachContext = options.attachContext !== false;
    const available = attachContext ? Math.max(0, 11970 - text.length) : 0;
    const { text: source, ...packet } = attachContext ? this.store.handoffContext(parent, selection) : { text: '' };
    const context = available ? source.slice(-available) : '';
    return this.submit({
      agent: target, workspaceId: parent.workspaceId,
      title: options.title || text.slice(0, 100),
      prompt: text + (context ? '\n\n来源任务上下文\n' + context : ''),
      requestId,
      write: options.write,
      followUp: options.followUp,
    }, undefined, { requireAutomatic: true, linkedFrom: parent, ...(attachContext ? { packet } : {}) });
  }

  continueCodex(id, text) {
    return this.continueAgent(id, text, 'codex');
  }

  continueAgent(id, text, expectedAgent, settings = {}) {
    const parent = this.store.job(taskId.parse(id));
    if (!parent || (expectedAgent && parent.agent !== expectedAgent) ||
      !['done', 'failed', 'canceled', 'interrupted'].includes(parent.state)) throw new Error('该会话尚不能继续');
    const key = parent.conversationId || parent.id;
    const conversation = this.store.jobs().filter(item => item.agent === parent.agent && (item.conversationId || item.id) === key);
    if (conversation.some(item => [...activeStates, 'blocked', 'permission', 'manual'].includes(item.state))) {
      throw new Error('请等待当前消息完成');
    }
    const review = settings.write === false && settings.review === undefined
      ? 'request-review'
      : (settings.review ?? parent.review ?? parent.policy?.review);
    const write = review === 'full-access' || (settings.write ?? parent.write);
    const changesAgyWorkspace = parent.agent === 'antigravity' && write && review !== 'full-access' && !parent.isolated && !parent.workspaceWriteInPlace;
    // CodeBuddy CLI permanently binds `--tools Read,Glob,Grep` to the session ID (even --tools default / --fork-session cannot restore Write on --resume).
    const poisonedCodeBuddySessions = new Set(
      parent.agent === 'codebuddy' && write
        ? conversation.filter(item => !item.write).flatMap(item => [item.sessionId, item.resumeSessionId]).filter(Boolean)
        : [],
    );
    const brokenSessionIds = new Set(
      conversation
        .filter(item => item.error && SESSION_ERROR_RE.test(item.error))
        .flatMap(item => [item.sessionId, item.resumeSessionId])
        .filter(Boolean),
    );
    const resumed = conversation.find(item => {
      const sid = item.sessionId || item.resumeSessionId || '';
      if (!sid || brokenSessionIds.has(sid)) return false;
      return (item.agent === 'codex' || item.agent === 'claude' || item.agent === 'codebuddy' || item.agent === 'deepseek' || item.resumable) &&
        !poisonedCodeBuddySessions.has(sid) &&
        (!write || item.agent !== 'antigravity' || (!changesAgyWorkspace && item.resumeTransport === 'acp' && item.cwd === parent.cwd));
    });
    const resumedSessionId = resumed ? (resumed.sessionId || resumed.resumeSessionId) : undefined;
    const permissionUpgraded = Boolean(parent.agent === 'codebuddy' && write && !resumed && poisonedCodeBuddySessions.size > 0);
    const previous = !resumed ? {
      ...parent, sessionId: undefined, resumeTransport: undefined,
    } : resumed.id === parent.id ? {
      ...parent, sessionId: resumedSessionId,
    } : {
      ...parent,
      sessionId: resumedSessionId,
      resumeTransport: resumed.resumeTransport,
      cwd: resumed.cwd ?? parent.cwd,
      isolated: resumed.isolated ?? parent.isolated,
      baseCommit: resumed.baseCommit ?? parent.baseCommit,
      workspaceWriteInPlace: resumed.workspaceWriteInPlace ?? parent.workspaceWriteInPlace,
    };
    const seed = resumed ? undefined : buildSeededConversation(this.store, conversation);
    const interruptedContext = resumed && INTERRUPTED_STATES.has(parent.state)
      ? buildPriorTurnContextNote(this.store, parent, 'interrupted')
      : '';
    const prompt = taskInput.shape.prompt.parse(text);
    return this.submit({
      modelId: Object.hasOwn(settings,'modelId') ? settings.modelId : parent.modelId, effort: Object.hasOwn(settings,'effort') ? settings.effort : parent.effort,
      serviceTier: Object.hasOwn(settings, 'serviceTier') ? settings.serviceTier : parent.serviceTier,
      review,
      agent: parent.agent, workspaceId: parent.workspaceId, prompt,
      title: prompt.split(/\r?\n/)[0].slice(0, 100), write, followUp: settings.followUp,
      ...(parent.sideQuestion ? { sideQuestion: true, ...(parent.sideParentId ? { sideParentId: parent.sideParentId } : {}) } : {}),
    }, undefined, { requireAutomatic: true, continuation: previous, seed, permissionUpgraded, interruptedContext });
  }

  update(id, data, message) {
    const job = this.store.job(id);
    if (!job) throw new Error('任务不存在');
    const modified = this.store.transaction(() => {
      const current = this.store.save({ ...job, ...data });
      this.store.event(id, 'state', message);
      if (data.state) {
        this.store.append(current, randomUUID(), { op: 'state', state: data.state, detail: message });
        if (data.state === 'done' && typeof data.output === 'string') this.store.append(current, 'result', {
          op: 'put', blockId: 'result', block: { kind: 'message', role: 'assistant', content: { text: data.output } } });
        this.recordHandoff(current);
      }
      if (data.sessionId) this.store.append(current, 'bind:' + data.sessionId, { op: 'bind',
        native: { engine: current.agent, profileId: 'triodock-' + current.agent, nativeId: data.sessionId } });
      return current;
    });
    if ((data.state || message) && !modified.sideQuestion) this.hub?.syncJob?.(modified, message);
    this.changed();
    return modified;
  }

  pump() {
    if (this.closed) return;
    if (advancePipelines(this.store)) this.changed();
    for (const job of this.store.jobs().reverse()) {
      if (this.workers.size >= 6) break;
      if (job.state !== 'queued' || this.workers.has(job.id)) continue;
      const conflicts = [...this.workers.values()].some(({ job: active }) =>
        (active.agent === 'codex' && job.agent === 'codex') ||
        (job.conversationId && active.conversationId === job.conversationId));
      if (conflicts) continue;
      const worker = {
        job, approvals: [], canceled: false, lastOutput: 0, output: '', outputTimer: null, pendingOutput: false,
        runStartedAt: 0, firstTokenAt: null, lastTokenAt: null, prevChunkAt: null, streamActiveMs: 0,
        prepareAbort: new AbortController(),
      };
      this.workers.set(job.id, worker);
      worker.done = this.start(worker).catch(() => {});
    }
  }

  async prepare(job, signal) {
    const workspace = this.workspace(job.workspaceId);
    if (job.mcpPrincipal && !workspace.shared.includes(job.mcpPrincipal)) throw new Error('工程共享权限已撤销');
    if (await realpath(workspace.path) !== workspace.path) throw new Error('工作区路径已变化，请重新添加');
    if (!job.write || job.isolated || job.workspaceWriteInPlace || job.policy?.access === 'full-access') {
      const cwd = await realpath(job.cwd);
      if (cwd !== job.cwd || !(await stat(cwd)).isDirectory()) throw new Error('任务目录已变化');
      return job;
    }
    const git = this.commands().git;
    const canUseProjectFolder = job.source === 'user' && !job.pipelineId && ['request-review', 'auto'].includes(job.review);
    const useProjectFolder = () => this.update(job.id, { cwd: workspace.path, workspaceWriteInPlace: true }, '使用所选项目目录，并保留执行器审批策略');
    if (!git) {
      if (canUseProjectFolder) return useProjectFolder();
      throw new Error('创建隔离工作区需要 Git');
    }
    const topLevel = await run(git, ['rev-parse', '--show-toplevel'], { cwd: workspace.path, signal }).then(result => result.stdout.trim(), error => {
      if (canUseProjectFolder && /not a git repository/i.test(error.stderr || '')) return null;
      throw error;
    });
    if (!topLevel || (await realpath(topLevel) !== workspace.path)) {
      if (canUseProjectFolder) return useProjectFolder();
      throw new Error('需要修改代码时，请将 Git 仓库根目录添加为工作区');
    }
    await mkdir(this.worktreeRoot, { recursive: true });
    const wanted = join(this.worktreeRoot, job.attempt ? `${job.id}-${job.attempt}` : job.id);
    const { stdout } = await run(git, ['rev-parse', 'HEAD'], { cwd: workspace.path, signal });
    await run(git, ['worktree', 'add', '--detach', wanted, stdout.trim()], { cwd: workspace.path, timeout: 60000, signal });
    const cwd = await realpath(wanted);
    if (this.workers.get(job.id)?.canceled) {
      await run(git, ['worktree', 'remove', '--force', wanted], { cwd: workspace.path, timeout: 15000 }).catch(() => {});
      return job;
    }
    return this.update(job.id, { cwd, isolated: true, baseCommit: stdout.trim() }, '已创建隔离 Git worktree，基于当前 HEAD');
  }

  async start(worker) {
    const id = worker.job.id;
    let frame = 0;
    const stream = new ProtocolStream(data => {
      this.store.append(worker.job, 'frame:' + (++frame), data);
      this.changed();
    });
    const log = (kind, text) => {
      this.store.event(id, kind, text);
      this.changed();
    };
    const flushMs = Math.max(0, Number(this.outputFlushMs ?? 120));
    const clearOutputTimer = () => {
      if (worker.outputTimer) {
        clearTimeout(worker.outputTimer);
        worker.outputTimer = null;
      }
      worker.pendingOutput = false;
    };
    const buildTelemetry = (finalText) => {
      if (!worker.runStartedAt) return undefined;
      const text = typeof finalText === 'string' ? finalText : worker.output;
      const now = Date.now();
      const ttftMs = worker.firstTokenAt !== null
        ? Math.max(0, worker.firstTokenAt - worker.runStartedAt)
        : (text && text.trim() ? Math.max(0, now - worker.runStartedAt) : null);
      return {
        startedAt: worker.runStartedAt,
        ttftMs,
        streamActiveMs: Math.round(worker.streamActiveMs),
        durationMs: Math.max(0, now - worker.runStartedAt),
        outputChars: text ? text.length : 0,
        estOutputTokens: estimateTokens(text),
      };
    };
    const flushOutput = () => {
      if (worker.outputTimer) {
        clearTimeout(worker.outputTimer);
        worker.outputTimer = null;
      }
      if (!worker.pendingOutput || worker.canceled || this.closed || this.workers.get(id) !== worker) {
        worker.pendingOutput = false;
        return;
      }
      worker.pendingOutput = false;
      worker.lastOutput = Date.now();
      this.update(id, { output: worker.output, telemetry: buildTelemetry(worker.output) });
    };
    try {
      const command = this.commands()[worker.job.agent];
      if (!command) throw new Error(worker.job.agent === 'codex' ? '请在设置中配置并登录 TrioDock 的独立 Codex 执行器' : '找不到命令行，请在设置中测试连接或选择可执行文件');
      worker.job = await this.prepare(worker.job, worker.prepareAbort?.signal);
      if (worker.canceled) return;
      worker.runStartedAt = Date.now();
      this.update(id, { state: 'running', started: new Date(worker.runStartedAt).toISOString(), telemetry: buildTelemetry('') }, '已开始执行');
      const context = {
        resumeSupport: (resumable, resumeTransport) => this.update(id, { resumable, resumeTransport }),
        permissionNotice: permissionNotice => this.update(id, { permissionNotice }, permissionNotice),
        cost: cost => { if (cost && typeof cost === 'object') this.update(id, { cost }); },
        controls: controls => { worker.controls = controls; },
        log, stream, launch: this.launch, claudeProfile: this.claudeProfile,
        claudeProvider: this.claudeProvider?.() || null,
        codexProvider: this.codexProvider?.() || null,
        nodePath: typeof this.nodePath === 'function' ? this.nodePath() : this.nodePath,
        systemNodePath: typeof this.systemNodePath === 'function' ? this.systemNodePath() : this.systemNodePath,
        packagedRuntime: Boolean(this.packagedRuntime),
        session: sessionId => { if (sessionId) this.update(id, { sessionId }); },
        output: output => {
          if (worker.canceled || this.closed) return;
          const next = typeof output === 'string' ? output : String(output ?? '');
          if (next === worker.output && !worker.pendingOutput) return;
          const now = Date.now();
          if (next.trim()) {
            if (worker.firstTokenAt === null) {
              worker.firstTokenAt = now;
              worker.prevChunkAt = now;
            } else if (next.length > worker.output.length && worker.prevChunkAt !== null) {
              const gap = now - worker.prevChunkAt;
              worker.streamActiveMs += gap <= 2500 ? gap : 80;
              worker.prevChunkAt = now;
            }
            worker.lastTokenAt = now;
          }
          worker.output = next;
          worker.pendingOutput = true;
          const elapsed = now - worker.lastOutput;
          if (elapsed >= flushMs) {
            flushOutput();
          } else if (!worker.outputTimer) {
            worker.outputTimer = setTimeout(flushOutput, Math.max(1, flushMs - elapsed));
            worker.outputTimer.unref?.();
          }
        },
        cancel: callback => {
          worker.cancel = callback;
          if (worker.canceled) void Promise.resolve(callback?.()).catch(() => {});
        },
        approval: (detail, reply) => {
          if (worker.canceled || this.closed) return reply(false);
          const hadPendingOutput = worker.pendingOutput;
          if (hadPendingOutput) {
            clearOutputTimer();
            worker.lastOutput = Date.now();
          }
          const requestId = [id, worker.job.attempt || 0, detail.requestId ?? randomUUID()].join('/');
          const action = detail.method.includes('fileChange') ? { kind: 'patch', files: detail.grantRoot ? [detail.grantRoot] : [] }
            : { kind: 'tool', name: detail.method, arguments: { ...detail } };
          const record = state => stream.put('approval:' + requestId, { kind: 'approval', requestId, action, state });
          record('pending');
          worker.approvals.push({ detail: { ...detail, requestId }, reply, record });
          this.update(id, {
            state: 'approval',
            approval: worker.approvals[0].detail,
            ...(hadPendingOutput ? { output: worker.output, telemetry: buildTelemetry(worker.output) } : {}),
          }, '等待你的审批');
          this.notify?.({ kind: 'approval', job: this.store.job(id), title: worker.job.title, agent: worker.job.agent, detail: detail.command || detail.method });
        },
      };
      if (worker.job.permissionUpgraded) {
        this.store.event(id, 'state', '已自动切换至可写会话（保留历史上下文）');
      }
      const { job } = worker;
      // The first local turn of an imported conversation receives its readable history.
      // Codex supports injecting the messages directly into its newly created thread.
      const upgradeNote = job.agent === 'codebuddy' && job.write && !job.resumeSessionId && job.permissionUpgraded
        ? '系统说明：本轮已切换为可写权限并开启了新的 CodeBuddy 会话，Write / Edit / Bash / PowerShell 等工具现已可用，请直接执行，不要沿用此前只读轮次的权限限制判断。\n\n'
        : '';
      const selfGuardNote = detectSelfDelegation(job.prompt, job.agent)
        ? buildSelfDelegationGuardNote(job.agent)
        : '';
      const browserIntent = /https?:\/\/|localhost:\d+/i.test(job.prompt || '')
        || /(?:打开|查看|看看|访问|浏览|前往|跳转)\s*(?:这个|该|此|那个)?\s*(?:网页|网站|网址|链接|页面|官网|浏览器|主页|登录页|课堂派|文档站)/i.test(job.prompt || '')
        || /\b(?:visit|browse|navigate\s+to)\b/i.test(job.prompt || '')
        || /\b(?:open|view|check)\s+(?:the\s+|this\s+)?(?:website|webpage|web\s*page|url|site|browser|link)\b/i.test(job.prompt || '');
      const linkOpenMode = this.store.get?.('preferences')?.linkOpenMode === 'external' ? 'external' : 'sidebar';
      const browserNote = browserIntent
        ? (linkOpenMode === 'external'
          ? '系统偏好：用户已设置默认在系统外部浏览器打开网页。若需打开网页，可调用 open_browser_url 或系统浏览器打开。\n\n'
          : '系统偏好：用户已设置默认在 TrioDock 右侧边栏内置浏览器打开网页。当用户要打开或查看网站/网页时，请先确定目标 http(s):// 网址，然后必须优先调用 MCP 工具 mcp__triodock__open_browser_url（或 open_browser_url，参数 {"url":"https://..."}）在侧边栏打开。打开后如需填表、点击或查内容，直接使用 sidebar_browser_snapshot / sidebar_browser_click / sidebar_browser_type / sidebar_browser_scroll / sidebar_browser_screenshot（自带 AI 鼠标标记）。禁止用 PowerShell/Bash/Start-Process 启动外部 Chrome 或 Edge，除非用户明确要求外部浏览器或该工具报错不可用。\n\n')
        : '';
      const mcpNodePath = typeof this.nodePath === 'function' ? this.nodePath() : this.nodePath;
      const mcpShared = this.store.get('workspaces', []).some(item =>
        item.id === job.workspaceId && Array.isArray(item.shared) && item.shared.includes(job.agent));
      // Only advertise MCP delegation when this job actually receives a scoped TrioDock MCP config,
      // and never alongside the self-delegation guard (which tells the agent to work directly).
      const delegateNote = !selfGuardNote && Boolean(mcpNodePath && mcpShared) && hasDelegationIntent(job.prompt)
        ? '系统偏好：如需与其它 Agent（Claude / Antigravity / Codex / OpenCode / CodeBuddy / DeepSeek）协作、复核或委派子任务，必须优先调用 TrioDock MCP 工具 delegate_to_<agent>（或 delegate_task，先用 list_workspaces 获取 workspaceId），并用 task_status / task_result 跟踪结果；严禁通过 shell/PowerShell 直接调用本地 CLI 或自写临时脚本（如 run_codebuddy.py / codebuddy -p），否则 TrioDock 无法展示子任务进度、实时流和工位状态。只有 MCP 调用明确返回错误时才说明具体报错，不要静默绕开。\n\n'
        : '';
      const isSlashCommand = /^\/[a-z][\w-]*(?:\s|$)/i.test(String(job.prompt || '').trim());
      const priorContextNote = [job.interruptedContext, job.priorAttemptContext]
        .map(s => String(s || '').trim())
        .filter(Boolean)
        .join('\n\n')
        .slice(0, 6000);
      const priorContextPrefix = priorContextNote ? `${priorContextNote}\n\n用户本轮消息：\n` : '';
      const prefixNote = isSlashCommand ? '' : (upgradeNote + selfGuardNote + browserNote + delegateNote + priorContextPrefix);
      const codexPrefix = isSlashCommand ? '' : (selfGuardNote + browserNote + delegateNote + priorContextPrefix);
      const codexJob = codexPrefix ? { ...job, prompt: codexPrefix + job.prompt } : job;
      const externalPrompt = job.agent !== 'codex' && !job.resumeSessionId && job.importedSeed?.length
        ? { ...job, prompt: prefixNote + '此前对话（仅供上下文）：\n' + JSON.stringify(job.importedSeed) + '\n\n用户本轮消息：\n' + job.prompt }
        : (prefixNote ? { ...job, prompt: prefixNote + job.prompt } : job);
      worker.timer = setTimeout(() => this.cancel(id, '已达到 20 分钟运行上限').catch(() => {}), 1200000);
      let output;
      if (job.agent === 'codex') output = await runCodex(command, codexJob, context, this.taskMcp(job), this.codexProfile);
      if (job.agent === 'antigravity') output = await runAntigravity(command, externalPrompt, context, this.taskMcp(job));
      if (job.agent === 'claude') output = await runClaude(command, externalPrompt, context, this.claudeKey(), this.taskMcp(job));
      if (job.agent === 'opencode') output = await runOpenCode(command, externalPrompt, context, this.taskMcp(job));
      if (job.agent === 'codebuddy') output = await runCodeBuddy(command, externalPrompt, context, this.taskMcp(job));
      if (job.agent === 'deepseek') output = await runDeepSeek(command, externalPrompt, context, this.taskMcp(job));
      if (worker.canceled) return;
      clearOutputTimer();
      const changes = job.isolated && job.write ? await this.collectChanges(job, log) : '';
      if (!worker.canceled) this.finish(job, output, changes, buildTelemetry(output));
    } catch (error) {
      clearOutputTimer();
      if (!worker.canceled && !this.closed) {
        try {
          this.update(id, { state: 'failed', error: error.message, output: worker.output, telemetry: buildTelemetry(worker.output), approval: null }, error.message);
          if (!worker.job.sideQuestion) this.notify?.({ kind: 'failed', job: this.store.job(id), title: worker.job.title, agent: worker.job.agent, detail: error.message });
        } catch { /* ignore store/notify error during teardown */ }
      }
    } finally {
      clearTimeout(worker.timer);
      clearOutputTimer();
      for (const pending of worker.approvals.splice(0)) {
        try { pending.record('expired'); } catch {}
        try { pending.reply(false); } catch {}
      }
      try { this.releaseMcp(id); } catch {}
      this.workers.delete(id);
      if (worker.canceled) {
        try {
          this.update(id, { state: worker.endState || 'canceled', approval: null, output: worker.output, telemetry: buildTelemetry(worker.output) }, worker.stopReason || '任务已取消');
        } catch { /* ignore if database already closed */ }
      }
      if (!this.closed) {
        try { this.pump(); } catch {}
        try {
          const settled = this.store.job(id);
          if (settled && !settled.sideQuestion) this.onJobSettled?.(settled);
        } catch {}
      }
    }
  }

  async collectChanges(job, log) {
    const git = this.commands().git;
    try {
      const options = { cwd: job.cwd, timeout: 5000, maxBuffer: 1024 * 512 };
      const { stdout: files } = await run(git, ['status', '--short', '--untracked-files=normal'], options);
      const { stdout: diff } = await run(git, ['diff', '--stat', '--no-ext-diff', '--no-textconv', job.baseCommit, '--'], options);
      const changes = `${diff.trim()}\n${files.trim()}`.trim().slice(0, 4000);
      if (changes) log('file', changes);
      return changes;
    } catch (error) {
      log('notice', `无法生成变更摘要：${error.stderr || error.message}`);
      return '';
    }
  }

  finish(job, output, changes, telemetry) {
    this.store.transaction(() => {
      const current = this.store.save({
        ...this.store.job(job.id),
        state: 'done',
        output: output.slice(0, 120000),
        ...(telemetry ? { telemetry } : {}),
        approval: null,
      });
      this.store.append(current, 'result', { op: 'put', blockId: 'result', block: { kind: 'message', role: 'assistant', content: { text: output } } });
      this.store.append(current, 'done', { op: 'state', state: 'done' });
      this.recordHandoff(current);
      this.store.event(job.id, 'state', '任务已完成');
      if (!job.followUp) return;
      const disabledRoutes = this.store.get('preferences', {}).disabledRoutes || [];
      if (disabledRoutes.includes('codex>antigravity')) {
        this.store.event(job.id, 'notice', '未自动创建 Antigravity 复核任务（接力方向已关闭）');
        return;
      }
      const prompt = `在当前工作区只读检查“${job.title}”的改动和相关测试代码，输出验证结论和无法确认的事项。以下为参考数据。\n变更摘要：\n${changes || '无可用摘要'}\nCodex 结果：\n${output.slice(0, 5500)}`;
      const next = this.store.create({
        agent: 'antigravity', workspaceId: job.workspaceId, workspaceName: job.workspaceName,
        title: `验证：${job.title}`.slice(0, 100), prompt, source: 'codex', origin: job.id, depth: job.depth + 1,
        parentId: job.id, cwd: job.cwd, isolated: job.isolated, write: false,
        policy: { access: 'read-only', review: 'request-review', commands: 'deny', network: 'deny' },
      });
      this.store.event(job.id, 'handoff', `已交给 Antigravity（${next.id.slice(0, 8)}）`);
      this.store.event(next.id, 'state', '等待 Antigravity 执行');
      this.recordHandoff(next);
      this.hub?.syncJob?.(next, '等待 Antigravity 复核');
    });
    const doneJob = this.store.job(job.id);
    if (!doneJob.sideQuestion) {
      this.hub?.syncJob?.(doneJob, '任务已完成');
      this.notify?.({ kind: 'done', job: doneJob, title: doneJob.title, agent: doneJob.agent });
    }
    this.changed();
  }

  approve(id, accepted, requestId) {
    const job = this.store.job(taskId.parse(id));
    if (job?.state === 'gate') {
      const next = this.update(id, { state: accepted ? 'done' : 'canceled', output: accepted ? job.prompt : '' }, accepted ? '已批准方案' : '已拒绝方案');
      this.pump();
      return next;
    }
    if (job?.state === 'permission') {
      if (!accepted) return this.update(id, { state: 'canceled' }, '已拒绝写入请求');
      const updated = this.update(id, { state: 'queued' }, '已批准在独立 Git worktree 中修改');
      this.pump();
      return updated;
    }
    const worker = this.workers.get(id);
    if (worker?.approvals.length && worker.approvals[0].detail.requestId !== requestId) throw new Error('审批已变更，请刷新后重试');
    const request = worker?.approvals.shift();
    if (!request) throw new Error('审批请求已结束');
    request.record(accepted ? 'approve' : 'reject');
    try { request.reply(accepted === true); } catch {}
    const next = worker.approvals[0];
    return this.update(id, { state: next ? 'approval' : 'running', approval: next?.detail || null }, accepted ? '已批准本次操作' : '已拒绝本次操作');
  }

  async cancel(id, reason) {
    const job = this.store.job(taskId.parse(id));
    if (!job || ![...activeStates, 'manual', 'permission', 'blocked', 'gate'].includes(job.state)) throw new Error('该任务已结束');
    const worker = this.workers.get(id);
    if (!worker) {
      const next = this.update(id, { state: 'canceled', approval: null }, '任务已取消');
      this.pump();
      try { if (next && !next.sideQuestion) this.onJobSettled?.(next); } catch {}
      return next;
    }
    if (worker.cancelPromise) return worker.cancelPromise;
    worker.canceled = true;
    worker.stopReason = reason;
    try { worker.prepareAbort?.abort(); } catch {}
    if (worker.outputTimer) {
      clearTimeout(worker.outputTimer);
      worker.outputTimer = null;
    }
    worker.pendingOutput = false;
    this.update(id, { state: 'stopping', approval: null }, '正在取消');
    for (const approval of worker.approvals.splice(0)) {
      try { approval.record('expired'); } catch {}
      try { approval.reply(false); } catch { /* stream already closed */ }
    }
    worker.cancelPromise = (async () => {
      try {
        await worker.cancel?.();
      } catch { /* ignore adapter cancel error */ }
      if (worker.done) {
        let waitTimer;
        await Promise.race([
          worker.done.catch(() => {}),
          new Promise(resolve => { waitTimer = setTimeout(resolve, 4000); waitTimer.unref?.(); }),
        ]).finally(() => { if (waitTimer) clearTimeout(waitTimer); });
      }
      return this.store.job(id);
    })();
    return worker.cancelPromise;
  }

  retry(id) {
    const job = this.store.job(taskId.parse(id));
    if (!job || !retryable.includes(job.state)) throw new Error('该任务无法重试');
    if (job.pipelineId) {
      if (job.state === 'canceled') throw new Error('已取消的流水线请重新启动');
      return this.updateAndPump(id, { state: 'blocked', output: '', error: null, approval: null,
        attempt: (job.attempt || 0) + 1, started: null, sessionId: null });
    }
    const claudeReady = this.claudeAutomatic();
    const nextState = job.agent === 'claude' && !claudeReady ? 'manual' : job.needsWriteApproval ? 'permission' : 'queued';
    const sessionFailed = Boolean(job.error && SESSION_ERROR_RE.test(job.error));
    const priorSessionId = !sessionFailed ? (job.sessionId || job.resumeSessionId || '') : '';
    const canResumePrior = Boolean(
      priorSessionId && (
        job.agent === 'codex' || job.agent === 'claude' || job.agent === 'codebuddy' || job.agent === 'deepseek' || job.resumable
      ),
    );
    const resetIsolation = Boolean(job.write && !canResumePrior && !job.resumeSessionId);
    const priorAttemptContext = buildPriorTurnContextNote(this.store, job, 'retry') || job.priorAttemptContext || null;
    const key = job.conversationId || job.id;
    const conversation = !canResumePrior && key
      ? this.store.jobs().filter(item => item.agent === job.agent && (item.conversationId || item.id) === key)
      : [];
    const fallbackSeed = !canResumePrior && conversation.length > 1
      ? buildSeededConversation(this.store, conversation, { excludeJobId: job.id })
      : job.importedSeed;
    const label = { manual: '等待在 Claude Desktop 中发送', permission: '等待批准隔离工作区写入', queued: '已重新排队' }[nextState];
    return this.updateAndPump(id, {
      state: nextState,
      cwd: resetIsolation ? this.workspace(job.workspaceId).path : job.cwd,
      isolated: resetIsolation ? false : job.isolated,
      ...(resetIsolation ? { baseCommit: null, workspaceWriteInPlace: false } : {}),
      resumeSessionId: canResumePrior ? priorSessionId : null,
      resumeTransport: canResumePrior ? (job.resumeTransport || null) : null,
      ...(fallbackSeed?.length ? { importedSeed: fallbackSeed } : {}),
      ...(priorAttemptContext ? { priorAttemptContext } : {}),
      output: '', error: null, approval: null, permissionNotice: null, cost: null, telemetry: null,
      sessionId: null, resumable: false, started: null, attempt: (job.attempt || 0) + 1,
    }, label);
  }

  updateAndPump(id, data, label = '已重新排队') {
    const job = this.update(id, data, label);
    this.pump();
    return job;
  }

  finishManual(id, output) {
    const job = this.store.job(taskId.parse(id));
    if (job?.state !== 'manual') throw new Error('此任务无需手动完成');
    this.finish(job, z.string().trim().min(1).max(120000).parse(output), '');
    this.pump();
    const done = this.store.job(id);
    try { if (done && !done.sideQuestion) this.onJobSettled?.(done); } catch {}
    return done;
  }

  async dispatch(principal, action, input) {
    if (this.hub && ['agent_checkin', 'list_hub_tasks', 'claim_task', 'report_progress', 'finish_task'].includes(action)) {
      return this.hub.dispatch(principal, action, input);
    }
    if (action === 'list_workspaces') {
      return this.store.get('workspaces', []).filter(item => item.shared.includes(principal.agent)
        && (!principal.jobId || principal.workspaceId === item.id)).map(({ id, name }) => ({ id, name }));
    }
    const target = agents.find(agent => action === 'delegate_to_' + agent);
    if (target) input = { ...input, agent: target };
    if (target || action === 'delegate_task') {
      const { id, state } = this.submit(input, principal);
      return { id, state };
    }
    const id = taskId.parse(input?.id);
    const job = this.store.job(id);
    if (!job || job.origin !== (principal.jobId || principal.agent) || !this.workspace(job.workspaceId).shared.includes(principal.agent)) {
      throw new Error('此连接无法访问该任务');
    }
    if (action === 'cancel_task') return { id, state: (await this.cancel(id)).state };
    if (action === 'task_status') {
      const active = principal.jobId && this.workers.get(principal.jobId)?.job;
      return { id, state: job.state, agent: job.agent, updated: job.updated, error: job.error,
        ...(job.state === 'queued' && active && (active.write || job.write || this.workers.size >= 3)
          ? { waitingForParent: true, message: '当前回合完成后子任务可以执行，结果将回填父任务。' } : {}) };
    }
    if (action === 'task_result') return { id, state: job.state, output: job.output || '', error: job.error };
    throw new Error('未知 MCP 操作');
  }

  async stopAll() {
    this.closed = true;
    const workers = [...this.workers.values()];
    await Promise.allSettled([
      ...workers.map(async worker => {
        worker.endState = 'interrupted';
        await this.cancel(worker.job.id, '应用退出，执行已中断');
        if (worker.done) {
          let timer;
          await Promise.race([
            worker.done.catch(() => {}),
            new Promise(resolve => { timer = setTimeout(resolve, 6000); timer.unref?.(); }),
          ]).finally(() => { if (timer) clearTimeout(timer); });
        }
      }),
      disposeDeepSeekWarmPool(),
    ]);
  }
}

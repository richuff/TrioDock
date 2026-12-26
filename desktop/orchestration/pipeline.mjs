import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { agents, activeStates } from '../store.mjs';

const key = z.string().trim().min(1).max(100);
const policy = z.object({
  access: z.enum(['read-only', 'workspace-write']), review: z.enum(['request-review', 'auto']),
  commands: z.enum(['deny', 'sandboxed']), network: z.literal('deny'),
}).strict();
const node = z.discriminatedUnion('kind', [
  z.object({ id: key, kind: z.literal('agent'), engine: z.enum(agents), instruction: z.string().trim().min(1).max(3000), policy }),
  z.object({ id: key, kind: z.literal('approval'), label: key }),
]);
const definition = z.object({
  id: key, version: z.number().int().positive(), nodes: z.array(node).min(1).max(24),
  edges: z.array(z.object({ from: key, to: key })).max(128),
});
const request = z.object({ workspaceId: z.string().uuid(), requestId: key, prompt: z.string().trim().min(1).max(8000), definition });
const readOnly = { access: 'read-only', review: 'request-review', commands: 'deny', network: 'deny' };
export const reviewPipeline = {
  id: 'design-build-review', version: 1,
  nodes: [
    { id: 'plan', kind: 'agent', engine: 'claude', instruction: '整理需求、约束和实施方案。', policy: readOnly },
    { id: 'confirm', kind: 'approval', label: '确认 Claude 的实施方案' },
    { id: 'build', kind: 'agent', engine: 'codex', instruction: '根据已批准的方案实现功能并运行相关测试。', policy: { ...readOnly, access: 'workspace-write', commands: 'sandboxed' } },
    { id: 'review', kind: 'agent', engine: 'antigravity', instruction: '复核同一工作树的代码、测试和剩余问题。', policy: readOnly },
  ],
  edges: [{ from: 'plan', to: 'confirm' }, { from: 'confirm', to: 'build' }, { from: 'build', to: 'review' }],
};

export function orderNodes(graph) {
  const pending = new Map(graph.nodes.map(node => [node.id, node]));
  if (pending.size !== graph.nodes.length || !graph.nodes.some(node => node.kind === 'agent')) throw new Error('节点 ID 必须唯一，且至少需要一个 Agent');
  for (const { from, to } of graph.edges) if (!pending.has(from) || !pending.has(to)) throw new Error('连线指向不存在的节点');
  const ordered = [];
  while (pending.size) {
    const ready = [...pending.values()].filter(node => graph.edges.every(edge => edge.to !== node.id || !pending.has(edge.from)));
    if (!ready.length) throw new Error('工作流中存在循环');
    for (const node of ready) { pending.delete(node.id); ordered.push(node); }
  }
  return ordered;
}

export function saveDefinition(store, value) {
  const graph = definition.parse(value);
  orderNodes(graph);
  const body = JSON.stringify(graph);
  const previous = store.db.prepare('SELECT body FROM pipeline_definitions WHERE id=? AND version=?').get(graph.id,graph.version);
  if (previous && previous.body !== body) throw new Error('已保存的工作流版本不可修改，请增加版本号');
  store.db.prepare('INSERT OR IGNORE INTO pipeline_definitions VALUES (?,?,?)').run(graph.id,graph.version,body);
  return graph;
}

export function listDefinitions(store) {
  return store.db.prepare('SELECT body FROM pipeline_definitions ORDER BY id, version DESC').all().map(row=>JSON.parse(row.body));
}

export function createPipeline(scheduler, input) {
  if (!input.definition) {
    const {id,version} = z.object({id:key,version:z.number().int().positive()}).parse(input.template);
    const row = scheduler.store.db.prepare('SELECT body FROM pipeline_definitions WHERE id=? AND version=?').get(id,version);
    if (!row) throw new Error('工作流版本不存在');
    input = { ...input, definition: JSON.parse(row.body) };
  }
  const data = request.parse(input);
  const workspace = scheduler.workspace(data.workspaceId);
  const graph = data.definition;
  const { store } = scheduler;
  const previous = store.db.prepare('SELECT id,definition FROM pipeline_runs WHERE workspace=? AND request=?').get(workspace.id, data.requestId);
  const frozen = JSON.stringify({ graph, prompt: data.prompt });
  if (previous) {
    if (previous.definition !== frozen) throw new Error('同一请求编号的内容已更改');
    return { id: previous.id };
  }
  const nodes = orderNodes(graph);
  for (const node of nodes.filter(node => node.kind === 'agent')) {
    if (!scheduler.commands()[node.engine] || (node.engine === 'claude' && !scheduler.claudeAutomatic())) throw new Error('请先配置 ' + node.engine + ' 执行器');
    if (node.engine === 'claude' && (node.policy.access !== 'read-only' || node.policy.commands !== 'deny')) throw new Error('Claude 工作流目前支持只读模式');
    if (node.engine === 'codex' && node.policy.access === 'workspace-write' && node.policy.commands !== 'sandboxed') throw new Error('Codex 写入模式要求沙箱命令权限');
    if (node.engine === 'antigravity' && node.policy.access === 'read-only' && node.policy.commands !== 'deny') throw new Error('Antigravity 只读模式禁止命令');
  }
  const busy = store.jobs().filter(job => [...activeStates, 'manual', 'permission', 'blocked', 'gate'].includes(job.state));
  if (busy.length + nodes.length > 40) throw new Error('任务队列已满');
  const id = randomUUID();
  const jobs = new Map();
  store.transaction(() => {
    saveDefinition(store, graph);
    store.db.prepare('INSERT INTO pipeline_runs VALUES (?,?,?,?)').run(id, workspace.id, data.requestId, frozen);
    for (const node of nodes) {
      const parents = graph.edges.filter(edge => edge.to === node.id).map(edge => jobs.get(edge.from));
      const job = store.create({
        state: 'blocked', pipelineId: id, nodeId: node.id, gate: node.kind === 'approval',
        title: node.kind === 'approval' ? node.label : node.instruction.slice(0, 100),
        instruction: node.instruction || node.label, initialContext: data.prompt, dependencies: parents.map(parent => parent.id),
        agent: node.engine || parents[0]?.agent || nodes.find(entry => entry.engine).engine, source: 'user', depth: 0,
        parentId: parents[0]?.id || null, workspaceId: workspace.id, workspaceName: workspace.name, cwd: workspace.path,
        policy: node.policy, write: node.policy?.access === 'workspace-write',
      });
      jobs.set(node.id, job);
    }
  });
  scheduler.pump();
  scheduler.changed();
  return { id };
}

// Reconcile persisted dependencies after each worker completion and after restart.
export function advancePipelines(store) {
  const jobs = store.jobs().reverse();
  const byId = new Map(jobs.map(job => [job.id, job]));
  let changed = false;
  for (const job of jobs.filter(job => job.state === 'blocked')) {
    const parents = job.dependencies.map(id => byId.get(id));
    const rejected = parents.some(parent => parent?.state === 'canceled' || parent?.state === 'skipped');
    if (!rejected && !parents.every(parent => parent?.state === 'done')) continue;
    const trees = parents.filter(parent => parent?.isolated);
    const ambiguous = new Set(trees.map(parent => parent.cwd)).size > 1;
    const state = rejected ? 'skipped' : ambiguous ? 'failed' : job.gate ? 'gate' : 'queued';
    const inputs = parents.map(parent => parent?.output || '').filter(Boolean);
    const budget = Math.floor(8000 / Math.max(1, inputs.length));
    const summary = inputs.map(text => text.length > budget ? text.slice(0, budget) + '…（已截取）' : text).join('\n\n');
    const prompt = [job.instruction, job.initialContext, summary].filter(Boolean).join('\n\n');
    const tree = trees[0];
    const next = store.transaction(() => {
      const next = store.save({ ...job, state, prompt, ...(tree ? { cwd: tree.cwd, isolated: true, baseCommit: tree.baseCommit } : {}),
        ...(ambiguous ? { error: '上游产生多份工作树，请分别复核并合并后重新建流' } : {}) });
      store.append(next, 'prompt', { op: 'put', blockId: 'prompt', block: { kind: 'message', role: 'user', content: { text: prompt } } });
      store.append(next, 'ready', { op: 'state', state });
      store.event(next.id, 'state', ({ queued: '依赖已完成，等待执行', gate: '等待人工确认方案', skipped: '前序节点已取消', failed: next.error })[state]);
      return next;
    });
    byId.set(job.id, next);
    changed = true;
  }
  return changed;
}

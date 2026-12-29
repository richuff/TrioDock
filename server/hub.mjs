import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { extractEngineAlias } from '../desktop/delegation.mjs';

const agentClient = z.enum(['claude', 'antigravity', 'codex', 'opencode', 'codebuddy', 'custom', 'user']);
const agentStatus = z.enum(['working', 'idle', 'blocked', 'offline']);
const taskStatus = z.enum(['todo', 'in_progress', 'blocked', 'handoff', 'done', 'failed']);
const prioritySchema = z.enum(['low', 'normal', 'high']);

const checkinSchema = z.object({
  agentId: z.string().trim().min(1).max(120).optional(),
  client: agentClient.optional(),
  name: z.string().trim().min(1).max(80).optional(),
  role: z.string().trim().max(100).optional(),
  workspace: z.string().trim().max(400).optional(),
  status: agentStatus.optional(),
  currentAction: z.string().trim().max(300).optional(),
});

const listSchema = z.object({
  workspace: z.string().trim().max(400).optional(),
  status: taskStatus.optional(),
  includeDone: z.boolean().optional(),
}).optional();

const claimSchema = z.object({
  taskId: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(140).optional(),
  description: z.string().trim().max(4000).optional(),
  workspace: z.string().trim().max(400).optional(),
  priority: prioritySchema.optional(),
  targetFiles: z.array(z.string().trim().min(1).max(400)).max(40).optional(),
  agentId: z.string().trim().min(1).max(120).optional(),
  agentName: z.string().trim().max(80).optional(),
  currentAction: z.string().trim().max(300).optional(),
});

const reportSchema = z.object({
  taskId: z.string().uuid().optional(),
  agentId: z.string().trim().min(1).max(120).optional(),
  agentName: z.string().trim().max(80).optional(),
  action: z.string().trim().min(1).max(300),
  progress: z.number().int().min(0).max(100).optional(),
  detail: z.string().trim().max(4000).optional(),
  status: z.enum(['in_progress', 'blocked']).optional(),
  artifacts: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
});

const finishSchema = z.object({
  taskId: z.string().uuid(),
  agentId: z.string().trim().min(1).max(120).optional(),
  agentName: z.string().trim().max(80).optional(),
  status: z.enum(['done', 'blocked', 'failed', 'handoff']),
  summary: z.string().trim().min(1).max(4000),
  handoffTo: z.string().trim().max(80).optional(),
  artifacts: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
});

const createTaskUiSchema = z.object({
  title: z.string().trim().min(1).max(140),
  description: z.string().trim().max(4000).optional(),
  workspace: z.string().trim().max(400).optional(),
  priority: prioritySchema.optional(),
  handoffTo: z.string().trim().max(200).optional(),
  targetFiles: z.array(z.string().trim().min(1).max(400)).max(40).optional(),
  status: z.enum(['todo', 'in_progress', 'blocked', 'handoff', 'done', 'failed']).optional(),
});

const updateTaskUiSchema = z.object({
  taskId: z.string().uuid(),
  status: taskStatus.optional(),
  priority: prioritySchema.optional(),
  progress: z.number().int().min(0).max(100).optional(),
  handoffTo: z.string().trim().max(200).optional(),
  summary: z.string().trim().max(4000).optional(),
  currentAction: z.string().trim().max(300).optional(),
  title: z.string().trim().min(1).max(140).optional(),
});

const IDLE_AFTER_MS = 5 * 60_000;
const OFFLINE_AFTER_MS = 30 * 60_000;

export const HUB_ACTIONS = new Set([
  'agent_checkin',
  'list_hub_tasks',
  'claim_task',
  'report_progress',
  'finish_task',
]);

function normalizeFilePath(value) {
  return String(value || '').replaceAll('\\', '/').trim().toLowerCase();
}

function parseJsonArray(text) {
  try {
    const parsed = JSON.parse(text || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObject(text) {
  try {
    const parsed = JSON.parse(text || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function formatAgent(row, now = Date.now()) {
  const ageMs = Math.max(0, now - Date.parse(row.last_seen_at || 0));
  let effectiveStatus = row.status;
  let stale = false;
  if (row.status !== 'offline') {
    if (ageMs > OFFLINE_AFTER_MS) {
      effectiveStatus = 'offline';
      stale = true;
    } else if (ageMs > IDLE_AFTER_MS && row.status === 'working') {
      effectiveStatus = 'idle';
      stale = true;
    }
  }
  return {
    id: row.id,
    client: row.client,
    name: row.name,
    role: row.role,
    workspace: row.workspace,
    status: effectiveStatus,
    reportedStatus: row.status,
    stale,
    currentTaskId: row.current_task_id || null,
    currentAction: row.current_action,
    lastSeenAt: row.last_seen_at,
    meta: parseJsonObject(row.meta),
  };
}

function formatTask(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    workspace: row.workspace,
    status: row.status,
    priority: row.priority,
    progress: row.progress,
    assigneeAgentId: row.assignee_agent_id || null,
    assigneeClient: row.assignee_client || null,
    assigneeName: row.assignee_name || null,
    handoffTo: row.handoff_to || null,
    targetFiles: parseJsonArray(row.target_files),
    artifacts: parseJsonArray(row.artifacts),
    summary: row.summary,
    currentAction: row.current_action,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function formatReport(row) {
  return {
    seq: row.seq,
    id: row.id,
    taskId: row.task_id || null,
    agentId: row.agent_id || null,
    client: row.client,
    agentName: row.agent_name,
    kind: row.kind,
    message: row.message,
    progress: row.progress,
    artifacts: parseJsonArray(row.artifacts),
    createdAt: row.created_at,
  };
}

const GENERIC_GOAL_TITLES = new Set([
  '继续',
  'continue',
  'retry',
  '重试',
  '好的',
  '收到',
  '请从上次中断处继续完成剩余步骤',
  '从上次中断处继续',
]);

export function normalizeGoalKey(text) {
  const cleaned = String(text || '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim();
  if (!cleaned || cleaned.length < 6) return '';
  if (GENERIC_GOAL_TITLES.has(cleaned) || GENERIC_GOAL_TITLES.has(String(text || '').trim().toLowerCase())) return '';
  return cleaned;
}

function mergeJsonLists(leftText, rightText) {
  const left = parseJsonArray(leftText);
  const right = parseJsonArray(rightText);
  return JSON.stringify([...new Set([...left, ...right].filter(Boolean))]);
}

function pickCanonicalTask(a, b) {
  const aDone = a.status === 'done' ? 1 : 0;
  const bDone = b.status === 'done' ? 1 : 0;
  if (aDone !== bDone) return aDone > bDone ? a : b;
  const progDiff = (Number(a.progress) || 0) - (Number(b.progress) || 0);
  if (progDiff !== 0) return progDiff > 0 ? a : b;
  return String(a.updated_at || '').localeCompare(String(b.updated_at || '')) >= 0 ? a : b;
}

export class ProgressHub {
  constructor(store, { changed = () => {} } = {}) {
    this.store = store;
    this.changed = changed;
    try {
      this.store.db.exec('CREATE INDEX IF NOT EXISTS idx_hub_tasks_status_updated ON hub_tasks(status, updated_at DESC)');
      this.deduplicateTasks({ silent: true });
    } catch { /* ignore on read-only test mocks */ }
  }

  deduplicateTasks({ silent = false } = {}) {
    const rows = this.store.db.prepare('SELECT * FROM hub_tasks ORDER BY updated_at DESC').all();
    const groups = new Map();
    for (const row of rows) {
      const key = normalizeGoalKey(row.title);
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    let merged = 0;
    this.store.transaction(() => {
      for (const list of groups.values()) {
        if (list.length < 2) continue;
        let canonical = list[0];
        for (let i = 1; i < list.length; i++) canonical = pickCanonicalTask(canonical, list[i]);
        let targetFiles = canonical.target_files;
        let artifacts = canonical.artifacts;
        let handoffTo = canonical.handoff_to || null;
        let summary = canonical.summary || '';
        let currentAction = canonical.current_action || '';
        let bestProgress = Number(canonical.progress) || 0;
        let earliestCreated = canonical.created_at || '';
        let latestUpdated = canonical.updated_at || '';
        for (const dup of list) {
          if (dup.id === canonical.id) continue;
          targetFiles = mergeJsonLists(targetFiles, dup.target_files);
          artifacts = mergeJsonLists(artifacts, dup.artifacts);
          if (!handoffTo && dup.handoff_to) handoffTo = dup.handoff_to;
          if ((dup.summary || '').length > summary.length) summary = dup.summary;
          if (!currentAction && dup.current_action) currentAction = dup.current_action;
          bestProgress = Math.max(bestProgress, Number(dup.progress) || 0);
          if (dup.created_at && (!earliestCreated || dup.created_at < earliestCreated)) earliestCreated = dup.created_at;
          if (dup.updated_at && (!latestUpdated || dup.updated_at > latestUpdated)) latestUpdated = dup.updated_at;
          this.store.db.prepare('UPDATE hub_reports SET task_id = ? WHERE task_id = ?').run(canonical.id, dup.id);
          this.store.db.prepare('UPDATE hub_agents SET current_task_id = ? WHERE current_task_id = ?').run(canonical.id, dup.id);
          this.store.db.prepare('DELETE FROM hub_tasks WHERE id = ?').run(dup.id);
          merged += 1;
        }
        this.store.db.prepare(`
          UPDATE hub_tasks
          SET target_files = ?, artifacts = ?, handoff_to = ?, summary = ?, current_action = ?,
              progress = ?, created_at = ?, updated_at = ?
          WHERE id = ?
        `).run(targetFiles, artifacts, handoffTo, summary, currentAction, bestProgress, earliestCreated, latestUpdated, canonical.id);
      }
    });
    if (merged > 0 && !silent) this.changed();
    return { merged };
  }

  resolveAgentId(principal, input) {
    if (input?.agentId) return input.agentId;
    if (principal?.jobId) return `${principal.agent}:job:${principal.jobId}`;
    return `${principal?.agent || 'custom'}:default`;
  }

  resolveAgentName(principal, input, existing) {
    if (input?.name || input?.agentName) return input.name || input.agentName;
    if (existing?.name) return existing.name;
    const labels = { claude: 'Claude', antigravity: 'Antigravity', codex: 'Codex', opencode: 'OpenCode', codebuddy: 'CodeBuddy', user: '用户', custom: 'Agent' };
    return labels[principal?.agent] || principal?.agent || 'Agent';
  }

  touchAgent({ id, client, name, role, workspace, status, currentTaskId, currentAction, meta }) {
    const now = new Date().toISOString();
    const existing = this.store.db.prepare('SELECT * FROM hub_agents WHERE id = ?').get(id);
    const next = {
      id,
      client: client || existing?.client || 'custom',
      name: name || existing?.name || id,
      role: role ?? existing?.role ?? '',
      workspace: workspace ?? existing?.workspace ?? '',
      status: status || existing?.status || 'working',
      current_task_id: currentTaskId !== undefined ? currentTaskId : (existing?.current_task_id || null),
      current_action: currentAction !== undefined ? currentAction : (existing?.current_action || ''),
      last_seen_at: now,
      meta: JSON.stringify(meta ?? parseJsonObject(existing?.meta)),
    };
    this.store.db.prepare(`
      INSERT INTO hub_agents (id, client, name, role, workspace, status, current_task_id, current_action, last_seen_at, meta)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        client = excluded.client,
        name = excluded.name,
        role = excluded.role,
        workspace = excluded.workspace,
        status = excluded.status,
        current_task_id = excluded.current_task_id,
        current_action = excluded.current_action,
        last_seen_at = excluded.last_seen_at,
        meta = excluded.meta
    `).run(next.id, next.client, next.name, next.role, next.workspace, next.status, next.current_task_id, next.current_action, next.last_seen_at, next.meta);
    return formatAgent(next);
  }

  addReport({ taskId = null, agentId = null, client = 'user', agentName = '', kind = 'progress', message, progress = null, artifacts = [] }) {
    const now = new Date().toISOString();
    const id = randomUUID();
    this.store.db.prepare(`
      INSERT INTO hub_reports (id, task_id, agent_id, client, agent_name, kind, message, progress, artifacts, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, taskId, agentId, client, agentName, kind, String(message).slice(0, 4000), progress, JSON.stringify(artifacts), now);
    const row = this.store.db.prepare('SELECT * FROM hub_reports WHERE id = ?').get(id);
    return formatReport(row);
  }

  findConflicts(taskId, workspace, targetFiles) {
    if (!targetFiles?.length) return [];
    const wanted = new Set(targetFiles.map(normalizeFilePath).filter(Boolean));
    if (!wanted.size) return [];
    const rows = this.store.db.prepare(`
      SELECT * FROM hub_tasks WHERE status IN ('in_progress', 'blocked') AND id != ?
    `).all(taskId || '');
    const wsKey = workspace ? normalizeFilePath(workspace).replace(/\/+$/, '') : '';
    const normRel = file => normalizeFilePath(file).replace(/^\.\//, '');
    const wantedNorm = new Set([...wanted].map(normRel));
    const conflicts = [];
    for (const row of rows) {
      const rowWs = row.workspace ? normalizeFilePath(row.workspace).replace(/\/+$/, '') : '';
      if (wsKey !== rowWs && (wsKey || rowWs)) continue;
      const otherFiles = parseJsonArray(row.target_files);
      const overlap = otherFiles.filter(file => wantedNorm.has(normRel(file)));
      if (overlap.length) {
        conflicts.push({
          taskId: row.id,
          title: row.title,
          assigneeName: row.assignee_name || row.assignee_client || '未知 Agent',
          files: overlap,
        });
      }
    }
    return conflicts;
  }

  checkin(principal = { agent: 'custom' }, input = {}) {
    const data = checkinSchema.parse(input);
    const id = this.resolveAgentId(principal, data);
    const existing = this.store.db.prepare('SELECT * FROM hub_agents WHERE id = ?').get(id);
    const client = data.client || principal.agent || existing?.client || 'custom';
    const name = this.resolveAgentName(principal, data, existing);
    const agent = this.store.transaction(() => {
      const saved = this.touchAgent({
        id,
        client,
        name,
        role: data.role,
        workspace: data.workspace,
        status: data.status || 'working',
        currentAction: data.currentAction,
      });
      this.addReport({
        agentId: id,
        client,
        agentName: name,
        kind: 'checkin',
        message: data.currentAction || `${name} 已上线${data.role ? `（${data.role}）` : ''}`,
      });
      return saved;
    });
    this.changed();
    return agent;
  }

  listTasks(input) {
    const data = listSchema.parse(input) || {};
    const where = [];
    const params = [];
    if (data.status) {
      where.push('status = ?');
      params.push(data.status);
    } else if (!data.includeDone) {
      where.push("status != 'done'");
    }
    if (data.workspace) {
      where.push('LOWER(workspace) LIKE ?');
      params.push(`%${data.workspace.toLowerCase()}%`);
    }
    const sql = `SELECT * FROM hub_tasks${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC LIMIT 200`;
    return this.store.db.prepare(sql).all(...params).map(formatTask);
  }

  claimTask(principal = { agent: 'custom' }, input = {}) {
    const data = claimSchema.parse(input);
    const agentId = this.resolveAgentId(principal, data);
    const existingAgent = this.store.db.prepare('SELECT * FROM hub_agents WHERE id = ?').get(agentId);
    const client = principal.agent || existingAgent?.client || 'custom';
    const agentName = this.resolveAgentName(principal, data, existingAgent);
    const now = new Date().toISOString();

    const result = this.store.transaction(() => {
      let task;
      if (data.taskId) {
        const row = this.store.db.prepare('SELECT * FROM hub_tasks WHERE id = ?').get(data.taskId);
        if (!row) throw new Error('任务不存在');
        if (row.assignee_agent_id && row.assignee_agent_id !== agentId) {
          this.store.db.prepare("UPDATE hub_agents SET current_task_id = NULL, status = CASE WHEN status = 'working' THEN 'idle' ELSE status END WHERE id = ? AND current_task_id = ?").run(row.assignee_agent_id, row.id);
        }
        const nextFiles = data.targetFiles?.length
          ? [...new Set([...parseJsonArray(row.target_files), ...data.targetFiles])]
          : parseJsonArray(row.target_files);
        const currentAction = data.currentAction || row.current_action || `由 ${agentName} 认领处理`;
        const nextProgress = row.status === 'done' ? 0 : row.progress;
        this.store.db.prepare(`
          UPDATE hub_tasks
          SET status = 'in_progress', progress = ?, assignee_agent_id = ?, assignee_client = ?, assignee_name = ?,
              target_files = ?, current_action = ?, handoff_to = NULL, updated_at = ?
          WHERE id = ?
        `).run(nextProgress, agentId, client, agentName, JSON.stringify(nextFiles), currentAction, now, row.id);
        task = formatTask(this.store.db.prepare('SELECT * FROM hub_tasks WHERE id = ?').get(row.id));
      } else {
        if (!data.title) throw new Error('新建任务需要提供 title');
        const id = randomUUID();
        const currentAction = data.currentAction || '开始执行任务';
        const targetFiles = data.targetFiles || [];
        this.store.db.prepare(`
          INSERT INTO hub_tasks (
            id, title, description, workspace, status, priority, progress,
            assignee_agent_id, assignee_client, assignee_name, handoff_to,
            target_files, artifacts, summary, current_action, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'in_progress', ?, 0, ?, ?, ?, NULL, ?, '[]', '', ?, ?, ?, ?)
        `).run(
          id,
          data.title,
          data.description || '',
          data.workspace || existingAgent?.workspace || '',
          data.priority || 'normal',
          agentId,
          client,
          agentName,
          JSON.stringify(targetFiles),
          currentAction,
          agentName,
          now,
          now,
        );
        task = formatTask(this.store.db.prepare('SELECT * FROM hub_tasks WHERE id = ?').get(id));
      }

      const conflicts = this.findConflicts(task.id, task.workspace, task.targetFiles);
      this.touchAgent({
        id: agentId,
        client,
        name: agentName,
        workspace: task.workspace || existingAgent?.workspace || '',
        status: 'working',
        currentTaskId: task.id,
        currentAction: task.currentAction || task.title,
      });
      this.addReport({
        taskId: task.id,
        agentId,
        client,
        agentName,
        kind: 'claim',
        message: `${agentName} 认领任务「${task.title}」${conflicts.length ? `（存在 ${conflicts.length} 项文件重叠提醒）` : ''}`,
        progress: task.progress,
      });
      return { task, conflicts };
    });

    this.changed();
    return result;
  }

  reportProgress(principal = { agent: 'custom' }, input = {}) {
    const data = reportSchema.parse(input);
    const agentId = this.resolveAgentId(principal, data);
    const existingAgent = this.store.db.prepare('SELECT * FROM hub_agents WHERE id = ?').get(agentId);
    const client = principal.agent || existingAgent?.client || 'custom';
    const agentName = this.resolveAgentName(principal, data, existingAgent);
    const now = new Date().toISOString();

    const result = this.store.transaction(() => {
      const targetTaskId = data.taskId || existingAgent?.current_task_id || null;
      let task = null;
      if (targetTaskId) {
        const row = this.store.db.prepare('SELECT * FROM hub_tasks WHERE id = ?').get(targetTaskId);
        if (!row) throw new Error('任务不存在');
        const nextProgress = row.status === 'done' ? row.progress : (data.progress ?? row.progress);
        const nextStatus = row.status === 'done' ? 'done' : (data.status || (row.status === 'todo' || row.status === 'handoff' ? 'in_progress' : row.status));
        const nextArtifacts = data.artifacts?.length
          ? [...new Set([...parseJsonArray(row.artifacts), ...data.artifacts])]
          : parseJsonArray(row.artifacts);
        this.store.db.prepare(`
          UPDATE hub_tasks
          SET status = ?, progress = ?, current_action = ?, artifacts = ?,
              assignee_agent_id = COALESCE(assignee_agent_id, ?),
              assignee_client = COALESCE(assignee_client, ?),
              assignee_name = COALESCE(assignee_name, ?),
              updated_at = ?
          WHERE id = ?
        `).run(nextStatus, nextProgress, data.action, JSON.stringify(nextArtifacts), agentId, client, agentName, now, row.id);
        task = formatTask(this.store.db.prepare('SELECT * FROM hub_tasks WHERE id = ?').get(row.id));
      }

      const agent = this.touchAgent({
        id: agentId,
        client,
        name: agentName,
        status: data.status === 'blocked' ? 'blocked' : 'working',
        currentTaskId: task?.id ?? existingAgent?.current_task_id ?? null,
        currentAction: data.action,
      });

      const report = this.addReport({
        taskId: task?.id || null,
        agentId,
        client,
        agentName,
        kind: data.status === 'blocked' ? 'blocked' : 'progress',
        message: data.detail ? `${data.action} — ${data.detail}` : data.action,
        progress: data.progress ?? task?.progress ?? null,
        artifacts: data.artifacts || [],
      });

      return { agent, task, report };
    });

    this.changed();
    return result;
  }

  finishTask(principal = { agent: 'custom' }, input = {}) {
    const data = finishSchema.parse(input);
    const agentId = this.resolveAgentId(principal, data);
    const existingAgent = this.store.db.prepare('SELECT * FROM hub_agents WHERE id = ?').get(agentId);
    const client = principal.agent || existingAgent?.client || 'custom';
    if (data.status === 'handoff' && data.handoffTo) {
      const targetEngine = extractEngineAlias(data.handoffTo);
      if (targetEngine && targetEngine === client) {
        throw new Error(`不能将任务交接给当前自身客户端（${client}），请选择其他 Agent`);
      }
    }
    const agentName = this.resolveAgentName(principal, data, existingAgent);
    const now = new Date().toISOString();

    const result = this.store.transaction(() => {
      const row = this.store.db.prepare('SELECT * FROM hub_tasks WHERE id = ?').get(data.taskId);
      if (!row) throw new Error('任务不存在');
      const nextProgress = data.status === 'done' ? 100 : row.progress;
      const nextArtifacts = data.artifacts?.length
        ? [...new Set([...parseJsonArray(row.artifacts), ...data.artifacts])]
        : parseJsonArray(row.artifacts);
      this.store.db.prepare(`
        UPDATE hub_tasks
        SET status = ?, progress = ?, summary = ?, handoff_to = ?, current_action = ?, artifacts = ?, updated_at = ?
        WHERE id = ?
      `).run(
        data.status,
        nextProgress,
        data.summary,
        data.status === 'handoff' ? (data.handoffTo || '任意可用 Agent') : null,
        data.summary.slice(0, 300),
        JSON.stringify(nextArtifacts),
        now,
        row.id,
      );
      const task = formatTask(this.store.db.prepare('SELECT * FROM hub_tasks WHERE id = ?').get(row.id));

      const ownsCurrent = !existingAgent?.current_task_id || existingAgent.current_task_id === task.id;
      const nextAgentStatus = data.status === 'blocked' ? 'blocked' : (ownsCurrent ? 'idle' : (existingAgent?.status || 'idle'));
      this.touchAgent({
        id: agentId,
        client,
        name: agentName,
        status: nextAgentStatus,
        currentTaskId: data.status === 'blocked' ? task.id : (ownsCurrent ? null : existingAgent.current_task_id),
        currentAction: data.status === 'done' ? `已完成：${task.title}` : data.summary.slice(0, 300),
      });
      if (row.assignee_agent_id && row.assignee_agent_id !== agentId && ['done', 'failed', 'handoff'].includes(data.status)) {
        this.store.db.prepare(`
          UPDATE hub_agents
          SET current_task_id = NULL,
              status = CASE WHEN status = 'working' THEN 'idle' ELSE status END
          WHERE id = ? AND current_task_id = ?
        `).run(row.assignee_agent_id, task.id);
      }

      const report = this.addReport({
        taskId: task.id,
        agentId,
        client,
        agentName,
        kind: data.status,
        message: data.status === 'handoff'
          ? `发起交接${task.handoffTo ? ` → ${task.handoffTo}` : ''}：${data.summary}`
          : data.summary,
        progress: nextProgress,
        artifacts: data.artifacts || [],
      });

      return { task, report };
    });

    this.changed();
    return result;
  }

  createTask(input) {
    const data = createTaskUiSchema.parse(input);
    const now = new Date().toISOString();
    const id = randomUUID();
    const task = this.store.transaction(() => {
      this.store.db.prepare(`
        INSERT INTO hub_tasks (
          id, title, description, workspace, status, priority, progress,
          assignee_agent_id, assignee_client, assignee_name, handoff_to,
          target_files, artifacts, summary, current_action, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?, ?, '[]', '', '', 'user', ?, ?)
      `).run(
        id,
        data.title,
        data.description || '',
        data.workspace || '',
        data.status || (data.handoffTo ? 'handoff' : 'todo'),
        data.priority || 'normal',
        data.handoffTo || null,
        JSON.stringify(data.targetFiles || []),
        now,
        now,
      );
      this.addReport({
        taskId: id,
        client: 'user',
        agentName: '工作台',
        kind: 'create',
        message: `新建任务「${data.title}」${data.handoffTo ? `（期望交接：${data.handoffTo}）` : ''}`,
      });
      return formatTask(this.store.db.prepare('SELECT * FROM hub_tasks WHERE id = ?').get(id));
    });
    this.changed();
    return task;
  }

  updateTask(input) {
    const data = updateTaskUiSchema.parse(input);
    const now = new Date().toISOString();
    const task = this.store.transaction(() => {
      const row = this.store.db.prepare('SELECT * FROM hub_tasks WHERE id = ?').get(data.taskId);
      if (!row) throw new Error('任务不存在');
      const nextStatus = data.status ?? row.status;
      const nextProgress = data.progress ?? (nextStatus === 'done' ? 100 : row.progress);
      const nextHandoff = data.handoffTo !== undefined ? (data.handoffTo || null) : row.handoff_to;
      const nextSummary = data.summary ?? row.summary;
      const nextAction = data.currentAction ?? row.current_action;
      this.store.db.prepare(`
        UPDATE hub_tasks
        SET title = ?, status = ?, priority = ?, progress = ?, handoff_to = ?, summary = ?, current_action = ?, updated_at = ?
        WHERE id = ?
      `).run(
        data.title ?? row.title,
        nextStatus,
        data.priority ?? row.priority,
        nextProgress,
        nextHandoff,
        nextSummary,
        nextAction,
        now,
        row.id,
      );
      if (['done', 'failed', 'handoff', 'todo'].includes(nextStatus)) {
        this.store.db.prepare(`
          UPDATE hub_agents
          SET current_task_id = NULL,
              status = CASE WHEN status = 'working' THEN 'idle' ELSE status END
          WHERE current_task_id = ?
        `).run(row.id);
      }
      const reportParts = [];
      if (data.summary && data.summary !== row.summary) reportParts.push(data.summary);
      else if (data.currentAction && data.currentAction !== row.current_action) reportParts.push(data.currentAction);
      else reportParts.push(`更新进度为 ${nextProgress}%`);
      if (data.handoffTo !== undefined && data.handoffTo !== (row.handoff_to || '')) {
        reportParts.push(nextHandoff ? `后续任务：${nextHandoff}` : '已清空后续任务');
      }
      this.addReport({
        taskId: row.id,
        client: 'user',
        agentName: '工作台',
        kind: nextStatus === 'done' ? 'done' : (data.handoffTo ? 'handoff' : 'progress'),
        message: reportParts.join(' · ').slice(0, 400),
        progress: nextProgress,
      });
      return formatTask(this.store.db.prepare('SELECT * FROM hub_tasks WHERE id = ?').get(row.id));
    });
    this.changed();
    return task;
  }

  deleteTask(taskId) {
    const id = z.string().uuid().parse(taskId);
    const changes = this.store.transaction(() => {
      const res = this.store.db.prepare('DELETE FROM hub_tasks WHERE id = ?').run(id).changes;
      if (res) {
        this.store.db.prepare('UPDATE hub_agents SET current_task_id = NULL WHERE current_task_id = ?').run(id);
        this.store.db.prepare('DELETE FROM hub_reports WHERE task_id = ?').run(id);
      }
      return res;
    });
    if (changes) this.changed();
    return { deleted: changes > 0 };
  }

  clearOfflineAgents() {
    const now = Date.now();
    const rows = this.store.db.prepare('SELECT * FROM hub_agents').all();
    let removed = 0;
    for (const row of rows) {
      const formatted = formatAgent(row, now);
      if (formatted.status === 'offline') {
        removed += this.store.db.prepare('DELETE FROM hub_agents WHERE id = ?').run(row.id).changes;
      }
    }
    if (removed) this.changed();
    return { removed };
  }

  syncJob(job, eventLabel) {
    if (!job?.id || !job?.agent) return;
    const validClients = new Set(['claude', 'antigravity', 'codex', 'opencode', 'codebuddy', 'custom', 'user']);
    const client = validClients.has(job.agent) ? job.agent : 'custom';
    const labels = { claude: 'Claude', antigravity: 'Antigravity', codex: 'Codex', opencode: 'OpenCode', codebuddy: 'CodeBuddy' };
    const agentId = `triodock:${client}`;
    const agentName = `TrioDock · ${labels[client] || client}`;
    const now = new Date().toISOString();
    const stateMap = {
      queued: { taskStatus: 'todo', agentStatus: 'idle', progress: 5, kind: 'claim', text: `已加入队列：「${job.title}」` },
      running: { taskStatus: 'in_progress', agentStatus: 'working', progress: 35, kind: 'progress', text: `开始执行：「${job.title}」` },
      approval: { taskStatus: 'blocked', agentStatus: 'blocked', progress: 50, kind: 'blocked', text: `等待审批：「${job.title}」` },
      permission: { taskStatus: 'blocked', agentStatus: 'blocked', progress: 50, kind: 'blocked', text: `等待写入授权：「${job.title}」` },
      gate: { taskStatus: 'blocked', agentStatus: 'blocked', progress: 50, kind: 'blocked', text: `等待人工确认：「${job.title}」` },
      manual: { taskStatus: 'handoff', agentStatus: 'idle', progress: 15, kind: 'handoff', text: `等待在外部窗口发送：「${job.title}」` },
      stopping: { taskStatus: 'in_progress', agentStatus: 'working', progress: 80, kind: 'progress', text: `正在停止：「${job.title}」` },
      done: { taskStatus: 'done', agentStatus: 'idle', progress: 100, kind: 'done', text: `已完成：「${job.title}」` },
      failed: { taskStatus: 'failed', agentStatus: 'idle', progress: 0, kind: 'failed', text: `执行失败：「${job.title}」` },
      interrupted: { taskStatus: 'failed', agentStatus: 'idle', progress: 0, kind: 'failed', text: `已中断：「${job.title}」` },
      canceled: { taskStatus: 'failed', agentStatus: 'idle', progress: 0, kind: 'failed', text: `已取消：「${job.title}」` },
    };
    const meta = stateMap[job.state] || { taskStatus: 'in_progress', agentStatus: 'working', progress: 35, kind: 'progress', text: `状态更新：${job.state}` };
    const summaryText = job.state === 'done'
      ? String(job.output || '').replace(/\s+/g, ' ').trim().slice(0, 260)
      : (job.error || eventLabel || '');
    const currentAction = meta.taskStatus === 'done'
      ? `已完成：${job.title}`.slice(0, 300)
      : String(eventLabel || job.title || '').slice(0, 300);

    try {
      this.store.transaction(() => {
        const safeTitle = String(job.title || '会话任务').slice(0, 140);
        const safeDesc = String(job.prompt || '').slice(0, 600);
        // Delegated child jobs (e.g. OpenCode -> delegate_to_codebuddy) attach to their parent task
        // instead of creating a duplicate top-level row in the Progress Board.
        let parentHubTask = null;
        if (job.source && job.source !== 'user') {
          const parentRef = job.parentId || (typeof job.origin === 'string' && job.origin !== 'user' ? job.origin : '');
          if (parentRef) {
            let cursor = parentRef;
            for (let depth = 0; depth < 6 && cursor; depth += 1) {
              const foundParent = this.store.db.prepare('SELECT id, status, progress, summary, current_action, handoff_to FROM hub_tasks WHERE id = ?').get(cursor);
              if (foundParent) { parentHubTask = foundParent; break; }
              const parentJob = typeof this.store.job === 'function' ? this.store.job(cursor) : null;
              cursor = parentJob?.parentId && parentJob.parentId !== cursor ? parentJob.parentId : '';
            }
          }
        }
        let existingTask = parentHubTask || this.store.db.prepare('SELECT id, status, progress, summary, current_action FROM hub_tasks WHERE id = ?').get(job.id);
        if (!existingTask) {
          const goalKey = normalizeGoalKey(safeTitle);
          if (goalKey) {
            const candidates = this.store.db.prepare('SELECT id, title, status, progress, summary, current_action FROM hub_tasks ORDER BY updated_at DESC LIMIT 120').all();
            existingTask = candidates.find(row => normalizeGoalKey(row.title) === goalKey) || null;
          }
        }
        const targetTaskId = existingTask ? existingTask.id : job.id;
        const isDelegatedChild = Boolean(parentHubTask);
        const existingAgent = this.store.db.prepare('SELECT id FROM hub_agents WHERE id = ?').get(agentId);
        // Derive agent status from all non-terminal jobs for this client so queuing/finishing one job never masks another active job.
        const siblingActive = (typeof this.store.activeJobs === 'function' ? this.store.activeJobs(job.agent) : this.store.jobs())
          .find(item => item.agent === job.agent && item.id !== job.id && ['running', 'stopping', 'approval', 'permission', 'gate'].includes(item.state));
        let effectiveAgentStatus = meta.agentStatus;
        let currentTaskId = (meta.agentStatus === 'working' || meta.agentStatus === 'blocked') ? targetTaskId : null;
        let effectiveAction = currentAction;
        if (meta.agentStatus === 'idle' && siblingActive) {
          effectiveAgentStatus = ['approval', 'permission', 'gate'].includes(siblingActive.state) ? 'blocked' : 'working';
          currentTaskId = siblingActive.id;
          effectiveAction = String(siblingActive.title || effectiveAction).slice(0, 300);
        }
        if (existingAgent) {
          this.store.db.prepare(`
            UPDATE hub_agents
            SET client = ?, name = ?, workspace = ?, status = ?, current_task_id = ?, current_action = ?, last_seen_at = ?
            WHERE id = ?
          `).run(client, agentName, job.cwd || '', effectiveAgentStatus, currentTaskId, effectiveAction, now, agentId);
        } else {
          this.store.db.prepare(`
            INSERT INTO hub_agents (id, client, name, role, workspace, status, current_task_id, current_action, meta, last_seen_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)
          `).run(agentId, client, agentName, '工作台内置会话', job.cwd || '', effectiveAgentStatus, currentTaskId, effectiveAction, now);
        }

        if (isDelegatedChild) {
          const activeStatesSet = new Set(['queued', 'running', 'stopping', 'approval', 'permission', 'gate']);
          const childActive = activeStatesSet.has(job.state);
          const childLabel = labels[client] || client;
          const allJobs = typeof this.store.jobs === 'function' ? this.store.jobs() : [];
          const activeSiblingLabels = new Set();
          if (childActive) activeSiblingLabels.add(childLabel);
          for (const item of allJobs) {
            if (item.id === job.id || !item.source || item.source === 'user') continue;
            if (!activeStatesSet.has(item.state)) continue;
            const belongsToParent = item.parentId === targetTaskId || item.origin === targetTaskId;
            if (belongsToParent) activeSiblingLabels.add(labels[item.agent] || item.agent);
          }
          const nextHandoff = activeSiblingLabels.size > 0 ? [...activeSiblingLabels].join(' / ') : null;
          const childAction = `协作（${childLabel}）：${meta.taskStatus === 'done' ? '已完成' : meta.taskStatus === 'failed' ? '已结束' : (eventLabel || '执行中')}「${safeTitle}」`.slice(0, 300);
          const nextCurrentAction = (!childActive && activeSiblingLabels.size > 0)
            ? `协作进行中（${nextHandoff}）`
            : childAction;
          this.store.db.prepare(`
            UPDATE hub_tasks
            SET handoff_to = ?, current_action = ?, updated_at = ?
            WHERE id = ?
          `).run(nextHandoff, nextCurrentAction, now, targetTaskId);
          const lastChildReport = this.store.db.prepare('SELECT message FROM hub_reports WHERE task_id = ? ORDER BY seq DESC LIMIT 1').get(targetTaskId);
          const isNoisyStreamTick = eventLabel === '流式输出更新';
          if (!isNoisyStreamTick && (!lastChildReport || lastChildReport.message !== childAction)) {
            this.addReport({
              taskId: targetTaskId,
              agentId,
              client,
              agentName,
              kind: meta.kind === 'done' ? 'progress' : meta.kind,
              message: childAction,
              progress: parentHubTask.progress,
            });
          }
          return;
        }

        const preserveDone = existingTask && existingTask.status === 'done' && meta.taskStatus === 'failed';
        const nextStatus = preserveDone ? 'done' : meta.taskStatus;
        const nextProgress = existingTask
          ? (meta.taskStatus === 'failed' ? existingTask.progress : (preserveDone ? existingTask.progress : Math.max(meta.progress, nextStatus === 'done' ? 100 : meta.progress)))
          : meta.progress;
        const nextSummary = preserveDone ? (existingTask.summary || summaryText) : summaryText;
        if (existingTask) {
          this.store.db.prepare(`
            UPDATE hub_tasks
            SET status = ?, progress = ?, assignee_agent_id = ?, assignee_client = ?, assignee_name = ?,
                summary = ?, current_action = ?, updated_at = ?
            WHERE id = ?
          `).run(
            nextStatus,
            nextProgress,
            agentId, client, agentName,
            nextSummary, currentAction, now,
            targetTaskId,
          );
        } else {
          this.store.db.prepare(`
            INSERT INTO hub_tasks (
              id, title, description, workspace, status, priority, progress,
              assignee_agent_id, assignee_client, assignee_name, handoff_to,
              target_files, artifacts, summary, current_action, created_by, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, 'normal', ?, ?, ?, ?, NULL, '[]', '[]', ?, ?, ?, ?, ?)
          `).run(
            targetTaskId, safeTitle, safeDesc, job.cwd || '', nextStatus, nextProgress,
            agentId, client, agentName,
            nextSummary, currentAction, client, job.created || now, now,
          );
        }

        // Always record a progress report when the task is new, status/progress changed, or a fresh action/summary arrived.
        const msg = summaryText && (meta.taskStatus === 'failed' || meta.taskStatus === 'blocked')
          ? `${meta.text} — ${summaryText.slice(0, 160)}`
          : (eventLabel && existingTask && existingTask.status === meta.taskStatus ? `${eventLabel}`.slice(0, 300) : meta.text);
        const lastReport = existingTask
          ? this.store.db.prepare('SELECT kind, message, progress FROM hub_reports WHERE task_id = ? ORDER BY seq DESC LIMIT 1').get(targetTaskId)
          : null;
        const isNoisyStreamTick = eventLabel === '流式输出更新';
        const shouldRecord = !existingTask
          || existingTask.status !== nextStatus
          || existingTask.progress !== nextProgress
          || (!isNoisyStreamTick && msg && (!lastReport || lastReport.message !== msg.slice(0, 400)));
        if (shouldRecord) {
          this.addReport({
            taskId: targetTaskId,
            agentId,
            client,
            agentName,
            kind: meta.kind,
            message: msg.slice(0, 400),
            progress: nextProgress,
          });
        }
      });
    } catch {
      // Never let Hub sync interrupt scheduler execution
    }
  }

  snapshot(workspaceFilter) {
    const now = Date.now();
    const wsKey = typeof workspaceFilter === 'string' && workspaceFilter.trim() ? workspaceFilter.trim().toLowerCase() : '';
    const likePattern = wsKey ? `%${wsKey}%` : null;
    const agentRows = likePattern
      ? this.store.db.prepare('SELECT * FROM hub_agents WHERE LOWER(workspace) LIKE ? ORDER BY last_seen_at DESC').all(likePattern)
      : this.store.db.prepare('SELECT * FROM hub_agents ORDER BY last_seen_at DESC').all();
    const agents = agentRows.map(row => formatAgent(row, now));
    const taskRows = likePattern
      ? this.store.db.prepare('SELECT * FROM hub_tasks WHERE LOWER(workspace) LIKE ? ORDER BY updated_at DESC LIMIT 300').all(likePattern)
      : this.store.db.prepare('SELECT * FROM hub_tasks ORDER BY updated_at DESC LIMIT 300').all();
    const tasks = taskRows.map(formatTask);
    const reportRows = likePattern
      ? this.store.db.prepare(`
          SELECT r.* FROM hub_reports r
          LEFT JOIN hub_tasks t ON r.task_id = t.id
          LEFT JOIN hub_agents a ON r.agent_id = a.id
          WHERE LOWER(COALESCE(t.workspace, '')) LIKE ? OR LOWER(COALESCE(a.workspace, '')) LIKE ?
          ORDER BY r.seq DESC LIMIT 200
        `).all(likePattern, likePattern)
      : this.store.db.prepare('SELECT * FROM hub_reports ORDER BY seq DESC LIMIT 200').all();
    const reports = reportRows.map(formatReport);
    return {
      agents,
      tasks,
      reports,
      stats: {
        onlineAgents: agents.filter(a => a.status !== 'offline').length,
        workingAgents: agents.filter(a => a.status === 'working').length,
        blockedAgents: agents.filter(a => a.status === 'blocked').length,
        activeTasks: tasks.filter(t => t.status === 'in_progress').length,
        blockedTasks: tasks.filter(t => t.status === 'blocked' || t.status === 'failed').length,
        handoffTasks: tasks.filter(t => t.status === 'handoff').length,
        todoTasks: tasks.filter(t => t.status === 'todo').length,
        doneTasks: tasks.filter(t => t.status === 'done').length,
      },
    };
  }

  dispatch(principal, action, input) {
    if (action === 'agent_checkin') return this.checkin(principal, input);
    if (action === 'list_hub_tasks') return { tasks: this.listTasks(input), agents: this.snapshot(input?.workspace).agents };
    if (action === 'claim_task') return this.claimTask(principal, input);
    if (action === 'report_progress') return this.reportProgress(principal, input);
    if (action === 'finish_task') return this.finishTask(principal, input);
    throw new Error('未知进度 Hub 操作');
  }
}

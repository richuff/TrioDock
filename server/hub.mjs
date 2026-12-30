import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { extractEngineAlias } from '../desktop/delegation.mjs';

const agentClient = z.enum(['claude', 'antigravity', 'codex', 'opencode', 'codebuddy', 'deepseek', 'custom', 'user']);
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
  progress: z.number().int().min(0).max(100).optional(),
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
  description: z.string().trim().max(4000).optional(),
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

function normalizeWorkspacePath(value) {
  return String(value || '').trim().replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

function matchesWorkspacePath(candidate, filter) {
  const f = normalizeWorkspacePath(filter);
  if (!f) return true;
  const c = normalizeWorkspacePath(candidate);
  if (!c) return false;
  if (f.includes('/') || f.includes(':')) {
    return c === f || c.startsWith(`${f}/`);
  }
  return c.split('/').includes(f);
}

function resolveTaskProgress({ status, progress, prevStatus = null, prevProgress = 0 }) {
  if (progress !== undefined && progress !== null) {
    return Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
  }
  if (status === 'done') return 100;
  if (prevStatus === 'done' && status !== 'done') return 0;
  if (status === 'todo') return 0;
  return Math.max(0, Math.min(99, Math.round(Number(prevProgress) || 0)));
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

const TRIVIAL_FOLLOWUP_RE = /^(?:继续|接着|再试试|重试|删了|删吧|好|好的|可以|行|嗯|是|不是|ok|okay|yes|no|done|确认|继续执行|你看看现在呢|现在呢|开始吧|提交|提交吧|推送|jix|jixu|jx|谢谢|thanks|thx|hi|hello|hey|yo|ping|pong|test|testing|helloworld|你好|您好|在吗|在么|哈喽|测试|测一下|试一下|试试|看看|哈哈)$/i;
const SLASH_COMMAND_RE = /^\/[a-z][\w-]*(?:\s.*)?$/i;
const SMOKE_TEST_PROMPT_RE = /^(?:(?:reply|respond|say|output|print)\s+(?:with\s+)?(?:only|just|exactly)\b|say\s+ok[.!]?$)/i;
const TASK_SIGNAL_RE = /[\\/]|https?:\/\/|```|\[(?:图片|附件)\s|\.[a-z]{2,4}\b/i;

function isSlashCommandText(text) {
  return SLASH_COMMAND_RE.test(String(text || '').trim());
}

export function isMeaninglessTaskText(text) {
  const raw = String(text || '').trim();
  if (!raw || isSlashCommandText(raw) || SMOKE_TEST_PROMPT_RE.test(raw)) return true;
  if (TASK_SIGNAL_RE.test(raw)) return false;
  const clean = raw.replace(/[\s\p{P}\p{S}]+/gu, '').trim();
  if (!clean) return true;
  if (/^\d+$/.test(clean) || /^(.)\1+$/.test(clean)) return true;
  if (TRIVIAL_FOLLOWUP_RE.test(clean)) return true;
  const hasCjk = /[\u4e00-\u9fff]/.test(clean);
  if (hasCjk) return clean.length < 4;
  return clean.length < 6;
}

export function extractPromptTaskTitle(prompt) {
  const cleaned = String(prompt || '')
    .replace(/\[图片\s[^\]]*\][\s\S]*?\[图片结束\]/g, ' ')
    .replace(/\[附件\s[^\]]*\][\s\S]*?\[附件结束\]/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ');
  const lines = cleaned
    .split(/\r?\n/)
    .map(l => l.replace(/^>\s*/, '').trim())
    .filter(Boolean);
  const first = lines[0] || '';
  return first.slice(0, 100);
}

function isMeaninglessJobForNewTask(job) {
  const promptText = String(job?.prompt || '').trim();
  const titleText = String(job?.title || '').trim();
  if (isSlashCommandText(promptText || titleText)) return true;
  if (SMOKE_TEST_PROMPT_RE.test(promptText) || SMOKE_TEST_PROMPT_RE.test(titleText)) return true;
  if (job?.importedFrom) {
    return isMeaninglessTaskText(promptText);
  }
  return isMeaninglessTaskText(promptText) && isMeaninglessTaskText(titleText);
}

function isGenericFollowUpTitle(title) {
  const raw = String(title || '').trim();
  if (!raw || isSlashCommandText(raw)) return true;
  const clean = raw.replace(/[\s。，！？,.!?;；:：]+/g, '').trim();
  return !clean || clean.length < 4 || TRIVIAL_FOLLOWUP_RE.test(clean);
}

export class ProgressHub {
  constructor(store, { changed = () => {}, getConversationTitle = null } = {}) {
    this.store = store;
    this.changed = changed;
    this.getConversationTitle = typeof getConversationTitle === 'function' ? getConversationTitle : null;
    try {
      this.store.db.exec('CREATE INDEX IF NOT EXISTS idx_hub_tasks_status_updated ON hub_tasks(status, updated_at DESC)');
      this.deduplicateTasks({ silent: true });
    } catch { /* ignore on read-only test mocks */ }
  }

  setTaskTitle(taskId, title) {
    const id = String(taskId || '').trim();
    const clean = String(title || '').trim().slice(0, 140);
    if (!id || !clean) return false;
    const row = this.store.db.prepare('SELECT id, title FROM hub_tasks WHERE id = ?').get(id);
    if (!row || row.title === clean) return false;
    this.store.db.prepare('UPDATE hub_tasks SET title = ?, updated_at = ? WHERE id = ?')
      .run(clean, new Date().toISOString(), id);
    this.changed();
    return true;
  }

  resolveParentHubTask(job) {
    if (!job?.source || job.source === 'user') return null;
    const parentRef = job.parentId || (typeof job.origin === 'string' && job.origin !== 'user' ? job.origin : '');
    if (!parentRef) return null;
    let cursor = parentRef;
    for (let depth = 0; depth < 6 && cursor; depth += 1) {
      const parentJob = typeof this.store.job === 'function' ? this.store.job(cursor) : null;
      const candidateIds = parentJob?.conversationId && parentJob.conversationId !== cursor
        ? [cursor, parentJob.conversationId]
        : [cursor];
      for (const cid of candidateIds) {
        const foundParent = this.store.db.prepare('SELECT id, title, status, progress, summary, current_action, handoff_to FROM hub_tasks WHERE id = ?').get(cid);
        if (foundParent) return foundParent;
      }
      cursor = parentJob?.parentId && parentJob.parentId !== cursor ? parentJob.parentId : '';
    }
    return null;
  }

  mergeTaskGroup(list, preferredCanonicalId = '', preferredTitle = '', { preferLatestState = false } = {}) {
    if (!list || list.length < 2) return 0;
    let canonical = (preferredCanonicalId && list.find(row => row.id === preferredCanonicalId)) || list[0];
    if (!preferredCanonicalId || canonical.id !== preferredCanonicalId) {
      for (let i = 0; i < list.length; i++) {
        if (preferLatestState) {
          if (i === 0) { canonical = list[0]; continue; }
          if (isGenericFollowUpTitle(canonical.title) && !isGenericFollowUpTitle(list[i].title)) {
            canonical = list[i];
          }
        } else if (list[i].id !== canonical.id) {
          canonical = pickCanonicalTask(canonical, list[i]);
        }
      }
    }
    const latestRow = [...list].sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))[0];
    let targetFiles = canonical.target_files;
    let artifacts = canonical.artifacts;
    let handoffTo = canonical.handoff_to || null;
    let summary = preferLatestState ? (latestRow.summary || canonical.summary || '') : (canonical.summary || '');
    let currentAction = preferLatestState ? (latestRow.current_action || canonical.current_action || '') : (canonical.current_action || '');
    let bestStatus = preferLatestState ? latestRow.status : canonical.status;
    let bestProgress = preferLatestState ? (Number(latestRow.progress) || 0) : (Number(canonical.progress) || 0);
    let bestTitle = preferredTitle
      || (!isGenericFollowUpTitle(canonical.title) ? canonical.title : '')
      || (list.find(row => !isGenericFollowUpTitle(row.title))?.title)
      || canonical.title;
    let earliestCreated = canonical.created_at || '';
    let latestUpdated = latestRow.updated_at || canonical.updated_at || '';
    let merged = 0;
    for (const dup of list) {
      if (dup.id === canonical.id) continue;
      targetFiles = mergeJsonLists(targetFiles, dup.target_files);
      artifacts = mergeJsonLists(artifacts, dup.artifacts);
      if (!handoffTo && dup.handoff_to) handoffTo = dup.handoff_to;
      if (!preferLatestState && (dup.summary || '').length > summary.length) summary = dup.summary;
      if (!currentAction && dup.current_action) currentAction = dup.current_action;
      if (!preferLatestState) bestProgress = Math.max(bestProgress, Number(dup.progress) || 0);
      if (dup.created_at && (!earliestCreated || dup.created_at < earliestCreated)) earliestCreated = dup.created_at;
      if (dup.updated_at && (!latestUpdated || dup.updated_at > latestUpdated)) latestUpdated = dup.updated_at;
      this.store.db.prepare('UPDATE hub_reports SET task_id = ? WHERE task_id = ?').run(canonical.id, dup.id);
      this.store.db.prepare('UPDATE hub_agents SET current_task_id = ? WHERE current_task_id = ?').run(canonical.id, dup.id);
      this.store.db.prepare('DELETE FROM hub_tasks WHERE id = ?').run(dup.id);
      merged += 1;
    }
    this.store.db.prepare(`
      UPDATE hub_tasks
      SET title = ?, status = ?, target_files = ?, artifacts = ?, handoff_to = ?, summary = ?, current_action = ?,
          progress = ?, created_at = ?, updated_at = ?
      WHERE id = ?
    `).run(
      String(bestTitle || canonical.title || '会话任务').slice(0, 140),
      bestStatus,
      targetFiles, artifacts, handoffTo, summary, currentAction,
      bestProgress, earliestCreated, latestUpdated,
      canonical.id,
    );
    return merged;
  }

  deduplicateTasks({ silent = false } = {}) {
    let merged = 0;
    this.store.transaction(() => {
      // Only collapse multi-turn follow-up rows from the same explicit conversationId.
      // Never auto-delete distinct tasks across projects solely because titles match.
      if (typeof this.store.job === 'function') {
        const allRows = this.store.db.prepare('SELECT * FROM hub_tasks ORDER BY created_at ASC, updated_at ASC').all();
        const byConv = new Map();
        for (const row of allRows) {
          const job = this.store.job(row.id);
          const convId = job?.conversationId || row.id;
          if (!byConv.has(convId)) byConv.set(convId, []);
          byConv.get(convId).push(row);
        }
        for (const [convId, list] of byConv) {
          if (list.length < 2) continue;
          const aiTitle = String(this.getConversationTitle?.(convId) || '').trim().slice(0, 140);
          merged += this.mergeTaskGroup(list, convId, aiTitle, { preferLatestState: true });
        }
      }
    });
    if (merged > 0 && !silent) this.changed();
    return { merged };
  }

  resolveAgentId(principal, input) {
    if (principal?.jobId) return `triodock:${principal.agent || 'custom'}`;
    if (input?.agentId) return input.agentId;
    return `${principal?.agent || 'custom'}:default`;
  }

  resolveAgentName(principal, input, existing) {
    if (existing?.id?.startsWith('triodock:') && existing?.name) return existing.name;
    if (input?.name || input?.agentName) return input.name || input.agentName;
    if (existing?.name) return existing.name;
    const labels = { claude: 'Claude', antigravity: 'Antigravity', codex: 'Codex', opencode: 'OpenCode', codebuddy: 'CodeBuddy', deepseek: 'DeepSeek', user: '用户', custom: 'Agent' };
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
    const sql = `SELECT * FROM hub_tasks${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC`;
    const rows = this.store.db.prepare(sql).all(...params);
    const filtered = data.workspace
      ? rows.filter(row => matchesWorkspacePath(row.workspace, data.workspace))
      : rows;
    return filtered.slice(0, 200).map(formatTask);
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
    const nextStatus = data.status || (data.handoffTo ? 'handoff' : 'todo');
    const nextProgress = resolveTaskProgress({ status: nextStatus, progress: data.progress });
    const task = this.store.transaction(() => {
      this.store.db.prepare(`
        INSERT INTO hub_tasks (
          id, title, description, workspace, status, priority, progress,
          assignee_agent_id, assignee_client, assignee_name, handoff_to,
          target_files, artifacts, summary, current_action, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, '[]', '', '', 'user', ?, ?)
      `).run(
        id,
        data.title,
        data.description || '',
        data.workspace || '',
        nextStatus,
        data.priority || 'normal',
        nextProgress,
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
        progress: nextProgress,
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
      const nextProgress = resolveTaskProgress({
        status: nextStatus,
        progress: data.progress,
        prevStatus: row.status,
        prevProgress: row.progress,
      });
      const nextHandoff = data.handoffTo !== undefined ? (data.handoffTo || null) : row.handoff_to;
      const nextSummary = data.summary ?? row.summary;
      const nextAction = data.currentAction ?? row.current_action;
      const nextTitle = data.title ?? row.title;
      const nextDesc = data.description !== undefined ? data.description : row.description;
      this.store.db.prepare(`
        UPDATE hub_tasks
        SET title = ?, description = ?, status = ?, priority = ?, progress = ?, handoff_to = ?, summary = ?, current_action = ?, updated_at = ?
        WHERE id = ?
      `).run(
        nextTitle,
        nextDesc,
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
      else if (data.title !== undefined && data.title !== row.title) reportParts.push(`更新目标：「${nextTitle}」`);
      else if (data.description !== undefined && data.description !== row.description) reportParts.push('更新目标说明');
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
    let backup = null;
    const changes = this.store.transaction(() => {
      const row = this.store.db.prepare('SELECT * FROM hub_tasks WHERE id = ?').get(id);
      if (!row) return 0;
      const reportRows = this.store.db.prepare('SELECT * FROM hub_reports WHERE task_id = ? ORDER BY seq ASC').all(id);
      backup = { task: row, reports: reportRows };
      const res = this.store.db.prepare('DELETE FROM hub_tasks WHERE id = ?').run(id).changes;
      if (res) {
        this.store.db.prepare('UPDATE hub_agents SET current_task_id = NULL WHERE current_task_id = ?').run(id);
        this.store.db.prepare('DELETE FROM hub_reports WHERE task_id = ?').run(id);
      }
      return res;
    });
    if (changes) this.changed();
    return { deleted: changes > 0, backup };
  }

  restoreTask(backup) {
    const task = backup?.task;
    if (!task?.id || !task?.title) throw new Error('无效的恢复数据');
    const reports = Array.isArray(backup?.reports) ? backup.reports : [];
    const restored = this.store.transaction(() => {
      this.store.db.prepare(`
        INSERT OR REPLACE INTO hub_tasks (
          id, title, description, workspace, status, priority, progress,
          assignee_agent_id, assignee_client, assignee_name, handoff_to,
          target_files, artifacts, summary, current_action, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        task.id, task.title, task.description || '', task.workspace || '', task.status || 'todo',
        task.priority || 'normal', Number(task.progress) || 0,
        task.assignee_agent_id || null, task.assignee_client || null, task.assignee_name || null,
        task.handoff_to || null, task.target_files || '[]', task.artifacts || '[]',
        task.summary || '', task.current_action || '', task.created_by || 'user',
        task.created_at || new Date().toISOString(), task.updated_at || new Date().toISOString(),
      );
      const insertReport = this.store.db.prepare(`
        INSERT OR IGNORE INTO hub_reports (id, task_id, agent_id, client, agent_name, kind, message, progress, artifacts, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of reports) {
        if (!r?.id) continue;
        insertReport.run(
          r.id, r.task_id || task.id, r.agent_id || null, r.client || 'custom',
          r.agent_name || '', r.kind || 'progress', r.message || '',
          r.progress ?? null, r.artifacts || '[]', r.created_at || new Date().toISOString(),
        );
      }
      return formatTask(this.store.db.prepare('SELECT * FROM hub_tasks WHERE id = ?').get(task.id));
    });
    this.changed();
    return restored;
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
    if (!job?.id || !job?.agent || job.sideQuestion) return;
    const validClients = new Set(['claude', 'antigravity', 'codex', 'opencode', 'codebuddy', 'deepseek', 'custom', 'user']);
    const client = validClients.has(job.agent) ? job.agent : 'custom';
    const labels = { claude: 'Claude', antigravity: 'Antigravity', codex: 'Codex', opencode: 'OpenCode', codebuddy: 'CodeBuddy', deepseek: 'DeepSeek' };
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
        const safeDesc = String(job.prompt || '').slice(0, 600);
        const promptFirstLine = extractPromptTaskTitle(safeDesc);
        const safeTitle = (job.importedFrom && promptFirstLine && !isMeaninglessTaskText(promptFirstLine))
          ? promptFirstLine.slice(0, 140)
          : String(job.title || promptFirstLine || '会话任务').slice(0, 140);
        const rootConvId = job.conversationId || job.id;
        const aiTitle = String(this.getConversationTitle?.(rootConvId) || '').trim().slice(0, 140);
        // Delegated child jobs (e.g. OpenCode -> delegate_to_codebuddy) attach to their parent task
        // instead of creating a duplicate top-level row in the Progress Board.
        const parentHubTask = this.resolveParentHubTask(job);
        let existingTask = parentHubTask
          || this.store.db.prepare('SELECT id, title, description, status, progress, summary, current_action FROM hub_tasks WHERE id = ?').get(rootConvId)
          || (rootConvId !== job.id
            ? this.store.db.prepare('SELECT id, title, description, status, progress, summary, current_action FROM hub_tasks WHERE id = ?').get(job.id)
            : null);
        const skipNewTask = !existingTask && isMeaninglessJobForNewTask(job);
        if (!existingTask && !skipNewTask && !isGenericFollowUpTitle(safeTitle)) {
          const goalKey = normalizeGoalKey(safeTitle);
          const jobWs = normalizeWorkspacePath(job.cwd || '');
          if (goalKey) {
            const candidates = this.store.db.prepare('SELECT id, title, description, workspace, status, progress, summary, current_action FROM hub_tasks ORDER BY updated_at DESC LIMIT 120').all();
            existingTask = candidates.find(row => (
              normalizeWorkspacePath(row.workspace) === jobWs
              && !isGenericFollowUpTitle(row.title)
              && normalizeGoalKey(row.title) === goalKey
            )) || null;
          }
        }
        const targetTaskId = existingTask ? existingTask.id : rootConvId;
        const isDelegatedChild = Boolean(parentHubTask);
        const isFollowUpTurn = Boolean(existingTask && !isDelegatedChild && job.id !== targetTaskId);
        const existingAgent = this.store.db.prepare('SELECT id FROM hub_agents WHERE id = ?').get(agentId);
        // Derive agent status from all non-terminal jobs for this client so queuing/finishing one job never masks another active job.
        const siblingActive = (typeof this.store.activeJobs === 'function' ? this.store.activeJobs(job.agent) : this.store.jobs())
          .find(item => item.agent === job.agent && item.id !== job.id && ['running', 'stopping', 'approval', 'permission', 'gate'].includes(item.state));
        let effectiveAgentStatus = meta.agentStatus;
        let currentTaskId = (!skipNewTask && (meta.agentStatus === 'working' || meta.agentStatus === 'blocked')) ? targetTaskId : null;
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

        // Never create a brand-new Progress Board task row for meaningless pings, test probes, or slash commands.
        if (skipNewTask) return;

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
            const itemParent = this.resolveParentHubTask(item);
            if (itemParent?.id === targetTaskId) activeSiblingLabels.add(labels[item.agent] || item.agent);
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

        const nextTitle = existingTask
          ? (!isGenericFollowUpTitle(existingTask.title)
            ? existingTask.title
            : (aiTitle || (!isGenericFollowUpTitle(safeTitle) ? safeTitle : existingTask.title)))
          : ((!job.importedFrom && aiTitle) || safeTitle);
        const nextDesc = existingTask
          ? (isGenericFollowUpTitle(existingTask.description) && !isGenericFollowUpTitle(safeDesc) ? safeDesc : existingTask.description)
          : (isSlashCommandText(safeDesc) ? '' : safeDesc);
        const preserveDone = existingTask && existingTask.status === 'done' && meta.taskStatus === 'failed';
        const nextStatus = preserveDone ? 'done' : meta.taskStatus;
        const nextProgress = existingTask
          ? (meta.taskStatus === 'failed'
            ? (!isFollowUpTurn && existingTask.progress <= 35 && !String(job.output || '').trim() ? 0 : existingTask.progress)
            : (preserveDone ? existingTask.progress : (isFollowUpTurn ? meta.progress : Math.max(meta.progress, nextStatus === 'done' ? 100 : meta.progress))))
          : meta.progress;
        const nextSummary = preserveDone ? (existingTask.summary || summaryText) : summaryText;
        const turnAction = isFollowUpTurn && meta.taskStatus === 'done'
          ? `本轮已完成：${safeTitle}`.slice(0, 300)
          : (isFollowUpTurn && eventLabel ? `${eventLabel}：${safeTitle}`.slice(0, 300) : currentAction);
        if (existingTask) {
          this.store.db.prepare(`
            UPDATE hub_tasks
            SET title = ?, description = ?, status = ?, progress = ?, assignee_agent_id = ?, assignee_client = ?, assignee_name = ?,
                summary = ?, current_action = ?, updated_at = ?
            WHERE id = ?
          `).run(
            nextTitle,
            nextDesc,
            nextStatus,
            nextProgress,
            agentId, client, agentName,
            nextSummary, turnAction, now,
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
            targetTaskId, nextTitle, nextDesc, job.cwd || '', nextStatus, nextProgress,
            agentId, client, agentName,
            nextSummary, turnAction, client, job.created || now, now,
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

  snapshot(workspaceFilter, options = {}) {
    const now = Date.now();
    const wsKey = typeof workspaceFilter === 'string' && workspaceFilter.trim() ? workspaceFilter.trim() : '';
    const searchKey = typeof options?.search === 'string' ? options.search.trim().toLocaleLowerCase() : '';
    const doneLimit = Math.max(20, Math.min(2000, Number(options?.doneLimit) || 300));
    const reportLimit = Math.max(30, Math.min(2000, Number(options?.reportLimit) || 200));

    const allAgentRows = this.store.db.prepare('SELECT * FROM hub_agents ORDER BY last_seen_at DESC').all();
    const matchedAgentRows = wsKey
      ? allAgentRows.filter(row => matchesWorkspacePath(row.workspace, wsKey))
      : allAgentRows;
    const agents = matchedAgentRows.map(row => formatAgent(row, now));

    // Read all tasks so active/pending tasks are never buried under newer done rows and stats stay exact.
    const allTaskRows = this.store.db.prepare('SELECT * FROM hub_tasks ORDER BY updated_at DESC').all();
    const wsTaskRows = wsKey
      ? allTaskRows.filter(row => matchesWorkspacePath(row.workspace, wsKey))
      : allTaskRows;

    const stats = {
      onlineAgents: agents.filter(a => a.status !== 'offline').length,
      workingAgents: agents.filter(a => a.status === 'working').length,
      blockedAgents: agents.filter(a => a.status === 'blocked').length,
      activeTasks: wsTaskRows.filter(t => t.status === 'in_progress').length,
      blockedTasks: wsTaskRows.filter(t => t.status === 'blocked' || t.status === 'failed').length,
      handoffTasks: wsTaskRows.filter(t => t.status === 'handoff').length,
      todoTasks: wsTaskRows.filter(t => t.status === 'todo').length,
      doneTasks: wsTaskRows.filter(t => t.status === 'done').length,
      totalTasks: wsTaskRows.length,
    };

    const filteredTaskRows = searchKey
      ? wsTaskRows.filter(row => (
        String(row.title || '').toLocaleLowerCase().includes(searchKey)
        || String(row.description || '').toLocaleLowerCase().includes(searchKey)
        || String(row.summary || '').toLocaleLowerCase().includes(searchKey)
        || String(row.handoff_to || '').toLocaleLowerCase().includes(searchKey)
        || String(row.workspace || '').toLocaleLowerCase().includes(searchKey)
      ))
      : wsTaskRows;

    // Always include ALL non-done tasks; cap only the trailing done history.
    const activeTaskRows = filteredTaskRows.filter(row => row.status !== 'done');
    const doneTaskRows = filteredTaskRows.filter(row => row.status === 'done').slice(0, doneLimit);
    const tasks = [...activeTaskRows, ...doneTaskRows].map(formatTask);

    const taskIdSet = new Set(wsTaskRows.map(t => t.id));
    const agentIdSet = new Set(matchedAgentRows.map(a => a.id));
    const allReportRows = this.store.db.prepare('SELECT * FROM hub_reports ORDER BY seq DESC LIMIT ?').all(wsKey ? 2000 : reportLimit);
    const reportRows = wsKey
      ? allReportRows.filter(r => (r.task_id && taskIdSet.has(r.task_id)) || (r.agent_id && agentIdSet.has(r.agent_id))).slice(0, reportLimit)
      : allReportRows;
    const reports = reportRows.map(formatReport);

    return { agents, tasks, reports, stats };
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

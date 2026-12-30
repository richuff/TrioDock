export const DEFAULT_DONE_PREVIEW = 5;
export const DONE_PAGE_SIZE = 10;

// Calm, progress-oriented status labels (no loud failure emphasis).
export const BOARD_STATUS_LABELS = {
  todo: '待启动',
  in_progress: '进行中',
  handoff: '待交接',
  blocked: '待确认',
  failed: '待继续',
  done: '已完成',
};

export const BOARD_PRIORITY_LABELS = {
  high: '高',
  normal: '中',
  low: '低',
};

const STATUS_RANK = {
  in_progress: 0,
  handoff: 1,
  blocked: 2,
  failed: 3,
  todo: 4,
  done: 5,
};

const PRIORITY_RANK = {
  high: 0,
  normal: 1,
  low: 2,
};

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

export function cleanBoardText(raw, duplicateOf) {
  const stripMd = val => String(val || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|[^\w])__([^_]+)__(?=[^\w]|$)/g, '$1$2')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\|(?:\s*:?-{2,}:?\s*\|)+/g, ' ')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cleaned = stripMd(raw);
  if (!cleaned) return '';
  if (duplicateOf && cleaned.toLocaleLowerCase() === stripMd(duplicateOf).toLocaleLowerCase()) {
    return '';
  }
  return cleaned;
}

export function normalizeWorkspacePath(wsPath) {
  return String(wsPath || '').trim().replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

export function matchesWorkspacePath(candidate, filter) {
  const f = normalizeWorkspacePath(filter);
  if (!f) return true;
  const c = normalizeWorkspacePath(candidate);
  if (!c) return false;
  if (f.includes('/') || f.includes(':')) {
    return c === f || c.startsWith(`${f}/`);
  }
  return c.split('/').includes(f);
}

export function workspaceLabel(wsPath) {
  const normalized = normalizeWorkspacePath(wsPath);
  if (!normalized) return '—';
  const parts = String(wsPath || '').replaceAll('\\', '/').replace(/\/+$/, '').split('/').filter(Boolean);
  return parts.at(-1) || normalized;
}

export function hasFollowUp(task) {
  return Boolean((task?.handoffTo && String(task.handoffTo).trim()) || task?.status === 'handoff');
}

export function taskStatusGroup(status) {
  if (status === 'in_progress') return 'active';
  if (status === 'done') return 'done';
  // Todo, handoff, blocked, and interrupted/failed tasks are grouped calmly under "待推进".
  return 'pending';
}

function compareStrings(a, b) {
  return String(a || '').localeCompare(String(b || ''), 'zh-CN');
}

function compareTimestamps(a, b) {
  const ta = Date.parse(a || '') || 0;
  const tb = Date.parse(b || '') || 0;
  return ta - tb;
}

function pickCanonical(a, b) {
  const aDone = a.status === 'done' ? 1 : 0;
  const bDone = b.status === 'done' ? 1 : 0;
  if (aDone !== bDone) return aDone > bDone ? a : b;
  const progDiff = (Number(a.progress) || 0) - (Number(b.progress) || 0);
  if (progDiff !== 0) return progDiff > 0 ? a : b;
  const aRank = STATUS_RANK[a.status] ?? 9;
  const bRank = STATUS_RANK[b.status] ?? 9;
  if (aRank !== bRank) return aRank < bRank ? a : b;
  return compareTimestamps(a.updatedAt, b.updatedAt) >= 0 ? a : b;
}

/**
 * Deduplicates tasks that share the same normalized goal WITHIN the same workspace
 * (never merges distinct projects solely by title). Cross-workspace title/description
 * matches are kept separate and annotated with `possibleDuplicate` hints.
 */
export function mergeDuplicateBoardTasks(tasks, reports = []) {
  const reportList = Array.isArray(reports) ? reports : [];
  const items = (Array.isArray(tasks) ? tasks : []).filter(Boolean);
  const parent = items.map((_, i) => i);
  const find = i => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  // Group strictly within the same normalized workspace
  const wsKeyOwner = new Map();
  // Track cross-workspace matching keys purely for non-destructive hint badges
  const globalKeyWorkspaces = new Map();
  for (let i = 0; i < items.length; i++) {
    const task = items[i];
    const wsNorm = normalizeWorkspacePath(task.workspace);
    const keys = [];
    const titleKey = normalizeGoalKey(task.title);
    if (titleKey) keys.push(titleKey);
    const descRaw = String(task.description || '').trim();
    if (descRaw && descRaw.length <= 240) {
      const descKey = normalizeGoalKey(descRaw);
      if (descKey) keys.push(descKey);
    }
    for (const key of keys) {
      const scoped = `${wsNorm}\0${key}`;
      if (wsKeyOwner.has(scoped)) union(i, wsKeyOwner.get(scoped));
      else wsKeyOwner.set(scoped, i);
      if (!globalKeyWorkspaces.has(key)) globalKeyWorkspaces.set(key, new Set());
      globalKeyWorkspaces.get(key).add(wsNorm);
    }
  }

  const groups = new Map();
  for (let i = 0; i < items.length; i++) {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(items[i]);
  }

  const merged = [];
  for (const list of groups.values()) {
    let canonical = list[0];
    for (let i = 1; i < list.length; i++) canonical = pickCanonical(canonical, list[i]);
    const idSet = new Set(list.map(t => t.id));
    let summary = canonical.summary || '';
    let currentAction = canonical.currentAction || '';
    let handoffTo = canonical.handoffTo || '';
    let bestTitle = canonical.title || '';
    let bestDescription = canonical.description || '';
    let bestProgress = Number(canonical.progress) || 0;
    let earliestCreated = canonical.createdAt || '';
    let latestUpdated = canonical.updatedAt || '';
    const files = new Set();
    const artifacts = new Set();

    const descKeys = new Set(
      list
        .map(t => String(t.description || '').trim())
        .filter(d => d && d.length <= 240)
        .map(d => normalizeGoalKey(d))
        .filter(Boolean),
    );
    const bestTitleKey = normalizeGoalKey(bestTitle);
    const canonicalIsRawPrompt = bestTitleKey && descKeys.has(bestTitleKey);
    if (canonicalIsRawPrompt) {
      const summarized = list.find(t => {
        const k = normalizeGoalKey(t.title);
        return t.title && k && !descKeys.has(k);
      });
      if (summarized?.title) {
        bestTitle = summarized.title;
        if (!bestDescription) bestDescription = summarized.description || canonical.title || '';
      }
    }

    let possibleDuplicate = false;
    for (const item of list) {
      const itemWs = normalizeWorkspacePath(item.workspace);
      const tKey = normalizeGoalKey(item.title);
      if (tKey && (globalKeyWorkspaces.get(tKey)?.size || 0) > 1) possibleDuplicate = true;
      const dRaw = String(item.description || '').trim();
      if (dRaw && dRaw.length <= 240) {
        const dKey = normalizeGoalKey(dRaw);
        const set = dKey ? globalKeyWorkspaces.get(dKey) : null;
        if (set && (set.size > 1 || (set.size === 1 && !set.has(itemWs)))) possibleDuplicate = true;
      }
      for (const f of Array.isArray(item.targetFiles) ? item.targetFiles : []) files.add(f);
      for (const a of Array.isArray(item.artifacts) ? item.artifacts : []) artifacts.add(a);
      if (!handoffTo && item.handoffTo) handoffTo = item.handoffTo;
      if ((item.summary || '').length > summary.length) summary = item.summary;
      if (!currentAction && item.currentAction) currentAction = item.currentAction;
      if (!bestDescription && item.description) bestDescription = item.description;
      bestProgress = Math.max(bestProgress, Number(item.progress) || 0);
      if (item.createdAt && (!earliestCreated || item.createdAt < earliestCreated)) earliestCreated = item.createdAt;
      if (item.updatedAt && (!latestUpdated || item.updatedAt > latestUpdated)) latestUpdated = item.updatedAt;
    }

    const taskReports = reportList
      .filter(r => r?.taskId && idSet.has(r.taskId))
      .sort((a, b) => compareTimestamps(b.createdAt, a.createdAt));

    merged.push({
      ...canonical,
      title: bestTitle,
      description: bestDescription,
      progress: bestProgress,
      summary,
      currentAction,
      handoffTo: handoffTo || null,
      targetFiles: [...files],
      artifacts: [...artifacts],
      createdAt: earliestCreated,
      updatedAt: latestUpdated,
      mergedIds: [...idSet],
      mergedCount: list.length,
      possibleDuplicate,
      reports: taskReports,
      reportCount: taskReports.length,
    });
  }
  return merged;
}

export function computeBoardCounts(tasks) {
  const list = Array.isArray(tasks) ? tasks : [];
  const counts = { all: 0, active: 0, pending: 0, followup: 0, done: 0, avgProgress: 0 };
  let progressSum = 0;
  for (const task of list) {
    counts.all += 1;
    counts[taskStatusGroup(task.status)] += 1;
    if (hasFollowUp(task)) counts.followup += 1;
    progressSum += Number(task.progress) || 0;
  }
  counts.avgProgress = counts.all > 0 ? Math.round(progressSum / counts.all) : 0;
  return counts;
}

export function taskProgressSummary(task) {
  if (!task) return '';
  if (task.status === 'in_progress') {
    return cleanBoardText(task.currentAction, task.title) || cleanBoardText(task.summary, task.title) || '';
  }
  if (Array.isArray(task.reports) && task.reports.length > 0) {
    const latest = cleanBoardText(task.reports[0].message, task.title);
    if (latest) return latest;
  }
  const summary = cleanBoardText(task.summary, task.title);
  if (summary) return summary;
  const action = cleanBoardText(task.currentAction, task.title);
  if (action && action !== `已完成：${cleanBoardText(task.title)}`) return action;
  return '';
}

export function filterAndSortBoardTasks(tasks, options = {}) {
  const {
    filter = 'all',
    query = '',
    sortKey = '',
    sortDir = '',
  } = options;
  const term = String(query || '').trim().toLocaleLowerCase();

  const filtered = (Array.isArray(tasks) ? tasks : []).filter(task => {
    if (filter === 'followup') {
      if (!hasFollowUp(task)) return false;
    } else if (filter !== 'all' && taskStatusGroup(task.status) !== filter) {
      return false;
    }
    if (!term) return true;
    const haystack = [
      task.title,
      task.description,
      task.summary,
      task.currentAction,
      task.assigneeName,
      task.assigneeClient,
      task.handoffTo,
      task.workspace,
      ...(Array.isArray(task.targetFiles) ? task.targetFiles : []),
      ...(Array.isArray(task.artifacts) ? task.artifacts : []),
      ...(Array.isArray(task.reports) ? task.reports.map(r => r.message) : []),
    ].filter(Boolean).join(' ').toLocaleLowerCase();
    return haystack.includes(term);
  });

  const dirFactor = sortDir === 'asc' ? 1 : -1;
  return [...filtered].sort((a, b) => {
    if (sortKey && sortDir) {
      let diff = 0;
      if (sortKey === 'title') diff = compareStrings(a.title, b.title);
      else if (sortKey === 'progress') diff = (Number(a.progress) || 0) - (Number(b.progress) || 0);
      else if (sortKey === 'status') diff = (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9);
      else if (sortKey === 'assignee') diff = compareStrings(a.assigneeName || a.assigneeClient, b.assigneeName || b.assigneeClient);
      else if (sortKey === 'followup') diff = compareStrings(a.handoffTo || '', b.handoffTo || '');
      else if (sortKey === 'workspace') diff = compareStrings(workspaceLabel(a.workspace), workspaceLabel(b.workspace));
      else if (sortKey === 'priority') diff = (PRIORITY_RANK[a.priority] ?? 1) - (PRIORITY_RANK[b.priority] ?? 1);
      else if (sortKey === 'updatedAt') diff = compareTimestamps(a.updatedAt, b.updatedAt);
      if (diff !== 0) return diff * dirFactor;
    }
    const statusDiff = (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9);
    if (statusDiff !== 0) return statusDiff;
    const priDiff = (PRIORITY_RANK[a.priority] ?? 1) - (PRIORITY_RANK[b.priority] ?? 1);
    if (priDiff !== 0) return priDiff;
    return compareTimestamps(b.updatedAt, a.updatedAt);
  });
}

/**
 * Splits filtered/sorted tasks into active/pending rows and collapsible/paginated completed rows
 * so completed tasks never pile up indefinitely.
 */
export function splitBoardTasks(sortedTasks, options = {}) {
  const {
    filter = 'all',
    doneOpen = null, // null = auto (collapse when non-done rows exist; preview recent 5 when none)
    doneLimit = DEFAULT_DONE_PREVIEW,
  } = options;
  const list = Array.isArray(sortedTasks) ? sortedTasks : [];

  if (filter === 'done') {
    const visibleDoneRows = list.slice(0, Math.max(0, doneLimit));
    return {
      activeRows: [],
      doneRows: list,
      visibleDoneRows,
      hiddenDoneCount: Math.max(0, list.length - visibleDoneRows.length),
      isDoneExpanded: true,
      autoPreviewOnly: false,
    };
  }

  const activeRows = [];
  const doneRows = [];
  for (const task of list) {
    if (task.status === 'done') doneRows.push(task);
    else activeRows.push(task);
  }

  if (filter !== 'all' && filter !== 'followup') {
    return {
      activeRows,
      doneRows: [],
      visibleDoneRows: [],
      hiddenDoneCount: 0,
      isDoneExpanded: false,
      autoPreviewOnly: false,
    };
  }

  const effectiveOpen = doneOpen !== null ? Boolean(doneOpen) : activeRows.length === 0;
  const effectiveLimit = doneOpen === true
    ? Math.max(DONE_PAGE_SIZE, doneLimit)
    : DEFAULT_DONE_PREVIEW;
  const visibleDoneRows = effectiveOpen ? doneRows.slice(0, effectiveLimit) : [];
  return {
    activeRows,
    doneRows,
    visibleDoneRows,
    hiddenDoneCount: Math.max(0, doneRows.length - visibleDoneRows.length),
    isDoneExpanded: effectiveOpen,
    autoPreviewOnly: doneOpen === null && activeRows.length === 0 && doneRows.length > DEFAULT_DONE_PREVIEW,
  };
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

export function formatBoardCsv(tasks) {
  const headers = [
    '目标',
    '执行进度(%)',
    '阶段',
    '优先级',
    '负责人',
    '最新汇报记录',
    '汇报条数',
    '后续任务/下一步',
    '工作区',
    '涉及文件',
    '创建时间',
    '更新时间',
  ];
  const rows = (Array.isArray(tasks) ? tasks : []).map(task => [
    cleanBoardText(task.title),
    Number(task.progress) || 0,
    BOARD_STATUS_LABELS[task.status] || task.status || '',
    BOARD_PRIORITY_LABELS[task.priority] || task.priority || '中',
    task.assigneeName || task.assigneeClient || '',
    taskProgressSummary(task),
    Number(task.reportCount) || (Array.isArray(task.reports) ? task.reports.length : 0),
    task.handoffTo || '',
    task.workspace || '',
    Array.isArray(task.targetFiles) ? task.targetFiles.join('; ') : '',
    task.createdAt || '',
    task.updatedAt || '',
  ]);
  // Prefix UTF-8 BOM so Microsoft Excel opens Chinese text cleanly without mojibake.
  return '\uFEFF' + [headers, ...rows].map(line => line.map(escapeCsvCell).join(',')).join('\r\n');
}

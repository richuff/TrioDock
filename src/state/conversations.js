import { classifyConversation, cleanChatTitle, displayProjectName, isUtilityDirectory } from '../../desktop/history-classifier.mjs';

export { displayProjectName, isUtilityDirectory };
export const conversationId = job => job.conversationId || job.id;

export const LIVE_STATES = new Set(['queued', 'running', 'stopping']);
export const PENDING_ACTION_STATES = new Set(['approval', 'permission', 'gate', 'manual']);
export const ERROR_ALERT_STATES = new Set(['failed', 'interrupted']);
export const FINISHED_BADGE_STATES = new Set(['done', 'failed', 'interrupted']);

export function getReadMarker(id, readIds, savedMarkers) {
  if (!id) return '';
  if (readIds && Object.hasOwn(readIds, id) && readIds[id] === '') return '';
  let best = '';
  const consider = val => {
    if (typeof val === 'string' && val && (!best || val > best)) best = val;
  };
  if (readIds && Object.hasOwn(readIds, id)) consider(readIds[id]);
  if (savedMarkers && Object.hasOwn(savedMarkers, id)) consider(savedMarkers[id]);
  if (typeof localStorage !== 'undefined') {
    try { consider(localStorage.getItem('read/' + id) || ''); } catch {}
  }
  return best;
}

export function isThreadUnread(thread, readIds, savedMarkers) {
  if (!thread || !thread.managed || thread.archived || !thread.updated) return false;
  if (!FINISHED_BADGE_STATES.has(thread.state)) return false;
  const markerId = thread.latestId || thread.id;
  const marker = getReadMarker(markerId, readIds, savedMarkers);
  return !(marker && marker >= thread.updated);
}

export function countUnreadThreads(agent, jobs, nativeChats, archives, readIds, savedMarkers) {
  const threads = conversationsFor(agent, jobs, nativeChats, archives);
  return threads.filter(t => !t.archived && (PENDING_ACTION_STATES.has(t.state) || isThreadUnread(t, readIds, savedMarkers))).length;
}

export function partitionInboxJobs(jobs, archives = {}, readIds = null, savedMarkers = null) {
  const list = Array.isArray(jobs) ? jobs : [];
  const latestByThread = new Map();
  for (const job of list) {
    if (!job?.id || job.sideQuestion) continue;
    const key = conversationId(job);
    const prev = latestByThread.get(key);
    const ts = job.updated || job.created || '';
    if (!prev || ts > prev.ts) latestByThread.set(key, { id: job.id, ts });
  }
  const actions = [];
  const issues = [];
  for (const job of list) {
    if (!job?.id || job.sideQuestion) continue;
    const key = conversationId(job);
    if (archives?.[key] === true) continue;
    if (PENDING_ACTION_STATES.has(job.state)) {
      actions.push(job);
    } else if (ERROR_ALERT_STATES.has(job.state)) {
      const latest = latestByThread.get(key);
      if (latest && latest.id !== job.id) continue;
      const marker = getReadMarker(job.id, readIds, savedMarkers);
      if (job.updated && marker && marker >= job.updated) continue;
      issues.push(job);
    }
  }
  return { actions, issues, total: actions.length + issues.length };
}

export function conversationsFor(agent, jobs, nativeChats, archives) {
  const threads = new Map();
  const withContinuation = new Map();
  const withSessionId = new Map();
  for (const job of jobs.filter(job => job.agent === agent && !job.sideQuestion).reverse()) {
    const key = conversationId(job);
    const root = threads.get(key);
    if (root) {
      root.updated = job.updated || job.created;
      root.latestId = job.id;
      root.state = job.state;
    } else {
      threads.set(key, { ...job, key, latestId: job.id, archived: archives[key] === true, managed: true });
    }
    if (job.importedFrom) withContinuation.set(job.importedFrom, key);
    if (job.sessionId) withSessionId.set(String(job.sessionId).trim(), key);
  }
  for (const item of nativeChats.filter(chat => chat.agent === agent)) {
    const archived = archives[item.id] ?? !!item.archived;
    const rawNativeId = String(item.nativeId || item.sessionId || '').trim();
    const strippedId = String(item.id || '').replace(/^native-[a-z]+-/i, '').trim();
    const matchedKey = withContinuation.get(item.id)
      || (rawNativeId && withSessionId.get(rawNativeId))
      || (strippedId && withSessionId.get(strippedId));
    const continuation = matchedKey ? threads.get(matchedKey) : null;
    if (continuation) continuation.archived = archives[continuation.key] ?? archived;
    else {
      const cleanedTitle = cleanChatTitle(item.title, item.preview, item.title || '对话');
      threads.set(item.id, { ...item, title: cleanedTitle, rawTitle: item.title, key: item.id, latestId: item.id, archived });
    }
  }
  const all = [...threads.values()].sort((left, right) => (right.updated || '').localeCompare(left.updated || ''));
  const titleCounts = new Map();
  for (const thread of all) {
    if (thread.managed || thread.archived) continue;
    const key = String(thread.title || '').trim().toLowerCase();
    if (key) titleCounts.set(key, (titleCounts.get(key) || 0) + 1);
  }
  return all.map(thread => {
    if (thread.managed) return { ...thread, bucket: 'normal' };
    const count = titleCounts.get(String(thread.title || '').trim().toLowerCase()) || 1;
    const { kind, reason } = classifyConversation(thread, count);
    return { ...thread, bucket: kind, bucketReason: reason };
  });
}

export function groupConversations(threads) {
  const normal = [];
  const scheduledGroups = new Map();
  const noise = [];
  for (const thread of threads) {
    if (thread.bucket === 'noise') {
      noise.push(thread);
    } else if (thread.bucket === 'scheduled') {
      const groupKey = String(thread.title || '').trim().toLowerCase();
      if (!scheduledGroups.has(groupKey)) {
        scheduledGroups.set(groupKey, {
          key: 'sched:' + groupKey,
          title: thread.title,
          workspaceId: thread.workspaceId,
          workspaceName: thread.workspaceName,
          latest: thread,
          items: [],
        });
      }
      scheduledGroups.get(groupKey).items.push(thread);
    } else {
      normal.push(thread);
    }
  }
  return {
    normal,
    scheduled: [...scheduledGroups.values()],
    noise,
  };
}

export function projectsFor(snapshot, agent) {
  if (!snapshot) return [];
  if (!agent) return snapshot.workspaces;
  const used = new Set(snapshot.jobs.filter(job => job.agent === agent).map(job => job.workspaceId));
  const indexed = new Set(snapshot.nativeChats.filter(chat => chat.agent === agent).map(chat => chat.workspaceId));
  return snapshot.workspaces.filter(workspace => workspace.manualAgents?.includes(agent) ||
    workspace.nativeAgents?.includes(agent) || used.has(workspace.id) ||
    (!workspace.nativeAgents && indexed.has(workspace.id)));
}

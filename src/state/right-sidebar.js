import { conversationId } from './conversations.js';

export const RIGHT_SIDEBAR_STATE_KEY = 'triodock:right-sidebar-state';
export const LAST_TASK_BY_WORKSPACE_KEY = 'triodock:last-tasks';
export const MAX_RIGHT_SIDEBAR_STATES = 200;
export const MAX_LAST_TASKS = 100;
export const VALID_RIGHT_SIDEBAR_TABS = new Set([
  'review',
  'context',
  'directory',
  'side',
  'browser',
  'handoff',
]);

let cachedSidebarMap = null;
let cachedLastTaskMap = null;

function defaultStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function parseObject(raw) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function trimByUpdatedAt(map, maxEntries) {
  const entries = Object.entries(map);
  if (entries.length <= maxEntries) return map;
  entries.sort((a, b) => (Number(b[1]?.updatedAt) || 0) - (Number(a[1]?.updatedAt) || 0));
  return Object.fromEntries(entries.slice(0, maxEntries));
}

export function resolveRightSidebarKey(agent, snapshot, workspaceId, taskId) {
  if (!agent) return '';
  if (taskId) {
    const job = snapshot?.jobs?.find?.(item => item.id === taskId && item.agent === agent);
    if (job) return `${agent}:${conversationId(job)}`;
    return `${agent}:${taskId}`;
  }
  return `${agent}:${workspaceId || 'new'}`;
}

export function readRightSidebarStateMap(storage) {
  const target = storage ?? defaultStorage();
  if (!target) return {};
  if (!storage && cachedSidebarMap) return cachedSidebarMap;
  let map = {};
  try {
    map = parseObject(target.getItem(RIGHT_SIDEBAR_STATE_KEY));
  } catch {
    map = {};
  }
  if (!storage) cachedSidebarMap = map;
  return map;
}

export function readSavedRightSidebarState(key, storage) {
  if (!key) return null;
  const entry = readRightSidebarStateMap(storage)[key];
  if (!entry || typeof entry !== 'object') return null;
  const out = {};
  if (typeof entry.changesOpen === 'boolean') out.changesOpen = entry.changesOpen;
  if (typeof entry.rightSidebarTab === 'string' && VALID_RIGHT_SIDEBAR_TABS.has(entry.rightSidebarTab)) {
    out.rightSidebarTab = entry.rightSidebarTab;
  }
  return Object.keys(out).length ? out : null;
}

export function writeRightSidebarState(key, patch, storage) {
  if (!key || !patch || typeof patch !== 'object') return null;
  const target = storage ?? defaultStorage();
  if (!target) return null;
  const clean = {};
  if (typeof patch.changesOpen === 'boolean') clean.changesOpen = patch.changesOpen;
  if (typeof patch.rightSidebarTab === 'string' && VALID_RIGHT_SIDEBAR_TABS.has(patch.rightSidebarTab)) {
    clean.rightSidebarTab = patch.rightSidebarTab;
  }
  if (!Object.keys(clean).length) return null;
  const currentMap = readRightSidebarStateMap(storage);
  const prev = currentMap[key] && typeof currentMap[key] === 'object' ? currentMap[key] : {};
  const nextEntry = { ...prev, ...clean, updatedAt: Date.now() };
  const nextMap = trimByUpdatedAt({ ...currentMap, [key]: nextEntry }, MAX_RIGHT_SIDEBAR_STATES);
  if (!storage) cachedSidebarMap = nextMap;
  try {
    target.setItem(RIGHT_SIDEBAR_STATE_KEY, JSON.stringify(nextMap));
  } catch {}
  return nextEntry;
}

export function readLastTaskMap(storage) {
  const target = storage ?? defaultStorage();
  if (!target) return {};
  if (!storage && cachedLastTaskMap) return cachedLastTaskMap;
  let map = {};
  try {
    map = parseObject(target.getItem(LAST_TASK_BY_WORKSPACE_KEY));
  } catch {
    map = {};
  }
  if (!storage) cachedLastTaskMap = map;
  return map;
}

export function readLastTask(workspaceKey, storage) {
  if (!workspaceKey) return null;
  const entry = readLastTaskMap(storage)[workspaceKey];
  if (typeof entry === 'string') return entry || null;
  if (entry && typeof entry.taskId === 'string') return entry.taskId || null;
  return null;
}

export function writeLastTask(workspaceKey, taskId, storage) {
  if (!workspaceKey) return;
  const target = storage ?? defaultStorage();
  if (!target) return;
  const currentMap = { ...readLastTaskMap(storage) };
  if (taskId) {
    currentMap[workspaceKey] = { taskId: String(taskId), updatedAt: Date.now() };
  } else {
    delete currentMap[workspaceKey];
  }
  const nextMap = trimByUpdatedAt(currentMap, MAX_LAST_TASKS);
  if (!storage) cachedLastTaskMap = nextMap;
  try {
    target.setItem(LAST_TASK_BY_WORKSPACE_KEY, JSON.stringify(nextMap));
  } catch {}
}

export function isExistingTask(agent, taskId, snapshot) {
  if (!agent || !taskId || !snapshot) return false;
  if (snapshot.jobs?.some?.(item => item.id === taskId && item.agent === agent)) return true;
  if (snapshot.nativeChats?.some?.(item => item.id === taskId && item.agent === agent)) return true;
  return false;
}

export function resolveCarriedRightSidebarPatch(originMem = {}, originSaved = null, destRest = {}) {
  const carry = {};
  if (destRest.changesOpen === undefined) {
    const open = typeof originMem?.changesOpen === 'boolean' ? originMem.changesOpen : originSaved?.changesOpen;
    if (typeof open === 'boolean') carry.changesOpen = open;
  }
  if (destRest.rightSidebarTab === undefined) {
    const tab = originMem?.rightSidebarTab ?? originSaved?.rightSidebarTab;
    if (typeof tab === 'string' && VALID_RIGHT_SIDEBAR_TABS.has(tab)) carry.rightSidebarTab = tab;
  }
  return Object.keys(carry).length ? { ...destRest, ...carry } : destRest;
}

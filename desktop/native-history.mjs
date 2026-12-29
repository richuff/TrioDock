import { createReadStream } from 'node:fs';
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, relative, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { zstdDecompressSync } from 'node:zlib';
import { worker } from './process.mjs';
import { cleanChatTitle, isNoiseRawMessage, stripInjectedXml } from './history-classifier.mjs';

const CLEAN_VERSION = 3;
const codebuddySkippedCache = new Map();
const claudeSkippedCache = new Map();
const deepseekSkippedCache = new Map();
const nativeTelemetryCache = new Map();
const NATIVE_TELEMETRY_MAX = 40;
const agyTranscriptCache = new Map();
const agyReplayCache = new Map();
const agyReplayInFlight = new Map();
const AGY_TRANSCRIPT_MAX = 40;
const AGY_REPLAY_TTL_MS = 300_000;
const AGY_REPLAY_MISS_TTL_MS = 180_000;
const AGY_REPLAY_MAX = 40;
const AGY_REPLAY_TIMEOUT_MS = 4500;

const validId = value => typeof value === 'string' && /^[\w-]{1,120}$/.test(value);
const objects = value => value && typeof value === 'object' ? Object.values(value) : [];
const date = value => {
  const time = typeof value === 'number' && value < 1e12 ? value * 1000 : value;
  return new Date(Number.isNaN(new Date(time).getTime()) ? 0 : time).toISOString();
};
const titleFor = (text, fallback) => typeof text === 'string' && text.trim() ? text.trim().replace(/\s+/g, ' ').slice(0, 180) : fallback;

function decode(text, fallback = null) {
  try { return JSON.parse(text); } catch { return fallback; }
}
async function json(path) {
  try {
    if ((await stat(path)).size > 128 * 1024 * 1024) return null;
    return decode(await readFile(path, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return null;
  }
}
function query(path, sql, params = []) {
  if (!path || typeof path !== 'string') return [];
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    return db.prepare(sql).all(...params);
  } catch (error) {
    if (/open database|no such table|no such column|busy|locked/i.test(error.message)) return [];
    throw error;
  } finally { db?.close(); }
}
async function* logs(file) {
  const stream = createReadStream(file, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      const record = decode(line);
      if (record && typeof record === 'object') yield record;
    }
  } finally { lines.close(); stream.destroy(); }
}
async function* files(root, test, depth = 4) {
  let entries;
  try { entries = await readdir(root, { withFileTypes: true }); }
  catch (err) { if (err.code === 'ENOENT') return; throw err; }
  for (const entry of entries) {
    if (entry.isDirectory() && depth > 0) yield* files(join(root, entry.name), test, depth - 1);
    if (entry.isFile() && test(entry.name)) yield join(root, entry.name);
  }
}
function textParts(value) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.filter(part => ['text', 'input_text', 'output_text'].includes(part?.type) && typeof part.text === 'string')
    .map(part => part.text).join('\n');
}
function bounds(root, path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return false;
  const suffix = relative(root, path);
  return suffix !== '..' && !suffix.startsWith('..' + sep) && !isAbsolute(suffix);
}
function attachmentMessage(role, text) {
  return typeof text === 'string' && text.trim() ? { role, text } : null;
}

async function codexHistory(root) {
  const state = await json(join(root, '.codex-global-state.json')) || {};
  const db = join(root, 'state_5.sqlite');
  const names = new Map(query(db, 'SELECT id,name FROM projects').map(project => [project.id, project.name]));
  const roots = new Map();
  for (const row of query(db, 'SELECT project_id,path FROM project_roots ORDER BY position')) {
    if (!roots.has(row.project_id)) roots.set(row.project_id, row.path);
  }
  for (const project of objects(state['local-projects'])) {
    if (!project?.rootPaths?.[0] || roots.has(project.id)) continue;
    roots.set(project.id, project.rootPaths[0]);
    names.set(project.id, project.name);
  }
  const projects = [...roots].map(([id, path]) => ({ path, name: names.get(id) }));
  if (!projects.length) {
    const owner = state['electron-renderer-content-owner'] || 'signed-out';
    const savedRoots = state['electron-owner-value:electron-saved-workspace-roots:' + owner] || state['electron-saved-workspace-roots'];
    if (Array.isArray(savedRoots)) projects.push(...savedRoots.map(path => ({ path })));
  }
  function placement(nativeId, cwd, projectId) {
    const assignment = state['thread-project-assignments']?.[nativeId];
    const explicit = roots.get(projectId) || (assignment?.projectKind === 'local' && roots.get(assignment.projectId));
    if (explicit) return { path: explicit, exactProject: true };
    if (projectId || assignment || state['projectless-thread-ids']?.includes(nativeId)) return { path: null };
    return { path: cwd };
  }
  const library = join(root, 'thread_history_1.sqlite');
  const sessions = join(root, 'sessions');
  const archive = join(root, 'archived_sessions');
  const list = new Map();
  const rows = query(db, 'SELECT id,title,name,preview,first_user_message,cwd,rollout_path,project_id,updated_at,created_at,archived FROM threads WHERE agent_path IS NULL AND attached_thread_parent_id IS NULL ORDER BY updated_at DESC');
  for (const row of rows) {
    if (!validId(row.id)) continue;
    list.set(row.id, {
      nativeId: row.id, source: 'codex', title: titleFor(row.name || row.title || row.first_user_message, 'Codex 对话'),
      ...placement(row.id, row.cwd, row.project_id), preview: row.preview || row.first_user_message || '',
      updated: date(row.updated_at), created: date(row.created_at), library,
      archived: Boolean(row.archived),
      log: bounds(sessions, row.rollout_path) || bounds(archive, row.rollout_path) ? row.rollout_path : null,
    });
  }
  if (!rows.length) {
    const index = new Map();
    try {
      for await (const entry of logs(join(root, 'session_index.jsonl'))) if (validId(entry.id)) index.set(entry.id, entry);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    for (const directory of [sessions, archive]) {
      for await (const log of files(directory, name => name.startsWith('rollout-') && name.endsWith('.jsonl'))) {
        let info;
        let prompt = '';
        for await (const record of logs(log)) {
          if (record.type === 'session_meta') {
            info = record.payload;
            if (info?.agent_path || info?.attached_thread) break;
          }
          if (record.type === 'event_msg' && record.payload?.type === 'user_message') {
            prompt = record.payload.message;
            if (prompt) break;
          }
        }
        const nativeId = info?.id;
        if (!validId(nativeId) || info.agent_path || info.attached_thread) continue;
        const label = index.get(nativeId);
        list.set(nativeId, { nativeId, archived: directory === archive, source: 'codex', title: titleFor(label?.thread_name || prompt, 'Codex 对话'),
          ...placement(nativeId, info.cwd), preview: prompt, updated: date(label?.updated_at || (await stat(log)).mtimeMs), created: date(info.timestamp), library, log });
      }
    }
  }
  return { projects, chats: [...list.values()] };
}

export async function readClaudeExport(folder) {
  const rows = await json(join(folder, 'conversations.json'));
  if (!Array.isArray(rows)) throw new Error('所选文件夹缺少可读取的 conversations.json');
  return rows;
}

const BUF_CUSTOM_TITLE = Buffer.from('"custom-title"');
const BUF_TYPE_USER = Buffer.from('"type":"user"');
const BUF_TYPE_USER_SP = Buffer.from('"type": "user"');

async function scanClaudeLogMeta(log, size = 0) {
  let first;
  let fallbackFirst;
  let cwd;
  let custom;
  const processLine = line => {
    const record = decode(line);
    if (!record || typeof record !== 'object') return;
    if (record.type === 'custom-title') custom = record.customTitle;
    if (record.isSidechain || record.type !== 'user' || record.isMeta) return;
    cwd ||= record.cwd;
    const rawText = textParts(record.message?.content);
    if (!rawText.trim()) return;
    if (!fallbackFirst) fallbackFirst = record;
    if (!first && !isNoiseRawMessage(rawText)) first = record;
  };

  if (size > 0 && size <= 128 * 1024 * 1024) {
    const buf = await readFile(log);
    const extractLine = pos => {
      let start = buf.lastIndexOf(10, pos);
      start = start === -1 ? 0 : start + 1;
      let end = buf.indexOf(10, pos);
      if (end === -1) end = buf.length;
      return { start, end };
    };
    // 1) Scan from start for first non-noise user record
    let pos = 0;
    while (!first && pos < buf.length) {
      const i1 = buf.indexOf(BUF_TYPE_USER, pos);
      const i2 = buf.indexOf(BUF_TYPE_USER_SP, pos);
      const hit = i1 === -1 ? i2 : (i2 === -1 ? i1 : Math.min(i1, i2));
      if (hit === -1) break;
      const { start, end } = extractLine(hit);
      if (end - start <= 2 * 1024 * 1024) {
        processLine(buf.toString('utf8', start, end));
      }
      pos = end + 1;
    }
    // 2) Scan for last custom-title in C++ Buffer.lastIndexOf (instant!)
    const ctHit = buf.lastIndexOf(BUF_CUSTOM_TITLE);
    if (ctHit !== -1) {
      const { start, end } = extractLine(ctHit);
      if (end - start <= 64 * 1024) {
        const rec = decode(buf.toString('utf8', start, end));
        if (rec?.type === 'custom-title') custom = rec.customTitle;
      }
    }
    return { chosen: first || fallbackFirst, cwd, custom };
  }

  const stream = createReadStream(log, { encoding: 'utf8', highWaterMark: 256 * 1024 });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (line.length < 18) continue;
      const hasCustomTitle = line.includes('"custom-title"');
      const maybeUser = !first && line.includes('"user"');
      if (!hasCustomTitle && !maybeUser) continue;
      processLine(line);
    }
  } finally {
    lines.close();
    stream.destroy();
  }
  return { chosen: first || fallbackFirst, cwd, custom };
}

async function claudeHistory(roots, exportFolder, previous) {
  const projects = [];
  const chats = [];
  const collections = [];
  const known = new Map(previous.filter(entry => entry.source === 'claude-code').map(entry => [entry.log, entry]));
  const pendingLogs = [];
  for (const root of [...new Set(roots)]) {
    const projectList = await json(root + '.json');
    projects.push(...Object.keys(projectList?.projects || {}).map(path => ({ path })));
    for await (const log of files(join(root, 'projects'), name => name.endsWith('.jsonl'), 1)) {
      const info = await stat(log);
      const modified = info.mtimeMs;
      const size = info.size;
      const cached = known.get(log);
      if (cached?.modified === modified && cached?.size === size && cached?.cleanVersion === CLEAN_VERSION) {
        chats.push(cached);
        continue;
      }
      const skipped = claudeSkippedCache.get(log);
      if (skipped?.modified === modified && skipped?.size === size && skipped?.cleanVersion === CLEAN_VERSION) continue;
      pendingLogs.push({ log, modified, size });
    }
  }

  let cursor = 0;
  const concurrency = Math.min(5, pendingLogs.length);
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (cursor < pendingLogs.length) {
      const { log, modified, size } = pendingLogs[cursor++];
      const { chosen, cwd, custom } = await scanClaudeLogMeta(log, size);
      const nativeId = chosen?.sessionId;
      if (!validId(nativeId)) {
        claudeSkippedCache.set(log, { modified, size, cleanVersion: CLEAN_VERSION });
        continue;
      }
      const preview = textParts(chosen.message.content);
      chats.push({ source: 'claude-code', nativeId, path: cwd, modified, size, cleanVersion: CLEAN_VERSION, log,
        title: cleanChatTitle(custom || preview, preview, 'Claude Code 对话'), preview, updated: date(modified), created: date(chosen.timestamp) });
    }
  }));

  if (exportFolder) {
    const file = join(exportFolder, 'conversations.json');
    const exported = await readClaudeExport(exportFolder);
    const projectNames = new Map(objects(await json(join(exportFolder, 'projects.json')))
      .filter(project => project?.uuid || project?.id).map(project => [project.uuid || project.id, project.name]));
    collections.push(...[...projectNames.values()].filter(name => typeof name === 'string' && name.trim()));
    for (const row of exported) {
      const nativeId = row?.uuid || row?.id;
      if (!validId(nativeId)) continue;
      const projectId = row.project_uuid || row.project_id || row.project?.uuid;
      chats.push({ source: 'claude-desktop', nativeId, title: titleFor(row.name || row.title, 'Claude 对话'),
        projectLabel: titleFor(projectNames.get(projectId) || row.project?.name, ''), updated: date(row.updated_at || row.created_at), created: date(row.created_at), log: file });
    }
  }
  return { projects, chats, collections };
}

function agyHistory(root) {
  const chats = [];
  for (const [source, folder] of [['agy-ide', 'antigravity'], ['agy-cli', 'antigravity-cli']]) {
    const library = join(root, folder, 'conversation_summaries.db');
    const rows = query(library, "SELECT conversation_id,title,preview,workspace_uris,last_modified_time FROM conversation_summaries WHERE coalesce(parent_conversation_id,'')='' ORDER BY last_modified_time DESC");
    for (const row of rows) {
      if (!validId(row.conversation_id)) continue;
      const uri = decode(row.workspace_uris, [])?.[0];
      let path;
      if (typeof uri === 'string') {
        try { path = uri.startsWith('file:') ? fileURLToPath(uri) : uri; } catch { /* Not a local project. */ }
      }
      chats.push({ source, nativeId: row.conversation_id, title: titleFor(row.title || row.preview, 'Antigravity 对话'),
        path, preview: row.preview || '', updated: date(row.last_modified_time), library });
    }
  }
  return { projects: [], chats };
}

function opencodeHistory(root) {
  const library = join(root, 'opencode.db');
  const projectMap = new Map(query(library, 'SELECT id,worktree,name FROM project').map(project => [project.id, project]));
  const rows = query(
    library,
    "SELECT id,project_id,directory,title,time_created,time_updated,time_archived FROM session_v2 WHERE coalesce(parent_id,'')='' ORDER BY time_updated DESC",
  );
  const projects = [];
  const seenProjects = new Set();
  for (const project of projectMap.values()) {
    if (!project.worktree || seenProjects.has(project.worktree.toLowerCase())) continue;
    seenProjects.add(project.worktree.toLowerCase());
    projects.push({ path: project.worktree, name: project.name || undefined });
  }
  const chats = [];
  for (const row of rows) {
    if (!validId(row.id)) continue;
    const project = projectMap.get(row.project_id);
    chats.push({
      source: 'opencode',
      nativeId: row.id,
      title: cleanChatTitle(row.title, '', 'OpenCode 对话'),
      path: row.directory || project?.worktree || undefined,
      preview: row.title || '',
      updated: date(row.time_updated || row.time_created),
      created: date(row.time_created || row.time_updated),
      archived: Boolean(row.time_archived),
      library,
    });
  }
  return { projects, chats };
}

async function codebuddyHistory(root, previous) {
  const chats = [];
  const known = new Map(previous.filter(entry => entry.source === 'codebuddy').map(entry => [entry.log, entry]));
  for await (const log of files(join(root, 'projects'), name => name.endsWith('.jsonl'), 1)) {
    const info = await stat(log);
    if (!info.size) continue;
    const modified = info.mtimeMs;
    const size = info.size;
    const skipped = codebuddySkippedCache.get(log);
    if (skipped?.modified === modified && skipped?.size === size && skipped?.cleanVersion === CLEAN_VERSION) continue;
    const cached = known.get(log);
    if (cached?.modified === modified && cached?.size === size && cached?.cleanVersion === CLEAN_VERSION) {
      chats.push(cached);
      continue;
    }
    let first;
    let fallbackFirst;
    let cwd;
    let sessionId;
    for await (const record of logs(log)) {
      if (typeof record.cwd === 'string' && record.cwd && !cwd) cwd = record.cwd;
      if (typeof record.sessionId === 'string' && record.sessionId && !sessionId) sessionId = record.sessionId;
      if (record.type !== 'message' || record.role !== 'user') continue;
      const rawText = textParts(record.content);
      if (!rawText.trim()) continue;
      if (!fallbackFirst) fallbackFirst = record;
      if (!first && !isNoiseRawMessage(rawText)) first = record;
      if (cwd && sessionId && first) break;
    }
    const chosen = first || fallbackFirst;
    const nativeId = sessionId || chosen?.sessionId || basename(log, '.jsonl');
    if (!chosen || !validId(nativeId)) continue;
    // Skip pure CLI command / caveat-only sessions (e.g. /login, /model, /stats) with no real user prompt.
    if (!first) {
      codebuddySkippedCache.set(log, { modified, size, cleanVersion: CLEAN_VERSION });
      continue;
    }
    const preview = stripInjectedXml(textParts(chosen.content)) || textParts(chosen.content);
    chats.push({
      source: 'codebuddy',
      nativeId,
      path: cwd,
      modified,
      size,
      cleanVersion: CLEAN_VERSION,
      log,
      title: cleanChatTitle(preview, preview, 'CodeBuddy 对话'),
      preview,
      updated: date(modified),
      created: date(chosen.timestamp || modified),
    });
  }
  return { projects: [], chats };
}

async function deepseekHistory(root, previous) {
  if (!root || typeof zstdDecompressSync !== 'function') return { projects: [], chats: [] };
  const wsState = await json(join(root, 'storages', 'workspace.json'));
  const archivedIds = new Set(Array.isArray(wsState?.global?.archivedSessionIds) ? wsState.global.archivedSessionIds : []);
  const projects = objects(wsState?.tables?.workspaces)
    .filter(item => typeof item?.path === 'string' && item.path.trim())
    .map(item => ({ path: item.path, name: item.title || undefined }));
  const chats = [];
  const known = new Map(previous.filter(entry => entry.source === 'deepseek').map(entry => [entry.log, entry]));

  for await (const log of files(join(root, 'sessions'), name => name === 'session.v4.jsonl.zstd', 3)) {
    const info = await stat(log);
    if (!info.size || info.size > 32 * 1024 * 1024) continue;
    const modified = info.mtimeMs;
    const size = info.size;
    const skipped = deepseekSkippedCache.get(log);
    if (skipped?.modified === modified && skipped?.size === size && skipped?.cleanVersion === CLEAN_VERSION) continue;
    const cached = known.get(log);
    if (cached?.modified === modified && cached?.size === size && cached?.cleanVersion === CLEAN_VERSION) {
      chats.push({ ...cached, archived: archivedIds.has(cached.nativeId) });
      continue;
    }

    let rawText = '';
    try {
      rawText = zstdDecompressSync(await readFile(log)).toString('utf8');
    } catch {
      continue;
    }

    let nativeId = basename(dirname(log));
    let cwd = '';
    let createdAt = 0;
    let isSubagent = false;
    let sessionTitle = '';
    let firstUser = '';
    let firstUserTime = 0;
    for (const line of rawText.split(/\r?\n/)) {
      if (!line) continue;
      const rec = decode(line);
      if (!rec || typeof rec !== 'object') continue;
      if (rec.type === 'session') {
        if (typeof rec.id === 'string' && rec.id) nativeId = rec.id;
        if (typeof rec.cwd === 'string' && rec.cwd) cwd = rec.cwd;
        if (Number.isFinite(Number(rec.createdAt))) createdAt = Number(rec.createdAt);
        if (rec.origin === 'subagent' || rec.parentSession) {
          isSubagent = true;
          break;
        }
      } else if (rec.type === 'session/title') {
        const t = typeof rec.data?.title === 'string' ? rec.data.title.trim() : '';
        if (t) sessionTitle = t;
      } else if (rec.type === 'user/message' && !firstUser) {
        const kind = rec.data?.source?.kind || 'user';
        if (kind !== 'user') continue;
        const txt = textParts(rec.data?.content);
        if (txt.trim() && !isNoiseRawMessage(txt)) {
          firstUser = txt;
          if (Number.isFinite(Number(rec.time))) firstUserTime = Number(rec.time);
        }
      }
    }

    if (isSubagent || !firstUser || !validId(nativeId)) {
      deepseekSkippedCache.set(log, { modified, size, cleanVersion: CLEAN_VERSION });
      continue;
    }

    const preview = stripInjectedXml(firstUser) || firstUser;
    chats.push({
      source: 'deepseek',
      nativeId,
      path: cwd,
      archived: archivedIds.has(nativeId),
      modified,
      size,
      cleanVersion: CLEAN_VERSION,
      log,
      title: cleanChatTitle(sessionTitle || preview, preview, 'DeepSeek 对话'),
      preview,
      updated: date(modified),
      created: date(createdAt || firstUserTime || modified),
    });
  }
  return { projects, chats };
}

export async function scanNativeHistory({ home, codexRoot, claudeRoot, opencodeRoot, codebuddyRoot, deepseekRoot, exportFolder, previous = [] }) {
  return Promise.allSettled([
    codexHistory(codexRoot),
    claudeHistory([join(home, '.claude'), claudeRoot].filter(Boolean), exportFolder, previous),
    Promise.resolve().then(() => agyHistory(join(home, '.gemini'))),
    Promise.resolve().then(() => opencodeHistory(opencodeRoot || join(home, '.local', 'share', 'opencode'))),
    codebuddyHistory(codebuddyRoot || join(home, '.codebuddy'), previous),
    deepseekHistory(deepseekRoot, previous),
  ]);
}

async function nativeProject(path, home, { allowDriveRoot = false } = {}) {
  if (typeof path !== 'string' || !isAbsolute(path)) return null;
  try {
    const normalized = await realpath(path);
    const key = item => process.platform === 'win32' ? item.toLowerCase() : item;
    if ((!allowDriveRoot && key(normalized) === key(parse(normalized).root)) || key(normalized) === key(home)) return null;
    if (!(await stat(normalized)).isDirectory()) return null;
    return normalized;
  } catch { return null; }
}

export async function mergeNativeHistory(results, { home, workspaces, previous, uuid }) {
  const agents = ['codex', 'claude', 'antigravity', 'opencode', 'codebuddy', 'deepseek'];
  const entries = new Map(workspaces.map(entry => [entry.path.toLowerCase(), { ...entry, nativeAgents: [] }]));
  const resolved = new Map();
  async function canonical(path, allowDriveRoot = false) {
    const cacheKey = `${allowDriveRoot ? 'r:' : ''}${path}`;
    if (!resolved.has(cacheKey)) resolved.set(cacheKey, await nativeProject(path, home, { allowDriveRoot }));
    return resolved.get(cacheKey);
  }

  async function register(path, name, agent, allowDriveRoot = false) {
    const fullPath = await canonical(path, allowDriveRoot);
    if (!fullPath) return null;
    const key = fullPath.toLowerCase();
    const fallbackName = basename(fullPath) || fullPath.replace(/[\\/]+$/, '') || fullPath;
    if (!entries.has(key)) entries.set(key, { id: uuid(), path: fullPath, name: titleFor(name, fallbackName), shared: ['claude', 'antigravity', 'codex', 'opencode', 'codebuddy', 'deepseek'], nativeAgents: [] });
    const workspace = entries.get(key);
    if (!workspace.nativeAgents.includes(agent)) workspace.nativeAgents.push(agent);
    return workspace;
  }

  const chats = [];
  const errors = {};
  const collections = [];
  for (const [index, result] of results.entries()) {
    const agent = agents[index];
    if (result.status === 'rejected') {
      chats.push(...previous.filter(entry => entry.agent === agent));
      const oldIds = new Set(previous.filter(chat => chat.agent === agent).map(chat => chat.workspaceId));
      for (const original of workspaces) {
        if (original.nativeAgents?.includes(agent) || (!original.nativeAgents && oldIds.has(original.id))) {
          entries.get(original.path.toLowerCase()).nativeAgents.push(agent);
        }
      }
      errors[agent] = true;
      continue;
    }
    if (result.value.collections) collections.push(...result.value.collections);
    const declared = new Map();
    for (const item of result.value.projects) {
      const workspace = await register(item.path, item.name, agent);
      if (workspace) declared.set(workspace.id, workspace);
    }
    const declaredProjects = [...declared.values()].sort((left, right) => right.path.length - left.path.length);
    const seen = new Set();
    for (const chat of result.value.chats) {
      if (seen.has(chat.nativeId)) continue;
      seen.add(chat.nativeId);
      const allowDriveRoot = agent === 'antigravity';
      const cwd = await canonical(chat.path, allowDriveRoot);
      let workspace = null;
      if (cwd) {
        if (chat.exactProject) {
          workspace = await register(cwd, undefined, agent, allowDriveRoot);
        } else if (agent === 'codex' && result.value.projects.length) {
          // The official project list is authoritative. A standalone CLI cwd is not a new sidebar project.
          workspace = declaredProjects.find(item => bounds(item.path, cwd)) || null;
        } else {
          workspace = await register(cwd, undefined, agent, allowDriveRoot);
        }
      }
      chats.push({ ...chat, id: 'native-' + agent + '-' + chat.nativeId, agent, workspaceId: workspace?.id || null,
        workspaceName: workspace?.name || chat.projectLabel || '' });
    }
  }
  return { workspaces: [...entries.values()], chats, errors, collections: [...new Set(collections)] };
}

async function* transcript(chat) {
  if (chat.source === 'codex') {
    const columns = "FROM thread_items WHERE thread_id=? AND item_type IN ('userMessage','agentMessage') ORDER BY rollout_ordinal";
    const withTurns = query(chat.library, `SELECT item_type,item_json,turn_id ${columns}`, [chat.nativeId]);
    const items = withTurns.length ? withTurns : query(chat.library, `SELECT item_type,item_json ${columns}`, [chat.nativeId]);
    if (items.length) {
      for (const row of items) {
        const item = decode(row.item_json);
        const user = row.item_type === 'userMessage';
        const message = attachmentMessage(user ? 'user' : 'assistant', user ? textParts(item?.content) : item?.text);
        if (message) yield row.turn_id ? { ...message, turnId: row.turn_id } : message;
      }
      return;
    }
    if (!chat.log) return;
    for await (const record of logs(chat.log)) {
      const payload = record.payload;
      if (record.type === 'response_item' && payload?.type === 'message' && ['user', 'assistant'].includes(payload.role)) {
        if (payload.role === 'user' && payload.content?.some(part => /^<environment_context>|^# AGENTS\.md instructions/.test(part.text || ''))) continue;
        yield attachmentMessage(payload.role, textParts(payload.content));
      }
    }
  } else if (chat.source === 'claude-code') {
    for await (const record of logs(chat.log)) {
      if (record.isSidechain || record.isMeta || !['user', 'assistant'].includes(record.type)) continue;
      const raw = textParts(record.message?.content);
      yield attachmentMessage(record.type, record.type === 'user' ? stripInjectedXml(raw) : raw);
    }
  } else if (chat.source === 'claude-desktop') {
    const exportData = await json(chat.log);
    const row = exportData?.find(item => (item.uuid || item.id) === chat.nativeId);
    for (const message of row?.chat_messages || row?.messages || []) {
      const role = message.sender === 'human' || message.role === 'user' ? 'user' : 'assistant';
      yield attachmentMessage(role, textParts(message.content) || message.text);
    }
  } else if (chat.source === 'codebuddy') {
    for await (const record of logs(chat.log)) {
      if (record.type !== 'message' || !['user', 'assistant'].includes(record.role)) continue;
      const raw = textParts(record.content);
      const cleaned = record.role === 'user' ? stripInjectedXml(raw) : raw;
      if (record.role === 'user' && /^<(?:system-reminder|command-name|local-command-)/i.test(raw.trim())) {
        if (!cleaned || /^\/(?:model|stats|login|logout|status|clear|help|compact)\b/i.test(cleaned)) continue;
      }
      yield attachmentMessage(record.role, cleaned);
    }
  } else if (chat.source === 'opencode') {
    const rows = query(chat.library, "SELECT id,type,data FROM session_message WHERE session_id=? AND type IN ('user','assistant') ORDER BY seq", [chat.nativeId]);
    const partsByMsg = new Map();
    for (const partRow of query(chat.library, "SELECT message_id,data FROM session_part WHERE session_id=? AND type='text' ORDER BY ordinal", [chat.nativeId])) {
      const part = decode(partRow.data);
      const text = typeof part?.text === 'string' ? part.text : '';
      if (!text) continue;
      const list = partsByMsg.get(partRow.message_id) || [];
      list.push(text);
      partsByMsg.set(partRow.message_id, list);
    }
    for (const row of rows) {
      const data = decode(row.data);
      const fromParts = (partsByMsg.get(row.id) || []).join('\n');
      if (row.type === 'user') {
        const text = data?.metadata?.displayText || data?.text || fromParts || textParts(data?.content);
        yield attachmentMessage('user', stripInjectedXml(text));
      } else {
        yield attachmentMessage('assistant', fromParts || textParts(data?.content));
      }
    }
  } else if (chat.source === 'deepseek') {
    if (!chat.log || typeof zstdDecompressSync !== 'function') return;
    let rawText = '';
    try {
      rawText = zstdDecompressSync(await readFile(chat.log)).toString('utf8');
    } catch {
      return;
    }
    for (const line of rawText.split(/\r?\n/)) {
      if (!line) continue;
      const rec = decode(line);
      if (!rec || typeof rec !== 'object') continue;
      if (rec.type === 'user/message') {
        const kind = rec.data?.source?.kind || 'user';
        if (kind !== 'user') continue;
        const txt = textParts(rec.data?.content);
        const cleaned = stripInjectedXml(txt) || txt;
        if (cleaned.trim()) yield attachmentMessage('user', cleaned);
      } else if (rec.type === 'assistant/message') {
        const blocks = Array.isArray(rec.data?.message?.content) ? rec.data.message.content : [];
        const reply = blocks
          .filter(part => part && part.type === 'text' && typeof part.text === 'string')
          .map(part => part.text)
          .join('\n')
          .trim();
        if (reply) yield attachmentMessage('assistant', reply);
      }
    }
  } else {
    for (const row of query(chat.library, 'SELECT user_body,agent_body FROM conversations_fts WHERE conversation_id=? ORDER BY CAST(chunk_index AS INTEGER)', [chat.nativeId])) {
      yield attachmentMessage('user', row.user_body);
      yield attachmentMessage('assistant', row.agent_body);
    }
  }
}

function agyBaseDirs(chat, home) {
  const dirs = [];
  const pushUnique = dir => {
    if (!dir) return;
    const key = dir.toLowerCase();
    if (!dirs.some(existing => existing.toLowerCase() === key)) dirs.push(dir);
  };
  if (typeof chat.library === 'string' && chat.library) {
    pushUnique(dirname(chat.library));
  }
  const primary = chat.source === 'agy-cli' ? 'antigravity-cli' : 'antigravity';
  const sibling = primary === 'antigravity' ? 'antigravity-cli' : 'antigravity';
  if (home) {
    pushUnique(join(home, '.gemini', primary));
    pushUnique(join(home, '.gemini', sibling));
  } else if (typeof chat.library === 'string' && chat.library) {
    const parent = dirname(dirname(chat.library));
    if (basename(parent).toLowerCase() === '.gemini') {
      pushUnique(join(parent, sibling));
    }
  }
  return dirs;
}

export function extractAntigravityUserText(raw) {
  if (typeof raw !== 'string' || !raw) return '';
  const strict = /<USER_REQUEST>\r?\n?([\s\S]*?)\r?\n?<\/USER_REQUEST>(?:\s*<ADDITIONAL_METADATA>|$)/i.exec(raw);
  if (strict?.[1]?.trim()) return strict[1].trim();
  const loose = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(raw);
  if (loose?.[1]?.trim()) return loose[1].trim();
  const stripped = raw
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, '')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<\/?USER_REQUEST>/gi, '')
    .trim();
  if (stripped) return stripped;
  const uploaded = /The user has uploaded (\d+) image\(s\):/i.exec(raw);
  if (uploaded) return `[已上传 ${uploaded[1]} 张图片]`;
  return '';
}

function extractAntigravityImages(record) {
  const seen = new Set();
  const list = [];
  const push = (rawPath) => {
    const clean = String(rawPath || '').trim().replace(/^file:\/\/\/?/i, '').replace(/^\/([a-z]):/i, '$1:');
    if (!clean || !/\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(clean)) return;
    const key = clean.replaceAll('\\', '/').toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const name = clean.split(/[\\/]/).pop() || 'image.png';
    list.push({ name, path: clean });
  };
  if (Array.isArray(record?.media)) {
    for (const item of record.media) {
      if (item && (!item.mime_type || /^image\//i.test(item.mime_type)) && item.uri) push(item.uri);
    }
  }
  const content = String(record?.content || '');
  const metaMatch = /The user has uploaded \d+ image\(s\):([\s\S]*?)(?:You can embed|<\/ADDITIONAL_METADATA>|$)/i.exec(content);
  if (metaMatch) {
    for (const ln of metaMatch[1].split(/\r?\n/)) {
      const m = /^\s*-\s+(.+?)\s*$/.exec(ln);
      if (m) push(m[1]);
    }
  }
  return list;
}

async function findAntigravityTranscriptFile(chat, home) {
  if (!validId(chat.nativeId)) return null;
  for (const baseDir of agyBaseDirs(chat, home)) {
    const logsDir = join(baseDir, 'brain', chat.nativeId, '.system_generated', 'logs');
    for (const filename of ['transcript_full.jsonl', 'transcript.jsonl']) {
      const filePath = join(logsDir, filename);
      try {
        const info = await stat(filePath);
        if (info.isFile() && info.size > 0 && info.size <= 128 * 1024 * 1024) {
          return { path: filePath, mtimeMs: info.mtimeMs, size: info.size };
        }
      } catch {}
    }
  }
  return null;
}

async function hasAntigravityConversationStore(chat, home) {
  if (!validId(chat.nativeId)) return false;
  for (const baseDir of agyBaseDirs(chat, home)) {
    for (const ext of ['.db', '.pb']) {
      try {
        const info = await stat(join(baseDir, 'conversations', chat.nativeId + ext));
        if (info.isFile() && info.size > 0) return true;
      } catch {}
    }
  }
  return false;
}

async function readAntigravityLocalTranscript(chat, home) {
  const file = await findAntigravityTranscriptFile(chat, home);
  if (!file) return null;
  const cacheKey = `${file.path}:${file.mtimeMs}:${file.size}`;
  const cached = agyTranscriptCache.get(cacheKey);
  if (cached) {
    agyTranscriptCache.delete(cacheKey);
    agyTranscriptCache.set(cacheKey, cached);
    return cached;
  }
  let raw;
  try {
    raw = await readFile(file.path, 'utf8');
  } catch {
    return null;
  }
  const messages = [];
  let totalInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalOutputTokens = 0;
  let hasTokenStats = false;
  let pendingUserTs = 0;
  let lastTtftMs = null;
  let prevStepTs = 0;
  let lastThroughputTps = null;
  const numField = (line, key) => {
    const idx = line.indexOf(key);
    if (idx === -1) return null;
    const n = Number.parseInt(line.slice(idx + key.length, idx + key.length + 16), 10);
    return Number.isFinite(n) ? n : null;
  };
  let start = 0;
  while (start < raw.length) {
    let end = raw.indexOf('\n', start);
    if (end === -1) end = raw.length;
    const line = raw.slice(start, end);
    start = end + 1;
    if (line.length < 20) continue;
    const maybeUser = line.includes('"USER_INPUT"');
    const maybePlanner = !maybeUser && line.includes('"PLANNER_RESPONSE"');
    if (!maybeUser && !maybePlanner) continue;
    if (maybePlanner && !line.includes('"content"')) {
      const inT = numField(line, '"input_tokens":');
      const cacheT = numField(line, '"cache_read_tokens":');
      const outT = numField(line, '"output_tokens":');
      if (inT !== null) { totalInputTokens += inT; hasTokenStats = true; }
      if (cacheT !== null) { totalCacheReadTokens += cacheT; hasTokenStats = true; }
      if (outT !== null) { totalOutputTokens += outT; hasTokenStats = true; }
      continue;
    }
    const record = decode(line);
    if (!record || typeof record !== 'object') continue;
    const ts = record.created_at ? Date.parse(record.created_at) : NaN;
    if (record.type === 'USER_INPUT' && typeof record.content === 'string') {
      const body = extractAntigravityUserText(record.content);
      const imgs = extractAntigravityImages(record);
      const imgSuffix = imgs.map(img => `\n\n[图片 ${img.name}]\n路径: ${img.path}\n[图片结束]`).join('');
      const text = (body + imgSuffix).trim();
      if (text) {
        messages.push({ role: 'user', text });
        if (Number.isFinite(ts)) { pendingUserTs = ts; prevStepTs = ts; }
      }
    } else if (record.type === 'PLANNER_RESPONSE' && record.source !== 'SYSTEM') {
      if (Number.isFinite(record.input_tokens)) { totalInputTokens += record.input_tokens; hasTokenStats = true; }
      if (Number.isFinite(record.cache_read_tokens)) { totalCacheReadTokens += record.cache_read_tokens; hasTokenStats = true; }
      if (Number.isFinite(record.output_tokens)) { totalOutputTokens += record.output_tokens; hasTokenStats = true; }
      if (Number.isFinite(ts)) {
        if (pendingUserTs && ts >= pendingUserTs && ts - pendingUserTs <= 300_000) {
          lastTtftMs = ts - pendingUserTs;
          pendingUserTs = 0;
        }
        if (prevStepTs && ts > prevStepTs && ts - prevStepTs <= 120_000 && Number.isFinite(record.output_tokens) && record.output_tokens >= 20) {
          lastThroughputTps = record.output_tokens / ((ts - prevStepTs) / 1000);
        }
        prevStepTs = ts;
      }
      if (typeof record.content !== 'string') continue;
      const text = record.content.trim();
      if (!text) continue;
      const previous = messages.at(-1);
      if (previous?.role === 'assistant') {
        if (previous.text !== text && !previous.text.endsWith(text)) {
          previous.text += '\n\n' + text;
        }
      } else {
        messages.push({ role: 'assistant', text });
      }
    }
  }
  if (!messages.length) return null;
  const promptDenom = totalInputTokens + totalCacheReadTokens;
  const telemetry = (hasTokenStats || lastTtftMs !== null || lastThroughputTps !== null) ? {
    totalInputTokens,
    totalCacheReadTokens,
    totalOutputTokens,
    inputIncludesCache: false,
    cacheReadPct: promptDenom > 0 ? Math.min(100, Math.round((totalCacheReadTokens / promptDenom) * 100)) : null,
    ttftMs: lastTtftMs,
    throughputTps: lastThroughputTps,
    throughputEstimated: true,
  } : null;
  const bundle = { messages, telemetry };
  if (agyTranscriptCache.size >= AGY_TRANSCRIPT_MAX) {
    agyTranscriptCache.delete(agyTranscriptCache.keys().next().value);
  }
  agyTranscriptCache.set(cacheKey, bundle);
  return bundle;
}

function readOpenCodeNativeTelemetry(chat) {
  if (chat.source !== 'opencode' || !chat.library || !validId(chat.nativeId)) return null;
  const rows = query(chat.library, "SELECT data FROM session_message WHERE session_id=? AND type='assistant'", [chat.nativeId]);
  let totalInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalCacheWriteTokens = 0;
  let totalOutputTokens = 0;
  let hasStats = false;
  for (const row of rows) {
    const data = decode(row.data);
    const t = data?.tokens;
    if (!t || typeof t !== 'object') continue;
    if (Number.isFinite(t.input)) { totalInputTokens += t.input; hasStats = true; }
    if (Number.isFinite(t.output)) { totalOutputTokens += t.output; hasStats = true; }
    if (Number.isFinite(t.reasoning)) totalOutputTokens += t.reasoning;
    if (Number.isFinite(t.cache?.read)) { totalCacheReadTokens += t.cache.read; hasStats = true; }
    if (Number.isFinite(t.cache?.write)) totalCacheWriteTokens += t.cache.write;
  }
  if (!hasStats) return null;
  const denom = totalInputTokens + totalCacheReadTokens + totalCacheWriteTokens;
  return {
    totalInputTokens,
    totalCacheReadTokens,
    totalCacheWriteTokens,
    totalOutputTokens,
    inputIncludesCache: false,
    cacheReadPct: denom > 0 ? Math.min(100, Math.round((totalCacheReadTokens / denom) * 100)) : null,
  };
}

async function loadAntigravitySession(chat, agy, home) {
  const local = await readAntigravityLocalTranscript(chat, home);
  if (local?.messages?.length) return local;
  if (!agy || !home) return { messages: [], telemetry: null };

  const cacheKey = `${chat.source}:${chat.nativeId}`;
  const hit = agyReplayCache.get(cacheKey);
  if (hit) {
    const ttl = hit.messages.length ? AGY_REPLAY_TTL_MS : AGY_REPLAY_MISS_TTL_MS;
    if (Date.now() - hit.at < ttl) return { messages: hit.messages, telemetry: null };
    agyReplayCache.delete(cacheKey);
  }

  if (!(await hasAntigravityConversationStore(chat, home))) {
    agyReplayCache.set(cacheKey, { at: Date.now(), messages: [] });
    return { messages: [], telemetry: null };
  }

  const inflight = agyReplayInFlight.get(cacheKey);
  if (inflight) return { messages: await inflight, telemetry: null };

  const task = (async () => {
    const args = ['acp', '--sandbox', '--include-default-customizations=false'];
    if (chat.source === 'agy-ide') args.push('--app-data-dir', 'antigravity');
    const cwd = await nativeProject(chat.path, home) || home;
    const result = Promise.withResolvers();
    const messages = [];
    let previous;
    const process = worker(agy, args, {
      cwd,
      onMessage(message) {
        if (message.id === 1 && !message.method) {
          if (message.error || !message.result?.agentCapabilities?.loadSession) result.resolve([]);
          else process.send({ jsonrpc: '2.0', id: 2, method: 'session/load', params: { sessionId: chat.nativeId, cwd, mcpServers: [] } });
        } else if (message.id === 2 && !message.method) result.resolve(message.error ? [] : messages);
        else if (message.method === 'session/update' && message.params?.sessionId === chat.nativeId) {
          const update = message.params.update;
          const role = update?.sessionUpdate === 'user_message_chunk' ? 'user'
            : update?.sessionUpdate === 'agent_message_chunk' ? 'assistant' : null;
          const chunk = update?.content?.type === 'text' && update.content.text;
          if (!role || typeof chunk !== 'string' || !chunk) return;
          if (previous?.role === role) previous.text += chunk;
          else {
            previous = { role, text: chunk };
            messages.push(previous);
          }
        } else if (message.method && message.id !== undefined) {
          process.send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'History reader does not expose any client tools' } });
        }
      },
    });
    const fallback = new Promise(resolve => {
      process.done.then(() => resolve([]), () => resolve([]));
    });
    let timer;
    try {
      try {
        process.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } });
      } catch {
        return [];
      }
      const loaded = await Promise.race([
        result.promise,
        fallback,
        new Promise(resolve => { timer = setTimeout(() => resolve([]), AGY_REPLAY_TIMEOUT_MS); }),
      ]);
      agyReplayCache.delete(cacheKey);
      if (agyReplayCache.size >= AGY_REPLAY_MAX) agyReplayCache.delete(agyReplayCache.keys().next().value);
      agyReplayCache.set(cacheKey, { at: Date.now(), messages: loaded });
      return loaded;
    } finally {
      clearTimeout(timer);
      try { process.end(); } catch {}
      const stop = setTimeout(() => { void process.stop().catch(() => {}); }, 1000);
      stop.unref();
      void process.done.then(() => clearTimeout(stop), () => clearTimeout(stop));
    }
  })();

  agyReplayInFlight.set(cacheKey, task);
  try {
    return { messages: await task, telemetry: null };
  } finally {
    agyReplayInFlight.delete(cacheKey);
  }
}

async function readTailChunk(filePath, maxBytes = 262_144) {
  const fh = await open(filePath, 'r');
  try {
    const info = await fh.stat();
    const len = Math.min(info.size, maxBytes);
    const buf = Buffer.allocUnsafe(len);
    await fh.read(buf, 0, len, Math.max(0, info.size - len));
    return { text: buf.toString('utf8'), mtimeMs: info.mtimeMs, size: info.size };
  } finally {
    await fh.close();
  }
}

function getCachedNativeTelemetry(key) {
  const hit = nativeTelemetryCache.get(key);
  if (hit === undefined) return undefined;
  nativeTelemetryCache.delete(key);
  nativeTelemetryCache.set(key, hit);
  return hit;
}

function setCachedNativeTelemetry(key, value) {
  nativeTelemetryCache.delete(key);
  if (nativeTelemetryCache.size >= NATIVE_TELEMETRY_MAX) {
    nativeTelemetryCache.delete(nativeTelemetryCache.keys().next().value);
  }
  nativeTelemetryCache.set(key, value);
}

async function readCodexNativeTelemetry(chat) {
  if (chat.source !== 'codex' || !chat.log) return null;
  let info;
  try { info = await stat(chat.log); } catch { return null; }
  const cacheKey = `codex:${chat.log}:${info.mtimeMs}:${info.size}`;
  const hit = getCachedNativeTelemetry(cacheKey);
  if (hit !== undefined) return hit;
  let tail;
  try { tail = await readTailChunk(chat.log, 262_144); } catch { return null; }
  let total = null;
  for (const line of tail.text.split(/\r?\n/)) {
    if (!line.includes('"token_count"')) continue;
    const rec = decode(line);
    const usage = rec?.payload?.info?.total_token_usage;
    if (usage && typeof usage === 'object') total = usage;
  }
  if (!total) {
    setCachedNativeTelemetry(cacheKey, null);
    return null;
  }
  const totalInputTokens = Number(total.input_tokens) || 0;
  const totalCacheReadTokens = Number(total.cached_input_tokens) || 0;
  const totalOutputTokens = (Number(total.output_tokens) || 0) + (Number(total.reasoning_output_tokens) || 0);
  const denom = Math.max(totalInputTokens, totalCacheReadTokens);
  const result = denom > 0 || totalOutputTokens > 0 ? {
    totalInputTokens,
    totalCacheReadTokens,
    totalOutputTokens,
    inputIncludesCache: true,
    cacheReadPct: denom > 0 ? Math.min(100, Math.round((totalCacheReadTokens / denom) * 100)) : null,
  } : null;
  setCachedNativeTelemetry(cacheKey, result);
  return result;
}

async function readClaudeNativeTelemetry(chat) {
  if (chat.source !== 'claude-code' || !chat.log) return null;
  let info;
  try { info = await stat(chat.log); } catch { return null; }
  const cacheKey = `claude:${chat.log}:${info.mtimeMs}:${info.size}`;
  const hit = getCachedNativeTelemetry(cacheKey);
  if (hit !== undefined) return hit;
  const byMsg = new Map();
  const stream = createReadStream(chat.log, { encoding: 'utf8', highWaterMark: 256 * 1024 });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.includes('"input_tokens"')) continue;
      const rec = decode(line);
      const model = rec?.message?.model;
      const usage = rec?.message?.usage;
      if (!model || model === '<synthetic>' || !usage || typeof usage !== 'object') continue;
      const key = rec.message?.id || rec.uuid || `m:${byMsg.size}`;
      const prev = byMsg.get(key);
      const next = {
        inT: Number(usage.input_tokens) || 0,
        outT: Number(usage.output_tokens) || 0,
        cacheR: Number(usage.cache_read_input_tokens) || 0,
        cacheW: Number(usage.cache_creation_input_tokens) || 0,
      };
      byMsg.set(key, prev ? {
        inT: Math.max(prev.inT, next.inT),
        outT: Math.max(prev.outT, next.outT),
        cacheR: Math.max(prev.cacheR, next.cacheR),
        cacheW: Math.max(prev.cacheW, next.cacheW),
      } : next);
    }
  } catch {
    return null;
  } finally {
    lines.close();
    stream.destroy();
  }
  if (!byMsg.size) {
    setCachedNativeTelemetry(cacheKey, null);
    return null;
  }
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalCacheWriteTokens = 0;
  for (const e of byMsg.values()) {
    totalInputTokens += e.inT;
    totalOutputTokens += e.outT;
    totalCacheReadTokens += e.cacheR;
    totalCacheWriteTokens += e.cacheW;
  }
  const denom = totalInputTokens + totalCacheReadTokens + totalCacheWriteTokens;
  const result = {
    totalInputTokens,
    totalCacheReadTokens,
    totalCacheWriteTokens,
    totalOutputTokens,
    inputIncludesCache: false,
    cacheReadPct: denom > 0 ? Math.min(100, Math.round((totalCacheReadTokens / denom) * 100)) : null,
  };
  setCachedNativeTelemetry(cacheKey, result);
  return result;
}

async function readDeepSeekNativeTelemetry(chat) {
  if (!chat?.log || typeof zstdDecompressSync !== 'function') return null;
  let info;
  try { info = await stat(chat.log); } catch { return null; }
  const cacheKey = `deepseek:${chat.log}:${info.mtimeMs}:${info.size}`;
  const cached = getCachedNativeTelemetry(cacheKey);
  if (cached !== undefined) return cached;
  let rawText = '';
  try { rawText = zstdDecompressSync(await readFile(chat.log)).toString('utf8'); } catch { return null; }
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let requests = 0;
  let lastModel = '';
  for (const line of rawText.split(/\r?\n/)) {
    if (!line) continue;
    const rec = decode(line);
    if (!rec || typeof rec !== 'object') continue;
    if (rec.type === 'request/context' && rec.data?.model) {
      lastModel = rec.data.provider ? `${rec.data.provider}/${rec.data.model}` : String(rec.data.model);
    } else if (rec.type === 'request/header' && rec.data?.header?.config?.model) {
      const cfg = rec.data.header.config;
      lastModel = cfg.provider ? `${cfg.provider}/${cfg.model}` : String(cfg.model);
    } else if (rec.type === 'assistant/message' && rec.data?.usage) {
      const u = rec.data.usage;
      const inT = Number(u.inputTokens ?? 0) || 0;
      const outT = Number(u.outputTokens ?? 0) || 0;
      const cacheT = Number(u.cacheReadTokens ?? 0) || 0;
      if (inT || outT || cacheT) {
        inputTokens += inT;
        outputTokens += outT;
        cacheReadTokens += cacheT;
        requests += 1;
      }
    }
  }
  const result = requests > 0 ? {
    totalTokens: inputTokens + outputTokens + cacheReadTokens,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    requests,
    model: lastModel || null,
  } : null;
  setCachedNativeTelemetry(cacheKey, result);
  return result;
}

export async function readNativeHistory(chat, before, { agy, home } = {}) {
  const antigravity = chat.source.startsWith('agy-');
  if (typeof before === 'number' && before <= 0) {
    return { items: [], next: null, partial: antigravity, telemetry: null };
  }
  const replay = antigravity ? await loadAntigravitySession(chat, agy, home) : { messages: [], telemetry: null };
  const telemetry = replay.telemetry
    || (chat.source === 'opencode' ? readOpenCodeNativeTelemetry(chat)
      : chat.source === 'codex' ? await readCodexNativeTelemetry(chat)
      : chat.source === 'claude-code' ? await readClaudeNativeTelemetry(chat)
      : chat.source === 'deepseek' ? await readDeepSeekNativeTelemetry(chat)
      : null);
  const pageSize = 40;
  const page = [];
  let count = 0;
  for await (const item of replay.messages.length ? replay.messages : transcript(chat)) {
    if (!item) continue;
    page[count % pageSize] = item;
    count++;
    if (count === before) break;
  }
  // The cursor marks the oldest visible ordinal, so later appends don't move older pages.
  const split = count >= pageSize ? count % pageSize : 0;
  return { items: [...page.slice(split), ...page.slice(0, split)], next: count > pageSize ? count - pageSize : null,
    partial: antigravity && !replay.messages.length, telemetry };
}

export function readNativeCodexChanges(chat) {
  if (chat.source !== 'codex' || !chat.library) return [];
  const turns = new Map();
  const rows = query(chat.library, "SELECT turn_id,item_json FROM thread_items WHERE thread_id=? AND item_type='fileChange' ORDER BY rollout_ordinal", [chat.nativeId]);
  for (const row of rows) {
    const item = decode(row.item_json);
    if (!Array.isArray(item?.changes) || item.status === 'declined' || item.status === 'failed') continue;
    if (!turns.has(row.turn_id)) turns.set(row.turn_id, new Map());
    for (const change of item.changes) {
      if (typeof change.path !== 'string') continue;
      const entry = { path: change.path, patch: { text: typeof change.diff === 'string' ? change.diff : '' } };
      turns.get(row.turn_id).set(change.path, entry);
    }
  }
  return [...turns].map(([id, files]) => ({ id, files: [...files.values()] }));
}

export async function nativeTranscriptSeed(chat, runtime) {
  const items = [];
  let length = 0;
  const antigravity = chat.source.startsWith('agy-');
  const replay = antigravity ? await loadAntigravitySession(chat, runtime?.agy, runtime?.home) : { messages: [] };
  for await (const item of replay.messages.length ? replay.messages : transcript(chat)) {
    if (!item) continue;
    items.push({ role: item.role, text: item.text.slice(-20000) });
    length += items.at(-1).text.length;
    while (length > 60000 || items.length > 80) length -= items.shift().text.length;
  }
  return items;
}



import { z } from 'zod';
import { agents } from './store.mjs';
import { cleanChatTitle } from './history-classifier.mjs';

export const searchConversationsInputSchema = z.object({
  query: z.string().trim().min(1).max(200),
  agent: z.enum(agents).optional(),
  workspaceId: z.string().max(120).optional(),
  archived: z.enum(['exclude', 'include', 'only']).default('exclude'),
  limit: z.number().int().min(1).max(100).default(40),
});

function collapseWhitespace(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

export function buildSnippet(rawText, query, radius = 48) {
  const text = collapseWhitespace(rawText);
  if (!text) return null;
  const q = String(query || '').trim().toLocaleLowerCase();
  if (!q) return null;
  const idx = text.toLocaleLowerCase().indexOf(q);
  if (idx < 0) return null;
  const rawStart = Math.max(0, idx - radius);
  const rawEnd = Math.min(text.length, idx + q.length + radius);
  const prefix = rawStart > 0 ? '…' : '';
  const suffix = rawEnd < text.length ? '…' : '';
  const snippet = `${prefix}${text.slice(rawStart, rawEnd)}${suffix}`;
  const matchStart = prefix.length + (idx - rawStart);
  const matchEnd = matchStart + q.length;
  return { snippet, matchStart, matchEnd };
}

function findBestFieldMatch(fields, query) {
  for (const [field, value] of fields) {
    const hit = buildSnippet(value, query);
    if (hit) return { field, ...hit };
  }
  return null;
}

export async function searchConversations({
  jobs = [],
  nativeChats = [],
  archives = {},
  titleMap = {},
  workspaces = [],
  readNativeTurns = null,
  nativeTurnScanLimit = 40,
}, rawInput) {
  const input = searchConversationsInputSchema.parse(rawInput);
  const q = input.query.toLocaleLowerCase();
  const wsById = new Map((workspaces || []).map(ws => [ws.id, ws]));
  const matches = [];
  const hitsPerConv = new Map();
  const maxHitsPerConv = 2;

  const archivedFilter = archived => {
    if (input.archived === 'only') return archived;
    if (input.archived === 'exclude') return !archived;
    return true;
  };

  // Track which native chats have already been continued as managed jobs.
  const continuedNativeIds = new Set();
  const managedSessionIds = new Set();
  const orderedJobs = [...jobs].filter(job => job && !job.sideQuestion)
    .sort((a, b) => String(b.updated || b.created || '').localeCompare(String(a.updated || a.created || '')));

  // Pre-compute canonical conversation title and archive status per managed conversation.
  const convTitle = new Map();
  const convFirstPrompt = new Map();
  const convTurnIds = new Map();
  for (let i = orderedJobs.length - 1; i >= 0; i--) {
    const job = orderedJobs[i];
    const convKey = job.conversationId || job.id;
    if (!convFirstPrompt.has(convKey) && job.title) convFirstPrompt.set(convKey, job.title);
    if (!convTurnIds.has(convKey)) convTurnIds.set(convKey, []);
    convTurnIds.get(convKey).push(job.id);
    if (job.importedFrom) continuedNativeIds.add(job.importedFrom);
    if (job.sessionId) managedSessionIds.add(String(job.sessionId).trim());
  }
  for (const [convKey, fallback] of convFirstPrompt.entries()) {
    convTitle.set(convKey, titleMap?.[convKey] || fallback || '未命名对话');
  }

  for (const job of orderedJobs) {
    if (input.agent && job.agent !== input.agent) continue;
    if (input.workspaceId && job.workspaceId !== input.workspaceId) continue;
    const convKey = job.conversationId || job.id;
    const isArchived = archives?.[convKey] === true;
    if (!archivedFilter(isArchived)) continue;
    const used = hitsPerConv.get(convKey) || 0;
    if (used >= maxHitsPerConv) continue;

    const title = convTitle.get(convKey) || job.title || '未命名对话';
    const hit = findBestFieldMatch([
      ['output', job.output],
      ['prompt', job.prompt],
      ['error', job.error],
      ['title', used === 0 ? title : ''],
    ], q);
    if (!hit) continue;

    hitsPerConv.set(convKey, used + 1);
    const turnIds = convTurnIds.get(convKey) || [];
    const turnIndex = Math.max(0, turnIds.indexOf(job.id));
    const ws = wsById.get(job.workspaceId);
    const score = (hit.field === 'title' ? 20 : hit.field === 'prompt' ? 12 : hit.field === 'output' ? 10 : 6);
    matches.push({
      id: `job:${job.id}`,
      managed: true,
      agent: job.agent,
      conversationId: convKey,
      turnId: job.id,
      turnIndex,
      workspaceId: job.workspaceId || '',
      workspaceName: job.workspaceName || ws?.name || '',
      title,
      archived: isArchived,
      field: hit.field,
      snippet: hit.snippet,
      matchStart: hit.matchStart,
      matchEnd: hit.matchEnd,
      updated: job.updated || job.created || '',
      score,
    });
  }

  let scannedNativeBodies = 0;
  const orderedNative = [...nativeChats]
    .sort((a, b) => String(b.updated || b.created || '').localeCompare(String(a.updated || a.created || '')));
  for (const chat of orderedNative) {
    if (!chat?.id) continue;
    const rawNativeId = String(chat.nativeId || chat.sessionId || '').trim();
    const strippedId = String(chat.id || '').replace(/^native-[a-z]+-/i, '').trim();
    if (continuedNativeIds.has(chat.id) || (rawNativeId && managedSessionIds.has(rawNativeId)) || (strippedId && managedSessionIds.has(strippedId))) {
      continue;
    }
    if (input.agent && chat.agent !== input.agent) continue;
    if (input.workspaceId && chat.workspaceId !== input.workspaceId) continue;
    const isArchived = archives?.[chat.id] ?? Boolean(chat.archived);
    if (!archivedFilter(isArchived)) continue;
    const title = titleMap?.[chat.id] || cleanChatTitle(chat.title, chat.preview, chat.title || '未命名对话');

    let hit = findBestFieldMatch([
      ['preview', chat.preview],
      ['title', title],
    ], q);
    let turnIndex = -1;
    let field = hit?.field || '';

    if (!hit && typeof readNativeTurns === 'function' && scannedNativeBodies < nativeTurnScanLimit) {
      scannedNativeBodies += 1;
      try {
        const turns = await readNativeTurns(chat);
        if (Array.isArray(turns)) {
          for (let i = turns.length - 1; i >= 0; i--) {
            const turn = turns[i];
            const found = findBestFieldMatch([
              ['prompt', turn?.prompt],
              ['output', turn?.output],
              ['text', turn?.text],
            ], q);
            if (found) {
              hit = found;
              field = found.field === 'text' ? 'output' : found.field;
              turnIndex = i;
              break;
            }
          }
        }
      } catch {
        // Skip unreadable native history files
      }
    }

    if (!hit) continue;
    matches.push({
      id: `native:${chat.id}`,
      managed: false,
      agent: chat.agent,
      conversationId: chat.id,
      nativeId: chat.id,
      turnId: '',
      turnIndex,
      workspaceId: chat.workspaceId || '',
      workspaceName: chat.workspaceName || '',
      title,
      archived: isArchived,
      field: field || hit.field,
      snippet: hit.snippet,
      matchStart: hit.matchStart,
      matchEnd: hit.matchEnd,
      updated: chat.updated || chat.created || '',
      score: hit.field === 'title' ? 18 : 8,
    });
  }

  matches.sort((a, b) => (b.score - a.score) || String(b.updated || '').localeCompare(String(a.updated || '')));
  return {
    query: input.query,
    total: matches.length,
    results: matches.slice(0, input.limit).map(({ score: _score, ...rest }) => rest),
  };
}

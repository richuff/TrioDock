import { open, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function appendStreamSegment(current, delta, needsBreak = false, maxResult = 120000) {
  const chunk = typeof delta === 'string' ? delta : '';
  if (!chunk) return current;
  let sep = '';
  if (needsBreak && current) {
    if (!current.endsWith('\n') && !chunk.startsWith('\n')) sep = '\n\n';
    else if (current.endsWith('\n') && !current.endsWith('\n\n') && !chunk.startsWith('\n')) sep = '\n';
  }
  return (current + sep + chunk).slice(-maxResult);
}

/**
 * Accumulates multi-step streaming assistant text for Claude / CodeBuddy stream-json protocols.
 * Keeps distinct assistant turns separated by blank lines and reconciles full `assistant` frames
 * without permanently blocking later turns once a delta has been seen.
 */
export function createTurnTextAccumulator(maxResult = 120000) {
  const completed = [];
  let activeId = null;
  let activeText = '';
  let lastOutput = '';

  const render = () => {
    const parts = [];
    for (const entry of completed) {
      if (entry.text) parts.push(entry.text);
    }
    if (activeText) {
      const segment = parts.length ? activeText.replace(/^\n+/, '') : activeText;
      if (segment) parts.push(segment);
    }
    lastOutput = parts.join('\n\n').slice(-maxResult);
    return lastOutput;
  };

  const commitActive = () => {
    const trimmed = activeText.trim();
    activeText = '';
    if (!trimmed) return;
    const existing = activeId ? completed.find(item => item.id === activeId) : null;
    if (existing) {
      if (trimmed.length >= existing.text.length) existing.text = trimmed;
    } else {
      completed.push({ id: activeId, text: trimmed });
    }
  };

  return {
    startMessage(id) {
      const nextId = typeof id === 'string' && id ? id : null;
      if (nextId && nextId === activeId) return;
      commitActive();
      activeId = nextId;
    },
    markTurnBoundary() {
      commitActive();
      activeId = null;
    },
    appendDelta(delta) {
      if (typeof delta !== 'string' || !delta) return null;
      activeText += delta;
      return render();
    },
    completeAssistant(id, contentBlocks) {
      const msgId = typeof id === 'string' && id ? id : activeId;
      const texts = [];
      for (const item of contentBlocks || []) {
        if (item?.type === 'text' && typeof item.text === 'string' && item.text.trim()) {
          texts.push(item.text.trim());
        }
      }
      const full = texts.join('\n\n');
      if (!full) return null;
      if ((msgId && msgId === activeId) || (!msgId && activeText)) {
        activeText = '';
      }
      const existing = msgId ? completed.find(item => item.id === msgId) : null;
      if (existing) {
        if (full === existing.text || existing.text.startsWith(full)) {
          // Keep existing equal or more complete text for the same message id.
        } else if (full.startsWith(existing.text)) {
          existing.text = full;
        } else {
          existing.text = `${existing.text}\n\n${full}`;
        }
      } else {
        const prev = completed.at(-1);
        if (prev && prev.id === null && (prev.text === full || full.startsWith(prev.text))) {
          prev.id = msgId || null;
          prev.text = full;
        } else {
          completed.push({ id: msgId || null, text: full });
        }
      }
      if (msgId && msgId === activeId) activeId = null;
      return render();
    },
    value() {
      return lastOutput;
    },
  };
}

/**
 * Best-effort extraction of Antigravity turn token usage (input, cache read, output)
 * from local brain transcript_full.jsonl after a turn completes.
 */
export async function readAntigravityTurnCost(sessionId, sinceMs, home = homedir()) {
  if (!sessionId || typeof sessionId !== 'string' || !/^[\w-]{1,120}$/.test(sessionId)) return null;
  const numField = (line, key) => {
    const idx = line.indexOf(key);
    if (idx === -1) return null;
    const n = Number.parseInt(line.slice(idx + key.length, idx + key.length + 16), 10);
    return Number.isFinite(n) ? n : null;
  };
  for (const folder of ['antigravity-cli', 'antigravity']) {
    const filePath = join(home, '.gemini', folder, 'brain', sessionId, '.system_generated', 'logs', 'transcript_full.jsonl');
    try {
      const info = await stat(filePath);
      if (!info.isFile() || info.size === 0 || info.size > 128 * 1024 * 1024) continue;
      const TAIL_BYTES = 4 * 1024 * 1024;
      let raw;
      if (info.size > TAIL_BYTES) {
        const fh = await open(filePath, 'r');
        try {
          const buf = Buffer.allocUnsafe(TAIL_BYTES);
          const { bytesRead } = await fh.read(buf, 0, TAIL_BYTES, info.size - TAIL_BYTES);
          raw = buf.subarray(0, bytesRead).toString('utf8');
          const firstNl = raw.indexOf('\n');
          if (firstNl !== -1) raw = raw.slice(firstNl + 1);
        } finally {
          await fh.close();
        }
      } else {
        raw = await readFile(filePath, 'utf8');
      }
      let inputTokens = 0;
      let cacheReadTokens = 0;
      let outputTokens = 0;
      let matched = false;
      let start = 0;
      while (start < raw.length) {
        let end = raw.indexOf('\n', start);
        if (end === -1) end = raw.length;
        const line = raw.slice(start, end);
        start = end + 1;
        if (line.length < 30 || !line.includes('"PLANNER_RESPONSE"')) continue;
        if (sinceMs) {
          const tsIdx = line.indexOf('"created_at":"');
          if (tsIdx !== -1) {
            const ts = Date.parse(line.slice(tsIdx + 14, tsIdx + 44).split('"')[0]);
            if (Number.isFinite(ts) && ts + 2000 < sinceMs) continue;
          }
        }
        const inT = numField(line, '"input_tokens":');
        const cacheT = numField(line, '"cache_read_tokens":');
        const outT = numField(line, '"output_tokens":');
        if (inT !== null) { inputTokens += inT; matched = true; }
        if (cacheT !== null) { cacheReadTokens += cacheT; matched = true; }
        if (outT !== null) { outputTokens += outT; matched = true; }
      }
      if (matched) {
        return {
          credits: null,
          inputTokens,
          outputTokens,
          cacheReadTokens,
          inputIncludesCache: false,
        };
      }
    } catch {}
  }
  return null;
}


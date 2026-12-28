const CJK_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF\u3040-\u30FF]/g;

export function estimateTokenCount(text) {
  if (typeof text !== 'string' || !text) return 0;
  const cjk = (text.match(CJK_RE) || []).length;
  const rest = text.length - cjk;
  return Math.max(1, Math.round(cjk * 0.72 + rest * 0.28));
}

export function formatTtft(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return rem > 0 ? `${mins}m${rem}s` : `${mins}m`;
}

export function formatThroughput(tps, estimated = false) {
  if (!Number.isFinite(tps) || tps <= 0) return '';
  const rounded = tps >= 100 ? Math.round(tps) : tps >= 10 ? Math.round(tps) : Number(tps.toFixed(1));
  return `${estimated ? '~' : ''}${rounded}/s`;
}

function promptTokensForCost(cost, agent) {
  if (!cost || typeof cost !== 'object') return { promptTotal: 0, cacheRead: 0, hasCacheStat: false };
  const input = Number.isFinite(cost.inputTokens) ? Math.max(0, cost.inputTokens) : 0;
  const cacheRead = Number.isFinite(cost.cacheReadTokens) ? Math.max(0, cost.cacheReadTokens) : 0;
  const cacheWrite = Number.isFinite(cost.cacheWriteTokens) ? Math.max(0, cost.cacheWriteTokens) : 0;
  const hasCacheStat = Number.isFinite(cost.cacheReadTokens) || Number.isFinite(cost.inputTokens);
  if (!hasCacheStat) return { promptTotal: 0, cacheRead: 0, hasCacheStat: false };

  const includesCache = typeof cost.inputIncludesCache === 'boolean'
    ? cost.inputIncludesCache
    : (agent === 'codebuddy' || agent === 'codex');

  if (includesCache) {
    return { promptTotal: Math.max(input, cacheRead), cacheRead, hasCacheStat: true };
  }
  return { promptTotal: input + cacheRead + cacheWrite, cacheRead, hasCacheStat: true };
}

/**
 * Computes composer inline telemetry (TTFT / throughput / cumulative cache read %)
 * from active + completed TrioDock turns and optional imported native history telemetry.
 */
export function computeSessionTelemetry({ agent, turns = [], nativeTelemetry = null, nowMs = Date.now() } = {}) {
  let totalPromptInput = 0;
  let totalCacheRead = 0;
  let totalOutputTokens = 0;
  let hasCacheStat = false;

  if (nativeTelemetry && typeof nativeTelemetry === 'object') {
    const base = promptTokensForCost({
      inputTokens: nativeTelemetry.totalInputTokens,
      cacheReadTokens: nativeTelemetry.totalCacheReadTokens,
      cacheWriteTokens: nativeTelemetry.totalCacheWriteTokens,
      inputIncludesCache: nativeTelemetry.inputIncludesCache,
    }, agent);
    if (base.hasCacheStat) {
      totalPromptInput += base.promptTotal;
      totalCacheRead += base.cacheRead;
      hasCacheStat = true;
    }
    if (Number.isFinite(nativeTelemetry.totalOutputTokens)) {
      totalOutputTokens += nativeTelemetry.totalOutputTokens;
    }
  }

  for (const turn of turns) {
    const c = turn?.cost;
    if (!c) continue;
    const part = promptTokensForCost(c, turn.agent || agent);
    if (part.hasCacheStat) {
      totalPromptInput += part.promptTotal;
      totalCacheRead += part.cacheRead;
      hasCacheStat = true;
    }
    if (Number.isFinite(c.outputTokens)) totalOutputTokens += c.outputTokens;
  }

  let cacheReadPct = null;
  if (hasCacheStat && totalPromptInput > 0) {
    cacheReadPct = Math.min(100, Math.max(0, Math.round((totalCacheRead / totalPromptInput) * 100)));
  } else if (Number.isFinite(nativeTelemetry?.cacheReadPct)) {
    cacheReadPct = Math.min(100, Math.max(0, Math.round(nativeTelemetry.cacheReadPct)));
  }

  let ttftMs = null;
  let ttftLive = false;
  let throughputTps = null;
  let throughputEstimated = false;
  let lastTurnOutputTokens = null;
  let lastTurnGenMs = null;

  const latestTurn = turns.length ? turns[turns.length - 1] : null;
  const isRunning = Boolean(latestTurn && ['running', 'approval', 'stopping'].includes(latestTurn.state));

  if (isRunning) {
    const tel = latestTurn.telemetry || {};
    const startedMs = Number.isFinite(tel.startedAt)
      ? tel.startedAt
      : (latestTurn.started ? Date.parse(latestTurn.started) : NaN);
    if (Number.isFinite(tel.ttftMs) && tel.ttftMs >= 0) {
      ttftMs = tel.ttftMs;
    } else if (Number.isFinite(startedMs) && nowMs >= startedMs) {
      ttftMs = nowMs - startedMs;
      ttftLive = true;
    }

    const estTok = Number.isFinite(tel.estOutputTokens) && tel.estOutputTokens > 0
      ? tel.estOutputTokens
      : estimateTokenCount(latestTurn.output || '');
    const activeMs = Number.isFinite(tel.streamActiveMs) ? tel.streamActiveMs : 0;
    if (estTok >= 4 && activeMs >= 200) {
      throughputTps = estTok / (activeMs / 1000);
      throughputEstimated = true;
      lastTurnOutputTokens = estTok;
      lastTurnGenMs = activeMs;
    }
  } else {
    // Walk backward to find the most recent turn with TTFT / throughput
    for (let i = turns.length - 1; i >= 0; i--) {
      const turn = turns[i];
      const tel = turn?.telemetry;
      const c = turn?.cost;
      if (ttftMs === null && Number.isFinite(tel?.ttftMs) && tel.ttftMs >= 0) {
        ttftMs = tel.ttftMs;
      }
      if (throughputTps === null) {
        const exactOut = Number.isFinite(c?.outputTokens) && c.outputTokens > 0 ? c.outputTokens : null;
        const estOut = Number.isFinite(tel?.estOutputTokens) && tel.estOutputTokens > 0
          ? tel.estOutputTokens
          : (turn?.output ? estimateTokenCount(turn.output) : null);
        const streamMs = Number.isFinite(tel?.streamActiveMs) && tel.streamActiveMs >= 150 ? tel.streamActiveMs : null;
        const apiMs = Number.isFinite(c?.durationApiMs) && c.durationApiMs >= 150 ? c.durationApiMs : null;
        const durMs = Number.isFinite(c?.durationMs) && c.durationMs >= 150
          ? c.durationMs
          : (Number.isFinite(tel?.durationMs) && tel.durationMs >= 150 ? tel.durationMs : null);
        const totalGenMs = apiMs || durMs;
        const rawStreamTps = exactOut && streamMs ? exactOut / (streamMs / 1000) : null;
        if (exactOut && totalGenMs && (rawStreamTps === null || rawStreamTps > 600)) {
          throughputTps = exactOut / (totalGenMs / 1000);
          throughputEstimated = false;
          lastTurnOutputTokens = exactOut;
          lastTurnGenMs = totalGenMs;
        } else if (exactOut && streamMs && rawStreamTps !== null && rawStreamTps <= 600) {
          throughputTps = rawStreamTps;
          throughputEstimated = false;
          lastTurnOutputTokens = exactOut;
          lastTurnGenMs = streamMs;
        } else if (estOut && estOut >= 4 && streamMs) {
          throughputTps = estOut / (streamMs / 1000);
          throughputEstimated = true;
          lastTurnOutputTokens = estOut;
          lastTurnGenMs = streamMs;
        }
      }
      if (ttftMs !== null && throughputTps !== null) break;
    }
  }

  // Fallback to imported native telemetry when local TrioDock turns haven't populated them
  if (ttftMs === null && Number.isFinite(nativeTelemetry?.ttftMs) && nativeTelemetry.ttftMs >= 0) {
    ttftMs = nativeTelemetry.ttftMs;
  }
  if (throughputTps === null && Number.isFinite(nativeTelemetry?.throughputTps) && nativeTelemetry.throughputTps > 0) {
    throughputTps = nativeTelemetry.throughputTps;
    throughputEstimated = Boolean(nativeTelemetry.throughputEstimated);
  }

  const hasAny = ttftMs !== null || throughputTps !== null || cacheReadPct !== null;
  return {
    hasAny,
    ttftMs,
    ttftLive,
    throughputTps,
    throughputEstimated,
    cacheReadPct,
    totalCacheRead,
    totalPromptInput,
    totalOutputTokens,
    lastTurnOutputTokens,
    lastTurnGenMs,
  };
}

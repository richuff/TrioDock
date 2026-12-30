import { Worker } from 'node:worker_threads';
import { collectContextStats } from './context-stats.mjs';

let worker = null;
let seq = 0;
const pending = new Map();
const inFlight = new Map();

function resetWorker(err) {
  if (worker) {
    try { worker.terminate(); } catch { /* ignore */ }
    worker = null;
  }
  for (const [, entry] of pending) {
    entry.reject(err || new Error('context-stats worker reset'));
  }
  pending.clear();
}

function getWorker() {
  if (worker) return worker;
  try {
    const cleanArgv = (process.execArgv || []).filter(a => !a.startsWith('--input-type'));
    const w = new Worker(new URL('./context-stats-worker.mjs', import.meta.url), { execArgv: cleanArgv });
    w.unref?.();
    w.on('message', msg => {
      const entry = pending.get(msg?.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.ok) entry.resolve(msg.value);
      else entry.reject(new Error(msg.error || 'contextStats worker error'));
    });
    w.on('error', err => resetWorker(err));
    w.on('exit', code => {
      if (code !== 0 || pending.size > 0) resetWorker(new Error(`contextStats worker exited (${code})`));
      else worker = null;
    });
    worker = w;
    return w;
  } catch {
    return null;
  }
}

export function collectContextStatsAsync(options = {}) {
  const safeOpts = options && typeof options === 'object' ? options : {};
  const dedupKey = JSON.stringify({
    h: safeOpts.home || '',
    d: Number(safeOpts.days) || 0,
    e: String(safeOpts.engine || 'all').toLowerCase(),
    s: String(safeOpts.sessionId || '').trim(),
    c: Boolean(safeOpts.compact),
    f: Boolean(safeOpts.force),
    cp: String(safeOpts.codexProfile || ''),
  });
  if (!safeOpts.force && inFlight.has(dedupKey)) return inFlight.get(dedupKey);

  const run = new Promise((resolve, reject) => {
    const w = getWorker();
    if (!w) {
      try { resolve(collectContextStats(safeOpts)); } catch (err) { reject(err); }
      return;
    }
    const id = ++seq;
    pending.set(id, { resolve, reject });
    try {
      w.postMessage({ id, options: safeOpts });
    } catch (err) {
      pending.delete(id);
      try { resolve(collectContextStats(safeOpts)); } catch (syncErr) { reject(syncErr || err); }
    }
  }).finally(() => {
    if (inFlight.get(dedupKey) === run) inFlight.delete(dedupKey);
  });

  inFlight.set(dedupKey, run);
  return run;
}

if (typeof process !== 'undefined' && typeof process.once === 'function') {
  process.once('beforeExit', () => {
    if (worker && pending.size === 0) {
      try { worker.terminate(); } catch { /* ignore */ }
      worker = null;
    }
  });
}

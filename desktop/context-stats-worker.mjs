import { parentPort } from 'node:worker_threads';
import { collectContextStats } from './context-stats.mjs';

if (parentPort) {
  parentPort.on('message', msg => {
    const id = msg?.id;
    try {
      const value = collectContextStats(msg?.options || {});
      parentPort.postMessage({ id, ok: true, value });
    } catch (err) {
      parentPort.postMessage({ id, ok: false, error: err?.message || String(err) });
    }
  });
}

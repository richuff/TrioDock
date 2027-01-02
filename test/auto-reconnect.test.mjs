import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('server SSE keepalive emits named ping events so clients can detect half-open sockets', () => {
  const httpMjs = readFileSync(new URL('../server/http.mjs', import.meta.url), 'utf8');
  assert.match(httpMjs, /event:\s*ping\\ndata:\s*\{\}\\n\\n/);
  assert.doesNotMatch(httpMjs, /safeBroadcast\(['"]:\s*ping/);
});

test('web EventSource client handles online/offline/visibilitychange/pageshow and heartbeat watchdog', () => {
  const apiTs = readFileSync(new URL('../src/client/api.ts', import.meta.url), 'utf8');
  assert.match(apiTs, /addEventListener\(['"]online['"]/);
  assert.match(apiTs, /addEventListener\(['"]offline['"]/);
  assert.match(apiTs, /addEventListener\(['"]pageshow['"]/);
  assert.match(apiTs, /addEventListener\(['"]visibilitychange['"]/);
  assert.match(apiTs, /addEventListener\(['"]ping['"]/);
  assert.match(apiTs, /heartbeatTimer\s*=\s*setInterval/);
  assert.match(apiTs, /source\.onerror\s*=\s*\(\)\s*=>\s*\{[\s\S]*?scheduleReconnect\(\)/);
});

test('main snapshot loop retries after network errors and resyncs on reconnect lifecycle events', () => {
  const mainJsx = readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8');
  assert.match(mainJsx, /retryTimer\s*=\s*setTimeout/);
  assert.match(mainJsx, /window\.addEventListener\(['"]online['"],\s*onNetworkRecover\)/);
  assert.match(mainJsx, /window\.addEventListener\(['"]pageshow['"],\s*onNetworkRecover\)/);
  assert.match(mainJsx, /document\.addEventListener\(['"]visibilitychange['"],\s*onVisibilityRecover\)/);
});

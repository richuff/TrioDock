import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  callAgyBrowser,
  launchExternalBrowser,
  probeAgyBrowserStatus,
  resolveBrowserChoice,
} from '../desktop/browser-bridge.mjs';

test('resolveBrowserChoice defaults to chrome, respects explicit edge/chrome, and falls back when missing', () => {
  const both = { chrome: 'C:\\chrome.exe', edge: 'C:\\msedge.exe' };
  assert.deepEqual(resolveBrowserChoice('', 'chrome', both), { browser: 'chrome', path: 'C:\\chrome.exe', fallback: false });
  assert.deepEqual(resolveBrowserChoice(undefined, undefined, both), { browser: 'chrome', path: 'C:\\chrome.exe', fallback: false });
  assert.deepEqual(resolveBrowserChoice('edge', 'chrome', both), { browser: 'edge', path: 'C:\\msedge.exe', fallback: false });
  assert.deepEqual(resolveBrowserChoice('', 'edge', both), { browser: 'edge', path: 'C:\\msedge.exe', fallback: false });
  assert.deepEqual(resolveBrowserChoice('chrome', 'chrome', { chrome: '', edge: 'C:\\msedge.exe' }), { browser: 'edge', path: 'C:\\msedge.exe', fallback: true });
});

test('launchExternalBrowser rejects non-http schemes and launches chosen browser detached', async () => {
  await assert.rejects(() => launchExternalBrowser('file:///etc/passwd'), /http/);
  const calls = [];
  const res = await launchExternalBrowser('https://example.com', {
    browser: 'edge',
    installed: { chrome: 'C:\\chrome.exe', edge: 'C:\\msedge.exe' },
    spawnImpl: (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { unref() {} };
    },
  });
  assert.equal(res.browser, 'edge');
  assert.equal(res.opened, true);
  assert.equal(calls[0].cmd, 'C:\\msedge.exe');
  assert.deepEqual(calls[0].args, ['https://example.com/']);

  calls.length = 0;
  const def = await launchExternalBrowser('https://example.com', {
    installed: { chrome: 'C:\\chrome.exe', edge: 'C:\\msedge.exe' },
    spawnImpl: (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { unref() {} };
    },
  });
  assert.equal(def.browser, 'chrome');
  assert.equal(calls[0].cmd, 'C:\\chrome.exe');
});

test('callAgyBrowser speaks bridge.json HTTP protocol and saves screenshots to disk', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'td-agy-browser-'));
  const token = 'test-bridge-token-123';
  const server = http.createServer((req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      res.setHeader('content-type', 'application/json');
      if (parsed.action === 'status') {
        res.end(JSON.stringify({ ok: true, result: { controlEnabled: true, activeTab: { id: 1, title: 'Demo' } } }));
      } else if (parsed.action === 'screenshot') {
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
        res.end(JSON.stringify({ ok: true, result: { base64: png.toString('base64'), mode: 'tab', tab: { id: 1 } } }));
      } else {
        res.end(JSON.stringify({ ok: true, result: { echoed: parsed } }));
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const missing = await probeAgyBrowserStatus({ stateDir: dir });
  assert.equal(missing.connected, false);
  assert.equal(missing.bridgePresent, false);

  const addr = server.address();
  writeFileSync(join(dir, 'bridge.json'), JSON.stringify({ port: addr.port, token }), 'utf8');

  const status = await probeAgyBrowserStatus({ stateDir: dir });
  assert.equal(status.connected, true);
  assert.equal(status.controlEnabled, true);

  const shot = await callAgyBrowser('browser_screenshot', {}, { stateDir: dir });
  assert.ok(shot.savedPath && existsSync(shot.savedPath));
  assert.ok(shot.bytes > 0);
});

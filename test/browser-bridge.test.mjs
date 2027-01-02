import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createConnection } from 'node:net';
import { randomUUID } from 'node:crypto';
import { createIdentity, listenBridge, matchToken } from '../desktop/bridge.mjs';
import { createSidebarBrowserController } from '../desktop/sidebar-browser-ctl.mjs';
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

  const shot = await callAgyBrowser('browser_screenshot', { outputPath: '../../escape.txt' }, { stateDir: dir });
  assert.ok(shot.savedPath && existsSync(shot.savedPath));
  assert.ok(shot.bytes > 0);
  assert.ok(shot.savedPath.startsWith(join(dir, 'screenshots')));
  assert.ok(shot.savedPath.endsWith('.png'));

  // Silent non-focus-stealing defaults
  const tabRes = await callAgyBrowser('browser_new_tab', { url: 'https://example.com' }, { stateDir: dir });
  assert.equal(tabRes.echoed.params.active, false);
  const switchRes = await callAgyBrowser('browser_switch_tab', { tabId: 1 }, { stateDir: dir });
  assert.equal(switchRes.echoed.params.focusWindow, false);
  const explicitTab = await callAgyBrowser('browser_new_tab', { url: 'https://example.com', active: true }, { stateDir: dir });
  assert.equal(explicitTab.echoed.params.active, true);

  // Reject unsafe URL schemes on navigate/new_tab
  await assert.rejects(() => callAgyBrowser('browser_navigate', { url: 'javascript:alert(1)' }, { stateDir: dir }), /协议|无效/);
  await assert.rejects(() => callAgyBrowser('browser_new_tab', { url: 'file:///C:/Windows/win.ini' }, { stateDir: dir }), /协议|无效/);
});

test('callAgyBrowser routes Chrome and Edge separately and auto-routes by tabId', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'td-multi-browser-'));
  const makeSrv = (browser, tabId) => http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      res.setHeader('content-type', 'application/json');
      if (parsed.action === 'status') {
        res.end(JSON.stringify({ ok: true, result: { controlEnabled: true, activeTab: { id: tabId, title: browser } } }));
      } else if (parsed.action === 'list_tabs') {
        res.end(JSON.stringify({ ok: true, result: { tabs: [{ id: tabId, title: browser, url: `https://${browser}.test` }] } }));
      } else {
        res.end(JSON.stringify({ ok: true, result: { from: browser, action: parsed.action, params: parsed.params } }));
      }
    });
  });
  const cSrv = makeSrv('chrome', 11);
  const eSrv = makeSrv('edge', 22);
  await Promise.all([
    new Promise(r => cSrv.listen(0, '127.0.0.1', r)),
    new Promise(r => eSrv.listen(0, '127.0.0.1', r)),
  ]);
  t.after(() => {
    cSrv.close();
    eSrv.close();
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, 'bridge-chrome.json'), JSON.stringify({ port: cSrv.address().port, token: 'tok-c', browser: 'chrome', pid: process.pid }));
  writeFileSync(join(dir, 'bridge-edge.json'), JSON.stringify({ port: eSrv.address().port, token: 'tok-e', browser: 'edge', pid: process.pid }));

  const status = await probeAgyBrowserStatus({ stateDir: dir });
  assert.equal(status.connected, true);
  assert.equal(status.browsers.chrome.connected, true);
  assert.equal(status.browsers.edge.connected, true);

  const list = await callAgyBrowser('browser_list_tabs', {}, { stateDir: dir });
  assert.equal(list.tabs.length, 2);
  assert.ok(list.tabs.some(x => x.id === 11 && x.browser === 'chrome'));
  assert.ok(list.tabs.some(x => x.id === 22 && x.browser === 'edge'));

  const byTab = await callAgyBrowser('browser_get_text', { tabId: 22 }, { stateDir: dir });
  assert.equal(byTab.from, 'edge');
  const byBrowser = await callAgyBrowser('browser_get_text', { browser: 'chrome' }, { stateDir: dir });
  assert.equal(byBrowser.from, 'chrome');
  assert.equal(byBrowser.params.browser, undefined);
});

test('listenBridge returns structured timeout JSON instead of silently destroying the socket', async t => {
  const token = createIdentity();
  const pipe = process.platform === 'win32'
    ? `\\\\.\\pipe\\triodock-timeout-test-${randomUUID()}`
    : join(tmpdir(), `${randomUUID()}.sock`);
  const stop = await listenBridge(
    pipe,
    received => matchToken(token, received) && { agent: 'deepseek' },
    () => new Promise(resolve => setTimeout(() => resolve({ late: true }), 400)),
    { dispatchTimeoutMs: 60 },
  );
  t.after(stop);

  const raw = await new Promise((resolve, reject) => {
    const socket = createConnection(pipe);
    let data = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(`${JSON.stringify({ token, action: 'browser_click', data: {} })}\n`));
    socket.on('data', chunk => { data += chunk; });
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
  });
  const reply = JSON.parse(raw);
  assert.match(reply.error, /TrioDock MCP 请求处理超时/);
  assert.match(reply.error, /browser_click/);
  assert.match(reply.error, /先检查状态/);
});

test('callAgyBrowser timeout message includes browser name, action, and background throttling hint', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-timeout-'));
  const srv = http.createServer((_req, _res) => {
    // Intentionally hang past client timeout
  });
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    srv.closeAllConnections?.();
    srv.close();
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, 'bridge-edge.json'), JSON.stringify({
    port: srv.address().port,
    token: 'tok-edge',
    browser: 'edge',
    pid: process.pid,
  }));
  await assert.rejects(
    callAgyBrowser('browser_type', { text: 'hello' }, { stateDir: dir, browser: 'edge', timeoutMs: 80 }),
    /Microsoft Edge.*type.*后台/,
  );
});

test('createSidebarBrowserController routes openUrl and actions strictly by sessionKey', async () => {
  const seen = [];
  const makeWc = label => ({
    isDestroyed: () => false,
    executeJavaScript: async () => ({ label }),
    getURL: () => `https://${label}.example.com`,
    getTitle: () => label,
  });
  const map = new Map([
    ['codebuddy:conv-1', makeWc('cb')],
    ['deepseek:conv-2', makeWc('ds')],
  ]);
  const ctl = createSidebarBrowserController({
    dataDir: tmpdir(),
    getWebContents: key => {
      seen.push(`get:${key}`);
      return map.get(key) || null;
    },
    openUrl: async (url, ctx) => {
      seen.push(`open:${ctx.sessionKey}:${url}`);
      return { url, sessionKey: ctx.sessionKey, background: true, ready: true };
    },
  });

  const opened = await ctl.openUrl('https://www.educoder.net/', { sessionKey: 'codebuddy:conv-1' });
  assert.equal(opened.background, true);
  assert.equal(opened.sessionKey, 'codebuddy:conv-1');

  const r1 = await ctl.eval({ script: 'return 1' }, { sessionKey: 'codebuddy:conv-1' });
  const r2 = await ctl.eval({ script: 'return 2' }, { sessionKey: 'deepseek:conv-2' });
  assert.equal(r1.result.label, 'cb');
  assert.equal(r2.result.label, 'ds');
  assert.deepEqual(seen, [
    'open:codebuddy:conv-1:https://www.educoder.net/',
    'get:codebuddy:conv-1',
    'get:deepseek:conv-2',
  ]);
  await assert.rejects(
    ctl.eval({ script: 'return 3' }, { sessionKey: 'codex:missing' }),
    /侧边栏网页尚未打开/,
  );
});

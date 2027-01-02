import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { isTailscaleHost, isTailscaleIp, normalizeAllowedHosts, resolveBindHost } from '../desktop/remote-access.mjs';
import { startHttpServer } from '../server/http.mjs';

test('isTailscaleIp validates CGNAT IPv4 and Tailscale IPv6 ranges', () => {
  assert.equal(isTailscaleIp('100.64.0.1'), true);
  assert.equal(isTailscaleIp('100.100.100.100'), true);
  assert.equal(isTailscaleIp('100.127.255.254'), true);
  assert.equal(isTailscaleIp('100.63.255.255'), false);
  assert.equal(isTailscaleIp('100.128.0.1'), false);
  assert.equal(isTailscaleIp('192.168.1.10'), false);
  assert.equal(isTailscaleIp('fd7a:115c:a1e0::1'), true);
  assert.equal(isTailscaleIp('[fd7a:115c:a1e0::abcd]'), true);
  assert.equal(isTailscaleIp('fe80::1'), false);
});

test('isTailscaleHost accepts MagicDNS and rejects spoofed domains', () => {
  assert.equal(isTailscaleHost('my-pc.tail12345.ts.net'), true);
  assert.equal(isTailscaleHost('my-pc.tail12345.ts.net.'), true);
  assert.equal(isTailscaleHost('100.88.1.2'), true);
  assert.equal(isTailscaleHost('evil-ts.net'), false);
  assert.equal(isTailscaleHost('ts.net.evil.com'), false);
  assert.equal(isTailscaleHost('example.com'), false);
});

test('normalizeAllowedHosts strips schemes, ports, paths, and dedupes', () => {
  assert.deepEqual(
    normalizeAllowedHosts('https://Home.Example.com:8443/path, home.example.com; 192.168.1.5:3777, [::1]:8080, bad/host$'),
    ['home.example.com', '192.168.1.5', '::1'],
  );
});

test('resolveBindHost respects modes, env override, and safe fallback', () => {
  assert.deepEqual(resolveBindHost({ bindMode: 'loopback' }), { host: '127.0.0.1', warning: null });
  assert.deepEqual(resolveBindHost({ bindMode: 'all' }), { host: '0.0.0.0', warning: null });
  assert.deepEqual(resolveBindHost({ bindMode: 'tailscale', tailscaleIpv4: '100.90.1.2' }), { host: '100.90.1.2', warning: null });
  const fallback = resolveBindHost({ bindMode: 'tailscale', tailscaleIpv4: null });
  assert.equal(fallback.host, '127.0.0.1');
  assert.ok(fallback.warning);
  assert.deepEqual(resolveBindHost({ bindMode: 'loopback', envHost: '100.77.88.99' }), { host: '100.77.88.99', warning: null });
});

function rawRequest({ port, method = 'GET', path = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('startHttpServer allows Tailscale HTTPS serve, enforces auth & blocks remote admin mutations', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'triodock-http-test-'));
  mkdirSync(join(dir, 'icons'), { recursive: true });
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>ok</title>');
  writeFileSync(join(dir, 'manifest.webmanifest'), '{"name":"TrioDock"}');
  writeFileSync(join(dir, 'sw.js'), '// sw');

  const tokenA = 'a'.repeat(64);
  const tokenB = 'b'.repeat(64);
  const fakeService = {
    events: new EventEmitter(),
    getOrCreateWebToken: () => tokenA,
    getWorkspaces: () => [],
    hub: { snapshot: () => ({}), dispatch: async () => ({}) },
    invoke: async action => ({ action, ok: true }),
  };

  const srv = await startHttpServer({
    service: fakeService,
    distDir: dir,
    host: '127.0.0.1',
    port: 0,
    allowedHosts: ['custom.example.test'],
    allowTailscale: true,
  });

  try {
    // 1. Tailscale MagicDNS + HTTPS origin accepted
    const health = await rawRequest({
      port: srv.port,
      path: '/api/health',
      headers: {
        Host: 'mypc.tail12345.ts.net',
        Origin: 'https://mypc.tail12345.ts.net',
        'X-Forwarded-Proto': 'https',
      },
    });
    assert.equal(health.status, 200);

    // 2. Auth over HTTPS proxy sets Secure HttpOnly SameSite=Strict cookie
    const authRes = await rawRequest({
      port: srv.port,
      method: 'POST',
      path: '/api/auth',
      headers: {
        Host: 'mypc.tail12345.ts.net',
        Origin: 'https://mypc.tail12345.ts.net',
        'X-Forwarded-Proto': 'https',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token: tokenA }),
    });
    assert.equal(authRes.status, 200);
    const setCookie = String(authRes.headers['set-cookie']?.[0] || '');
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    assert.match(setCookie, /Secure/);

    // 3. Explicit allowedHosts works, unknown Host and cross-origin rejected
    const customOk = await rawRequest({
      port: srv.port,
      path: '/api/health',
      headers: { Host: 'custom.example.test', Origin: 'https://custom.example.test' },
    });
    assert.equal(customOk.status, 200);

    const evilHost = await rawRequest({
      port: srv.port,
      path: '/api/health',
      headers: { Host: 'evil.example.com' },
    });
    assert.equal(evilHost.status, 403);

    const evilOrigin = await rawRequest({
      port: srv.port,
      path: '/api/health',
      headers: { Host: 'mypc.tail12345.ts.net', Origin: 'https://evil.example.com' },
    });
    assert.equal(evilOrigin.status, 403);

    // 4. Desktop-only mutations blocked on web API even with valid token
    for (const blocked of ['remoteConfigure', 'remoteResetToken']) {
      const res = await rawRequest({
        port: srv.port,
        method: 'POST',
        path: '/api/invoke',
        headers: {
          Host: 'mypc.tail12345.ts.net',
          Authorization: `Bearer ${tokenA}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: blocked, args: [] }),
      });
      assert.equal(res.status, 400);
    }

    // 5. Token rotation immediately invalidates old token & updates accessUrl
    srv.setToken(tokenB);
    assert.ok(srv.accessUrl.endsWith(`/?token=${tokenB}`));
    const oldRes = await rawRequest({
      port: srv.port,
      method: 'POST',
      path: '/api/invoke',
      headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'remoteStatus', args: [] }),
    });
    assert.equal(oldRes.status, 401);
    const newRes = await rawRequest({
      port: srv.port,
      method: 'POST',
      path: '/api/invoke',
      headers: { Authorization: `Bearer ${tokenB}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'remoteStatus', args: [] }),
    });
    assert.equal(newRes.status, 200);

    // 6. PWA manifest & sw.js headers
    const manifest = await rawRequest({ port: srv.port, path: '/manifest.webmanifest' });
    assert.equal(manifest.status, 200);
    assert.match(String(manifest.headers['content-type']), /application\/manifest\+json/);
    assert.match(String(manifest.headers['cache-control']), /no-cache/);

    const sw = await rawRequest({ port: srv.port, path: '/sw.js' });
    assert.equal(sw.status, 200);
    assert.equal(sw.headers['service-worker-allowed'], '/');
    assert.match(String(sw.headers['cache-control']), /no-cache/);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('desktop preload exposes remoteStatus, remoteConfigure, and remoteResetToken', () => {
  const preload = readFileSync(new URL('../desktop/preload.cjs', import.meta.url), 'utf8');
  for (const name of ['remoteStatus', 'remoteConfigure', 'remoteResetToken']) {
    assert.match(preload, new RegExp(`'${name}'`));
  }
});

test('web/mobile PWA guards: onBrowserActivity override, app-shell portals, and mobile CSS rules', () => {
  const apiTs = readFileSync(new URL('../src/client/api.ts', import.meta.url), 'utf8');
  assert.match(apiTs, /onBrowserActivity\s*\(\)/);

  const ctxOverview = readFileSync(new URL('../src/components/ContextOverview.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(ctxOverview, /createPortal\([\s\S]*?,\s*document\.body\s*,?\s*\)/);
  assert.match(ctxOverview, /document\.querySelector\(['"]\.app-shell['"]\)/);

  const mobileCss = readFileSync(new URL('../src/mobile.css', import.meta.url), 'utf8');
  assert.match(mobileCss, /\.app-shell\s*>\s*\.rail[\s\S]*?display:\s*none/);
  assert.match(mobileCss, /\.mobile-switcher-backdrop\s*\{[\s\S]*?display:\s*block;/);
  assert.match(mobileCss, /\.mobile-switcher-popover\s*\{[\s\S]*?display:\s*block;[\s\S]*?max-height:/);
  assert.match(mobileCss, /\.mobile-switcher-busy-dot/);
  assert.match(mobileCss, /\.sidebar-mobile-agents/);
  assert.match(mobileCss, /\.changes-mobile-close/);

  const mobileSwitcher = readFileSync(new URL('../src/components/MobileSwitcher.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(mobileSwitcher, /createPortal\([\s\S]*?,\s*document\.body\s*,?\s*\)/);
  assert.match(mobileSwitcher, /document\.querySelector\(['"]\.app-shell['"]\)/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSshBridge } from '../desktop/ssh-bridge.mjs';

test('ssh-bridge reads offline server metadata without exposing secrets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'td-ssh-'));
  try {
    writeFileSync(join(dir, 'servers.json'), JSON.stringify([
      {
        name: 'prod-1',
        hostname: '10.0.0.5',
        port: 2222,
        user: 'ubuntu',
        password: 'super-secret-password',
        privateKey: '-----BEGIN KEY-----',
        passphrase: 'secret',
        note: 'Primary app',
      },
    ]));
    writeFileSync(join(dir, 'history.json'), JSON.stringify([
      { server: 'other', command: 'ls', ok: true, ms: 12 },
      { server: 'prod-1', command: 'uptime', ok: true, ms: 44 },
    ]));

    const bridge = createSshBridge({ desktopDir: join(dir, 'missing'), dataDir: dir });
    const st = await bridge.status();
    assert.equal(st.running, false);
    assert.equal(st.installed, false);
    assert.equal(st.servers.length, 1);
    assert.equal(st.servers[0].name, 'prod-1');
    assert.equal(st.servers[0].host, '10.0.0.5');
    assert.equal(st.servers[0].port, 2222);
    assert.equal(st.servers[0].user, 'ubuntu');
    assert.equal('password' in st.servers[0], false);
    assert.equal('privateKey' in st.servers[0], false);
    assert.equal('passphrase' in st.servers[0], false);
    assert.equal('token' in st, false);

    const hist = await bridge.history('prod-1', 5);
    assert.equal(hist.length, 1);
    assert.equal(hist[0].command, 'uptime');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ssh-bridge connects to live agy-ssh-desktop backend via desktop-port.json', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'td-ssh-live-'));
  const token = 'test-loopback-token';
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/status') {
      res.end(JSON.stringify({ ok: true, app: 'agy-ssh-desktop', version: '2.1.0', uptime: 120 }));
      return;
    }
    if (req.headers['x-agy-ssh-token'] !== token) {
      res.statusCode = 401;
      res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
      return;
    }
    if (req.url === '/api/servers') {
      res.end(JSON.stringify({ ok: true, servers: [{ name: 'lab', hostname: '127.0.0.1', port: 22, user: 'root', password: 'nope' }] }));
      return;
    }
    if (req.url === '/api/sessions/list') {
      res.end(JSON.stringify({ ok: true, sessions: [{ id: 's1', alias: 'lab-1', server: 'lab', cwd: '/root', state: 'ready', commandCount: 2 }] }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ ok: false }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    writeFileSync(join(dir, 'desktop-port.json'), JSON.stringify({ app: 'agy-ssh-desktop', port, token }));
    const bridge = createSshBridge({ desktopDir: dir, dataDir: dir });
    const st = await bridge.status();
    assert.equal(st.running, true);
    assert.equal(st.port, port);
    assert.equal(st.servers[0].name, 'lab');
    assert.equal('password' in st.servers[0], false);
    assert.equal('token' in st, false);
    assert.equal(st.sessions.length, 1);
    assert.equal(st.sessions[0].alias, 'lab-1');
  } finally {
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

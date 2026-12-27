import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { matchToken } from '../desktop/bridge.mjs';
import { detectSelfDelegation as detectBackendSelf, extractEngineAlias } from '../desktop/delegation.mjs';
import { detectSelfDelegation as detectFrontendSelf } from '../src/state/delegation.js';
import { getReadMarker } from '../src/state/conversations.js';
import { Store } from '../desktop/store.mjs';
import { ProgressHub } from '../server/hub.mjs';
import { createTrioDockService } from '../server/service.mjs';

test('matchToken safely returns false when expected token is missing or malformed', () => {
  const validHex = 'a'.repeat(64);
  assert.equal(matchToken(undefined, validHex), false);
  assert.equal(matchToken(null, validHex), false);
  assert.equal(matchToken('short', validHex), false);
  assert.equal(matchToken(validHex, validHex), true);
});

test('self-delegation catches multi-clause & hyphen-space aliases while ignoring filenames', () => {
  for (const fn of [detectFrontendSelf, detectBackendSelf]) {
    assert.ok(fn('把前端交给 claude，把后端交给 codex', 'codex')?.matched);
    assert.ok(fn('指派给 open - code 修复布局', 'opencode')?.matched);
    assert.equal(fn('请把路由交给 claude-service.ts 处理', 'claude'), null);
    assert.equal(fn('route to codex.json schema', 'codex'), null);
  }
  assert.equal(extractEngineAlias('Codex-后端'), 'codex');
  assert.equal(extractEngineAlias('AGY/前端'), 'antigravity');
  assert.equal(extractEngineAlias('OpenCode：重构'), 'opencode');
});

test('getReadMarker picks the newest ISO timestamp across readIds and savedMarkers', () => {
  const older = '2026-12-27T01:00:00.000Z';
  const newer = '2026-12-27T05:00:00.000Z';
  assert.equal(getReadMarker('job-1', { 'job-1': older }, { 'job-1': newer }), newer);
  assert.equal(getReadMarker('job-1', { 'job-1': newer }, { 'job-1': older }), newer);
});

test('ProgressHub filters in SQL before LIMIT, blocks role-suffixed self-handoff, and cleans reports on delete', () => {
  const dir = mkdtempSync(join(tmpdir(), 'triodock-hub-reg-'));
  const store = new Store(join(dir, 'test.sqlite'));
  try {
    const hub = new ProgressHub(store);
    const active = hub.createTask({ title: 'Active task', status: 'in_progress', workspace: 'D:\\demo' });
    // Insert 210 newer done tasks directly
    const baseMs = Date.now() + 1000;
    const stmt = store.db.prepare(`
      INSERT INTO hub_tasks (
        id, title, description, workspace, status, priority, progress,
        target_files, artifacts, summary, current_action, created_by, created_at, updated_at
      ) VALUES (?, ?, '', 'D:\\demo', 'done', 'normal', 100, '[]', '[]', 'ok', 'done', 'user', ?, ?)
    `);
    for (let i = 0; i < 210; i++) {
      const ts = new Date(baseMs + i * 1000).toISOString();
      stmt.run(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, `Done ${i}`, ts, ts);
    }

    const listed = hub.listTasks({ workspace: 'demo' });
    assert.ok(listed.some(t => t.id === active.id), 'active task must not be hidden behind 210 done tasks');

    assert.throws(
      () => hub.finishTask({ agent: 'codex' }, { taskId: active.id, status: 'handoff', summary: 'pass', handoffTo: 'Codex-后端' }),
      /不能将任务交接给当前自身客户端/,
    );

    const del = hub.deleteTask(active.id);
    assert.equal(del.deleted, true);
    const orphanReports = store.db.prepare('SELECT COUNT(*) as c FROM hub_reports WHERE task_id = ?').get(active.id).c;
    assert.equal(orphanReports, 0);
  } finally {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('service.readFile blocks percent-encoded path traversal outside authorized workspace', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'triodock-readfile-reg-'));
  const dataDir = join(dir, 'data');
  const wsDir = join(dir, 'workspace');
  mkdirSync(wsDir, { recursive: true });
  writeFileSync(join(dir, 'secret.txt'), 'TOP_SECRET', 'utf8');
  writeFileSync(join(wsDir, 'safe.txt'), 'SAFE_CONTENT', 'utf8');

  const service = createTrioDockService({ dataDir, autoDiscover: false, env: { ...process.env, TRIODOCK_NATIVE_HISTORY_HOME: dir } });
  await service.start();
  try {
    const ws = await service.invoke('pickWorkspace', undefined, wsDir);
    const safe = await service.invoke('readFile', 'safe.txt', ws.id);
    assert.equal(safe?.content, 'SAFE_CONTENT');

    const traversal1 = await service.invoke('readFile', '../secret.txt', ws.id);
    assert.equal(traversal1, null);

    const traversal2 = await service.invoke('readFile', '%2e%2e/secret.txt', ws.id);
    assert.equal(traversal2, null);

    const traversal3 = await service.invoke('readFile', `file:///${join(wsDir, '%2e%2e', 'secret.txt').replaceAll('\\', '/')}`, ws.id);
    assert.equal(traversal3, null);
  } finally {
    await service.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

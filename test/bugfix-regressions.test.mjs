import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { matchToken } from '../desktop/bridge.mjs';
import { detectSelfDelegation as detectBackendSelf, extractEngineAlias } from '../desktop/delegation.mjs';
import { detectSelfDelegation as detectFrontendSelf } from '../src/state/delegation.js';
import { getReadMarker } from '../src/state/conversations.js';
import { computeSessionTelemetry, formatThroughput, formatTtft } from '../src/state/telemetry.js';
import { Store } from '../desktop/store.mjs';
import { Scheduler } from '../desktop/scheduler.mjs';
import { runCodeBuddy } from '../desktop/adapters/codebuddy.mjs';
import { runClaude } from '../desktop/adapters/claude.mjs';
import { createTurnTextAccumulator, appendStreamSegment } from '../desktop/adapters/stream-text.mjs';
import { ProgressHub } from '../server/hub.mjs';
import { createTrioDockService } from '../server/service.mjs';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';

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

test('Scheduler trailing-flushes throttled streaming output before tool silence, approval, and finish', async t => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'triodock-stream-flush-')));
  const store = new Store(':memory:');
  const workspaceId = randomUUID();
  store.set('workspaces', [{ id: workspaceId, path: dir, name: 'stream-flush', shared: [] }]);

  let emitMsg;
  let finishProc;
  const scheduler = new Scheduler(store, {
    outputFlushMs: 60,
    changed() {},
    commands: () => ({ codebuddy: 'D:\\codebuddy.mjs', claude: 'D:\\claude.exe' }),
    taskMcp() {},
    releaseMcp() {},
    claudeKey: () => 'sk-test',
    launch: (_cmd, _args, opts) => {
      emitMsg = opts.onMessage;
      let resolveDone;
      const done = new Promise(resolve => { resolveDone = resolve; });
      finishProc = () => resolveDone({ code: 0, diagnostic: '' });
      return {
        done,
        send() {},
        end() {},
        stop() { resolveDone({ code: 0, diagnostic: '' }); },
      };
    },
  });
  t.after(async () => { await scheduler.stopAll(); store.db.close(); rmSync(dir, { recursive: true, force: true }); });

  const waitFor = async (predicate, timeoutMs = 5000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (predicate()) return;
      await new Promise(r => setTimeout(r, 10));
    }
    throw new Error('waitFor timed out (state=' + (store.job(job.id)?.state || '?') + ', error=' + (store.job(job.id)?.error || '') + ')');
  };

  // 1) Reproduces mid-word truncation ("我先查一下 Com") followed by long tool silence
  const job = scheduler.submit({ agent: 'codebuddy', workspaceId, title: 'ComfyUI cleanup', prompt: 'cleanup', write: false });
  await waitFor(() => store.job(job.id)?.state === 'running' && typeof emitMsg === 'function');

  emitMsg({ type: 'system', subtype: 'init', session_id: 'cb-flush-1' });
  emitMsg({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } } });
  emitMsg({ type: 'stream_event', event: { delta: { type: 'text_delta', text: '我先查一下 Com' } } });
  assert.equal(store.job(job.id).output, '我先查一下 Com');

  // Remaining deltas arrive within < 60ms, then model runs tools silently
  emitMsg({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'fyUI 的安装位置和' } } });
  emitMsg({ type: 'stream_event', event: { delta: { type: 'text_delta', text: ' D 盘内容，确认清楚再动手。' } } });
  assert.equal(store.job(job.id).output, '我先查一下 Com');

  // Trailing timer MUST flush the complete sentence while job is still running
  await waitFor(() => store.job(job.id).output === '我先查一下 ComfyUI 的安装位置和 D 盘内容，确认清楚再动手。', 600);
  assert.equal(store.job(job.id).state, 'running');

  // Multi-turn step 2 must separate cleanly with blank line and trailing-flush too
  emitMsg({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: '我先查一下 ComfyUI 的安装位置和 D 盘内容，确认清楚再动手。' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'dir D:\\' } }] } });
  emitMsg({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm2' } } });
  emitMsg({ type: 'stream_event', event: { delta: { type: 'text_delta', text: '已确认' } } });
  emitMsg({ type: 'stream_event', event: { delta: { type: 'text_delta', text: '准备删除。' } } });
  await waitFor(() => store.job(job.id).output === '我先查一下 ComfyUI 的安装位置和 D 盘内容，确认清楚再动手。\n\n已确认准备删除。', 600);

  // Finish cleanly right after a buffered delta; trailing timer must NOT overwrite final result
  emitMsg({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'stale-tail' } } });
  emitMsg({ type: 'result', subtype: 'success', is_error: false, result: '最终清理报告' });
  finishProc();
  await waitFor(() => store.job(job.id).state === 'done', 600);
  await new Promise(r => setTimeout(r, 110));
  assert.equal(store.job(job.id).output, '最终清理报告');

  // 2) Pending output flushes immediately when entering approval state
  emitMsg = null;
  const claudeJob = scheduler.submit({ agent: 'claude', workspaceId, title: 'Edit file', prompt: 'edit', write: true, review: 'request-review' });
  await waitFor(() => store.job(claudeJob.id)?.state === 'running' && typeof emitMsg === 'function');
  emitMsg({ type: 'system', subtype: 'init', session_id: 'cl-flush-1' });
  emitMsg({ type: 'stream_event', event: { type: 'message_start', message: { id: 'cm1' } } });
  emitMsg({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'Preparing' } } });
  emitMsg({ type: 'stream_event', event: { delta: { type: 'text_delta', text: ' write to a.txt' } } });
  emitMsg({
    type: 'control_request',
    request_id: 'req-flush-1',
    request: { subtype: 'can_use_tool', tool_name: 'Write', tool_use_id: 'tu1', input: { file_path: 'a.txt' }, description: 'Write a.txt' },
  });
  assert.equal(store.job(claudeJob.id).state, 'approval');
  assert.equal(store.job(claudeJob.id).output, 'Preparing write to a.txt');
  await scheduler.cancel(claudeJob.id, 'done testing');
  assert.equal(store.job(claudeJob.id).state, 'canceled');
});

test('createTurnTextAccumulator and adapters separate multi-step turns and reconcile assistant text without sawDelta lockout', async () => {
  const acc = createTurnTextAccumulator();
  acc.startMessage('m1');
  assert.equal(acc.appendDelta('Step 1'), 'Step 1');
  // Duplicate assistant frame with same id must not duplicate text
  assert.equal(acc.completeAssistant('m1', [{ type: 'text', text: 'Step 1 complete.' }]), 'Step 1 complete.');
  assert.equal(acc.completeAssistant('m1', [{ type: 'text', text: 'Step 1 complete.' }]), 'Step 1 complete.');
  // Step 2 arrives via assistant frame only (no text_delta) — must NOT be blocked
  assert.equal(acc.completeAssistant('m2', [{ type: 'text', text: 'Step 2 without deltas.' }]), 'Step 1 complete.\n\nStep 2 without deltas.');
  // Step 3 streams via deltas
  acc.startMessage('m3');
  assert.equal(acc.appendDelta('\nStep 3'), 'Step 1 complete.\n\nStep 2 without deltas.\n\nStep 3');

  assert.equal(appendStreamSegment('Checked D:', 'Deleting now.', true), 'Checked D:\n\nDeleting now.');
  assert.equal(appendStreamSegment('Checked D:\n', 'Deleting now.', true), 'Checked D:\n\nDeleting now.');
  assert.equal(appendStreamSegment('Checked D:', ' more', false), 'Checked D: more');

  // Verify runCodeBuddy + runClaude both emit multi-turn separated outputs and fallback when result.result is empty
  for (const runner of [
    (opts) => runCodeBuddy('D:\\cb.mjs', { cwd: tmpdir(), prompt: 'p', write: false }, { ...opts, nodePath: 'D:\\node.exe' }),
    (opts) => runClaude('D:\\claude.exe', { cwd: tmpdir(), prompt: 'p', write: false }, opts, ''),
  ]) {
    const outputs = [];
    const finalOut = await runner({
      launch: (_cmd, _args, opts) => {
        queueMicrotask(() => {
          opts.onMessage({ type: 'system', subtype: 'init', session_id: 's1' });
          opts.onMessage({ type: 'stream_event', event: { type: 'message_start', message: { id: 'a1' } } });
          opts.onMessage({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'First step.' } } });
          opts.onMessage({ type: 'assistant', message: { id: 'a1', content: [{ type: 'text', text: 'First step.' }, { type: 'tool_use', id: 't1', name: 'Read', input: {} }] } });
          opts.onMessage({ type: 'assistant', message: { id: 'a2', content: [{ type: 'text', text: 'Second step via assistant only.' }] } });
          opts.onMessage({ type: 'result', subtype: 'success', is_error: false, result: '' });
        });
        return { done: Promise.resolve({ code: 0, diagnostic: '' }), send() {}, end() {}, stop() {} };
      },
      stream: { claude() {} },
      session() {},
      output: text => outputs.push(text),
      log() {},
      cancel() {},
    });
    assert.equal(finalOut, 'First step.\n\nSecond step via assistant only.');
    assert.equal(outputs.at(-1), 'First step.\n\nSecond step via assistant only.');
  }
});

test('computeSessionTelemetry computes live TTFT, exact throughput, and cumulative cache read % across engines', () => {
  assert.equal(formatTtft(420), '420ms');
  assert.equal(formatTtft(7800), '7.8s');
  assert.equal(formatThroughput(169.2, false), '169/s');
  assert.equal(formatThroughput(84.4, true), '~84/s');

  // Running turn before first token ticks TTFT live
  const waiting = computeSessionTelemetry({
    agent: 'antigravity',
    turns: [{ state: 'running', telemetry: { startedAt: 1000, ttftMs: null, streamActiveMs: 0 } }],
    nativeTelemetry: { totalInputTokens: 4000, totalCacheReadTokens: 96000, inputIncludesCache: false },
    nowMs: 3400,
  });
  assert.equal(waiting.ttftMs, 2400);
  assert.equal(waiting.ttftLive, true);
  assert.equal(waiting.cacheReadPct, 96);

  // Completed CodeBuddy turns (inputTokens includes cacheReadTokens)
  const cbDone = computeSessionTelemetry({
    agent: 'codebuddy',
    turns: [
      {
        agent: 'codebuddy', state: 'done',
        telemetry: { ttftMs: 1850, streamActiveMs: 4000, durationMs: 30000 },
        cost: { inputTokens: 100000, cacheReadTokens: 92000, outputTokens: 676, inputIncludesCache: true, durationMs: 30000 },
      },
    ],
  });
  assert.equal(cbDone.ttftMs, 1850);
  assert.equal(cbDone.ttftLive, false);
  assert.equal(Math.round(cbDone.throughputTps), 169);
  assert.equal(cbDone.throughputEstimated, false);
  assert.equal(cbDone.cacheReadPct, 92);

  // Claude turns (inputTokens excludes cacheReadTokens + cacheWriteTokens)
  const claudeDone = computeSessionTelemetry({
    agent: 'claude',
    turns: [
      {
        agent: 'claude', state: 'done',
        telemetry: { ttftMs: 900, streamActiveMs: 2000 },
        cost: { inputTokens: 2000, cacheReadTokens: 48000, cacheWriteTokens: 0, outputTokens: 250, inputIncludesCache: false },
      },
    ],
  });
  assert.equal(claudeDone.cacheReadPct, 96);
  assert.equal(Math.round(claudeDone.throughputTps), 125);
});

test('ProgressHub releases stuck working agents on updateTask/finishTask and filters reports/tasks in SQL before LIMIT', () => {
  const dir = mkdtempSync(join(tmpdir(), 'triodock-hub-snap-'));
  const store = new Store(join(dir, 'test.sqlite'));
  try {
    const hub = new ProgressHub(store);
    hub.checkin({ agent: 'codex' }, { agentId: 'codex-1', name: 'Codex-1', workspace: 'D:\\ws-alpha', status: 'idle' });
    hub.checkin({ agent: 'claude' }, { agentId: 'claude-1', name: 'Claude-1', workspace: 'D:\\ws-beta', status: 'idle' });
    const tAlpha = hub.createTask({ title: 'Alpha work', workspace: 'D:\\ws-alpha' });
    const tBeta = hub.createTask({ title: 'Beta work', workspace: 'D:\\ws-beta' });
    hub.claimTask({ agent: 'codex' }, { agentId: 'codex-1', taskId: tAlpha.id });
    hub.claimTask({ agent: 'claude' }, { agentId: 'claude-1', taskId: tBeta.id });

    // UI marks Alpha done -> codex-1 must transition from working -> idle and clear currentTaskId
    hub.updateTask({ taskId: tAlpha.id, status: 'done' });
    const afterUiDone = hub.snapshot('ws-alpha');
    assert.equal(afterUiDone.agents[0].status, 'idle');
    assert.equal(afterUiDone.agents[0].currentTaskId, null);

    // Another agent finishes Beta -> claude-1 must also be released from working
    hub.finishTask({ agent: 'antigravity' }, { agentId: 'agy-1', taskId: tBeta.id, status: 'done', summary: 'finished by reviewer' });
    const betaSnap = hub.snapshot('ws-beta');
    const claudeAgent = betaSnap.agents.find(a => a.id === 'claude-1');
    assert.equal(claudeAgent.status, 'idle');
    assert.equal(claudeAgent.currentTaskId, null);

    // Workspace snapshot must NOT leak reports from other workspaces
    assert.ok(afterUiDone.reports.every(r => r.taskId === tAlpha.id || r.agentId === 'codex-1'));
    assert.ok(!afterUiDone.reports.some(r => r.taskId === tBeta.id));
  } finally {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readNativeHistory extracts cached native token telemetry for Codex and Claude Code logs', async () => {
  const { readNativeHistory } = await import('../desktop/native-history.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'triodock-nat-tel-'));
  try {
    const codexLog = join(dir, 'codex.jsonl');
    writeFileSync(codexLog, [
      JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 100000, cached_input_tokens: 88000, output_tokens: 450, reasoning_output_tokens: 150 } } } }),
    ].join('\n') + '\n');
    const codexRes = await readNativeHistory({ source: 'codex', log: codexLog });
    assert.equal(codexRes.telemetry?.cacheReadPct, 88);
    assert.equal(codexRes.telemetry?.totalOutputTokens, 600);
    assert.equal(codexRes.telemetry?.inputIncludesCache, true);

    const claudeLog = join(dir, 'claude.jsonl');
    writeFileSync(claudeLog, [
      JSON.stringify({ type: 'user', sessionId: 's1', message: { content: 'hello' } }),
      JSON.stringify({ type: 'assistant', message: { id: 'msg_1', model: 'claude-sonnet-4', content: [{ type: 'text', text: 'world' }], usage: { input_tokens: 500, output_tokens: 100, cache_read_input_tokens: 9500, cache_creation_input_tokens: 0 } } }),
      JSON.stringify({ type: 'assistant', message: { id: 'msg_1', model: 'claude-sonnet-4', content: [{ type: 'text', text: 'world' }], usage: { input_tokens: 500, output_tokens: 220, cache_read_input_tokens: 9500, cache_creation_input_tokens: 0 } } }),
    ].join('\n') + '\n');
    const claudeRes = await readNativeHistory({ source: 'claude-code', log: claudeLog });
    assert.equal(claudeRes.telemetry?.cacheReadPct, 95);
    assert.equal(claudeRes.telemetry?.totalOutputTokens, 220);
    assert.equal(claudeRes.telemetry?.inputIncludesCache, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Store.activeJobs filters by agent and active state using json_extract', () => {
  const dir = mkdtempSync(join(tmpdir(), 'triodock-active-jobs-'));
  const store = new Store(join(dir, 'triodock.sqlite'));
  try {
    store.save({ id: 'j1', agent: 'claude', state: 'running', title: 'r1' });
    store.save({ id: 'j2', agent: 'claude', state: 'done', title: 'd1' });
    store.save({ id: 'j3', agent: 'claude', state: 'approval', title: 'a1' });
    store.save({ id: 'j4', agent: 'codex', state: 'queued', title: 'q1' });
    store.save({ id: 'j5', agent: 'codex', state: 'failed', title: 'f1' });

    const claudeActive = store.activeJobs('claude').map(j => j.id).sort();
    assert.deepEqual(claudeActive, ['j1', 'j3']);
    const codexActive = store.activeJobs('codex').map(j => j.id);
    assert.deepEqual(codexActive, ['j4']);
    const allActive = store.activeJobs().map(j => j.id).sort();
    assert.deepEqual(allActive, ['j1', 'j3', 'j4']);
  } finally {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('partitionInboxJobs splits actionable items from unread latest issues and hides archived/superseded/read rows', async () => {
  const { partitionInboxJobs } = await import('../src/state/conversations.js');
  const jobs = [
    { id: 'act-1', conversationId: 'c1', agent: 'codex', state: 'approval', updated: '2026-12-27T10:00:00Z' },
    { id: 'act-arch', conversationId: 'c-arch', agent: 'codex', state: 'permission', updated: '2026-12-27T10:00:00Z' },
    { id: 'err-old', conversationId: 'c2', agent: 'claude', state: 'failed', updated: '2026-12-27T09:00:00Z' },
    { id: 'ok-new', conversationId: 'c2', agent: 'claude', state: 'done', updated: '2026-12-27T09:05:00Z' },
    { id: 'err-read', conversationId: 'c3', agent: 'opencode', state: 'interrupted', updated: '2026-12-27T08:00:00Z' },
    { id: 'err-unread', conversationId: 'c4', agent: 'antigravity', state: 'failed', updated: '2026-12-27T11:00:00Z' },
    { id: 'err-arch', conversationId: 'c-arch-2', agent: 'claude', state: 'failed', updated: '2026-12-27T11:00:00Z' },
  ];
  const res = partitionInboxJobs(
    jobs,
    { 'c-arch': true, 'c-arch-2': true },
    { 'err-read': '2026-12-27T08:00:00Z' },
    null,
  );
  assert.deepEqual(res.actions.map(j => j.id), ['act-1']);
  assert.deepEqual(res.issues.map(j => j.id), ['err-unread']);
  assert.equal(res.total, 2);
});

test('board-table filters, sorts, merges duplicates, collapses done rows, and exports Excel-safe CSV', async () => {
  const {
    computeBoardCounts,
    filterAndSortBoardTasks,
    formatBoardCsv,
    mergeDuplicateBoardTasks,
    splitBoardTasks,
    cleanBoardText,
    BOARD_STATUS_LABELS,
  } = await import('../src/state/board-table.js');

  assert.equal(cleanBoardText('A | B | --- | C'), 'A B C');
  assert.equal(BOARD_STATUS_LABELS.failed, '待继续');

  const tasks = [
    { id: 't1', title: '修复登录', status: 'in_progress', priority: 'high', progress: 60, assigneeName: 'Codex', handoffTo: '补单测', workspace: 'D:\\Mygit\\app', updatedAt: '2026-12-28T01:00:00Z' },
    { id: 't2', title: '接口超时', status: 'failed', priority: 'normal', progress: 30, assigneeName: 'OpenCode', workspace: 'D:\\Mygit\\api', updatedAt: '2026-12-28T02:00:00Z' },
    { id: 'dup-a', title: '帮我卸载一下本机的comfyUI', status: 'done', priority: 'normal', progress: 100, assigneeName: 'CodeBuddy', workspace: 'D:\\Mygit', updatedAt: '2026-12-27T06:00:00Z' },
    { id: 'dup-b', title: '帮我卸载一下本机的comfyUI', status: 'done', priority: 'normal', progress: 100, assigneeName: 'OpenCode', workspace: 'D:\\Mygit', updatedAt: '2026-12-28T01:00:00Z' },
    ...Array.from({ length: 7 }, (_, i) => ({
      id: `d${i}`,
      title: `已完成任务 ${i}`,
      status: 'done',
      priority: 'normal',
      progress: 100,
      assigneeName: 'CodeBuddy',
      workspace: 'D:\\Mygit\\app',
      updatedAt: `2026-12-27T0${i}:00:00Z`,
    })),
  ];
  const reports = [
    { id: 'r1', taskId: 'dup-a', message: 'CodeBuddy 卸载完成', progress: 100, createdAt: '2026-12-27T06:00:00Z' },
    { id: 'r2', taskId: 'dup-b', message: 'OpenCode 复核完成', progress: 100, createdAt: '2026-12-28T01:00:00Z' },
  ];

  const merged = mergeDuplicateBoardTasks(tasks, reports);
  assert.equal(merged.length, 10);
  const comfy = merged.find(t => t.title === '帮我卸载一下本机的comfyUI');
  assert.equal(comfy.mergedCount, 2);
  assert.equal(comfy.reportCount, 2);

  // Cross-workspace same-title tasks MUST remain distinct and only get a non-destructive hint
  const crossWs = mergeDuplicateBoardTasks([
    { id: 'c1', title: '帮我查一下MyScript的TickDock的bug和可以优化的项', description: '', workspace: 'D:\\Mygit', status: 'in_progress', progress: 35, updatedAt: '2026-12-30T07:00:00Z' },
    { id: 'c2', title: '排查 MyScript/TrioDock 的 Bug 与优化项', description: '帮我查一下MyScript的TickDock的bug和可以优化的项', workspace: 'D:\\Myscript', status: 'failed', progress: 35, updatedAt: '2026-12-29T17:00:00Z' },
  ], []);
  assert.equal(crossWs.length, 2);
  assert.equal(crossWs[0].possibleDuplicate, true);
  assert.equal(crossWs[1].possibleDuplicate, true);

  // Same-workspace raw-prompt title + AI-summarized twin DO merge cleanly
  const sameWsMerged = mergeDuplicateBoardTasks([
    { id: 's1', title: '帮我查一下MyScript的TickDock的bug和可以优化的项', description: '', workspace: 'D:\\Myscript', status: 'in_progress', progress: 35, updatedAt: '2026-12-30T07:00:00Z' },
    { id: 's2', title: '排查 MyScript/TrioDock 的 Bug 与优化项', description: '帮我查一下MyScript的TickDock的bug和可以优化的项', workspace: 'D:\\Myscript', status: 'failed', progress: 35, updatedAt: '2026-12-29T17:00:00Z' },
  ], [
    { id: 'sr1', taskId: 's1', message: '已开始执行', progress: 35, createdAt: '2026-12-30T07:00:00Z' },
    { id: 'sr2', taskId: 's2', message: '429 rate limit', progress: 35, createdAt: '2026-12-29T17:00:00Z' },
  ]);
  assert.equal(sameWsMerged.length, 1);
  assert.equal(sameWsMerged[0].title, '排查 MyScript/TrioDock 的 Bug 与优化项');
  assert.equal(sameWsMerged[0].status, 'in_progress');
  assert.equal(sameWsMerged[0].mergedCount, 2);
  assert.equal(sameWsMerged[0].reportCount, 2);

  const counts = computeBoardCounts(merged);
  assert.equal(counts.all, 10);
  assert.equal(counts.active, 1);
  assert.equal(counts.pending, 1);
  assert.equal(counts.followup, 1);
  assert.equal(counts.done, 8);
  assert.equal(counts.avgProgress, 89);

  const sorted = filterAndSortBoardTasks(merged, { filter: 'all' });
  assert.equal(sorted[0].id, 't1');
  assert.equal(sorted[1].id, 't2');

  // Auto-collapse done when non-done tasks exist
  const folded = splitBoardTasks(sorted, { filter: 'all', doneOpen: null });
  assert.equal(folded.activeRows.length, 2);
  assert.equal(folded.visibleDoneRows.length, 0);
  assert.equal(folded.hiddenDoneCount, 8);
  assert.equal(folded.isDoneExpanded, false);

  // Auto-preview recent 5 when only done tasks exist
  const doneOnly = merged.filter(t => t.status === 'done');
  const preview = splitBoardTasks(doneOnly, { filter: 'all', doneOpen: null });
  assert.equal(preview.visibleDoneRows.length, 5);
  assert.equal(preview.hiddenDoneCount, 3);
  assert.equal(preview.autoPreviewOnly, true);

  // CSV includes UTF-8 BOM, headers, follow-up column, and escaped quotes
  const csv = formatBoardCsv([{ ...tasks[0], title: '含"引号",标题' }]);
  assert.ok(csv.startsWith('\uFEFF目标,执行进度(%)'));
  assert.ok(csv.includes('后续任务/下一步'));
  assert.ok(csv.includes('"含""引号"",标题"'));
});

test('ProgressHub.deduplicateTasks preserves distinct cross-project tasks; boundary matching, active stats, status/progress, and restore work', () => {
  const dir = mkdtempSync(join(tmpdir(), 'triodock-hub-dedup-'));
  const store = new Store(join(dir, 'triodock.sqlite'));
  try {
    const hub = new ProgressHub(store);
    // P0: Same title across different workspaces must NOT be destructively merged
    hub.syncJob({ id: 'job-1', agent: 'codebuddy', title: '清理本机无用缓存文件并释放空间', prompt: 'p1', cwd: 'D:\\Mygit', state: 'running', created: '2026-12-27T01:00:00Z' }, '开始扫描');
    hub.syncJob({ id: 'job-2', agent: 'opencode', title: '清理本机无用缓存文件并释放空间', prompt: 'p2', cwd: 'D:\\Myscript', state: 'done', output: '共释放 12 GB', created: '2026-12-27T02:00:00Z' }, '完成');
    assert.equal(hub.deduplicateTasks().merged, 0);
    assert.equal(hub.snapshot().tasks.length, 2);

    // P1: Workspace path boundary matching must exclude sibling prefixes (app-old)
    hub.createTask({ title: 'app task', workspace: 'D:/projects/app' });
    hub.createTask({ title: 'app sub task', workspace: 'D:/projects/app/web' });
    hub.createTask({ title: 'app-old task', workspace: 'D:/projects/app-old' });
    const appList = hub.listTasks({ workspace: 'D:/projects/app', includeDone: true });
    assert.deepEqual(appList.map(t => t.title).sort(), ['app sub task', 'app task']);
    const appSnap = hub.snapshot('D:/projects/app');
    assert.deepEqual(appSnap.tasks.map(t => t.title).sort(), ['app sub task', 'app task']);

    // P2: Unified status <-> progress rules
    const doneCreated = hub.createTask({ title: '直接已完成', status: 'done', workspace: 'D:/projects/app' });
    assert.equal(doneCreated.progress, 100);
    const reopened = hub.updateTask({ taskId: doneCreated.id, status: 'todo' });
    assert.equal(reopened.progress, 0);
    const finishedAgain = hub.updateTask({ taskId: doneCreated.id, status: 'done' });
    assert.equal(finishedAgain.progress, 100);

    // Delete & restore preserves exact ID and reports
    const deleted = hub.deleteTask(doneCreated.id);
    assert.equal(deleted.deleted, true);
    assert.ok(deleted.backup);
    assert.equal(hub.snapshot('D:/projects/app').tasks.some(t => t.id === doneCreated.id), false);
    const restored = hub.restoreTask(deleted.backup);
    assert.equal(restored.id, doneCreated.id);
    assert.equal(hub.snapshot('D:/projects/app').tasks.some(t => t.id === doneCreated.id), true);

    // P1: Old in_progress task must never vanish behind >300 newer done tasks
    const oldActive = hub.createTask({ title: '古老进行中任务', status: 'in_progress', workspace: 'D:/projects/busy' });
    store.db.prepare('UPDATE hub_tasks SET updated_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', oldActive.id);
    const insertDone = store.db.prepare(`
      INSERT INTO hub_tasks (id, title, description, workspace, status, priority, progress, target_files, artifacts, summary, current_action, created_by, created_at, updated_at)
      VALUES (?, ?, '', 'D:/projects/busy', 'done', 'normal', 100, '[]', '[]', '', '', 'user', ?, ?)
    `);
    for (let i = 0; i < 310; i++) {
      const ts = new Date(Date.UTC(2026, 11, 29, 0, Math.floor(i / 60), i % 60)).toISOString();
      insertDone.run(`done-${i}`, `完成历史 ${i}`, ts, ts);
    }
    const busySnap = hub.snapshot('D:/projects/busy');
    assert.equal(busySnap.stats.activeTasks, 1);
    assert.equal(busySnap.stats.doneTasks, 310);
    assert.ok(busySnap.tasks.some(t => t.id === oldActive.id));
    assert.ok(hub.snapshot('D:/projects/busy', { search: '古老进行中' }).tasks.some(t => t.id === oldActive.id));
  } finally {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fetchAntigravityBalance prioritizes Gemini quota over lower Claude/GPT quota', async () => {
  const { fetchAntigravityBalance } = await import('../desktop/usage.mjs');
  const payload = {
    groups: [
      { displayName: 'Claude and GPT models', buckets: [{ displayName: 'Weekly Limit Remaining', remainingFraction: 0.5 }] },
      { displayName: 'Gemini Models', buckets: [
        { displayName: 'Weekly Limit Remaining', remainingFraction: 0.95 },
        { displayName: 'Five Hour Limit Remaining', remainingFraction: 0.83 },
      ] },
    ],
  };
  const res = await fetchAntigravityBalance({
    skipCli: true,
    env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:41999', ANTIGRAVITY_CSRF_TOKEN: 'test-token' },
    fetchImpl: async () => ({ ok: true, json: async () => payload }),
  });
  assert.equal(res.badge, 'Gemini 83%');
  assert.match(res.summary, /Gemini/);
  assert.match(res.bars[0].label, /Gemini.*5小时/);
  assert.match(res.bars[1].label, /Gemini.*每周/);
});

test('collectContextStats aggregates multi-engine local logs, redacts paths, and supports full agy-context parity', async () => {
  const { collectContextStats, getModelPrice, redactPath } = await import('../desktop/context-stats.mjs');
  const home = mkdtempSync(join(tmpdir(), 'triodock-ctx-stats-'));
  try {
    assert.equal(redactPath(`${home}\\Myscript\\app.js`, home), '~/Myscript/app.js');
    assert.equal(getModelPrice('gemini-2.5-pro').input, 1.25);

    const skillDir = join(home, '.gemini', 'config', 'plugins', 'demo-plugin', 'skills', 'demo-skill');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, 'SKILL.md'), '# Demo Skill');

    const now = Date.now();
    const t0 = new Date(now - 20_000).toISOString();
    const t1 = new Date(now - 10_000).toISOString();
    const t2 = new Date(now - 4_000).toISOString();
    const agyLogDir = join(home, '.gemini', 'antigravity', 'brain', 'sess-agy-1', '.system_generated', 'logs');
    mkdirSync(agyLogDir, { recursive: true });
    writeFileSync(join(agyLogDir, 'transcript_full.jsonl'), [
      JSON.stringify({ type: 'USER_INPUT', step_index: 1, created_at: t0, content: '检查代码结构' }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE', source: 'MODEL', step_index: 2, created_at: t1,
        model: 'gemini-2.5-pro', input_tokens: 1000, cache_read_tokens: 9000, output_tokens: 250,
        content: '正在分析', thinking: '先读取入口文件',
        tool_calls: [
          { name: 'read_file', args: { Path: `${home}\\demo\\index.js` } },
          { name: 'read_file', args: { Path: `${skillDir}\\SKILL.md` } },
          { name: 'edit_file', args: { Path: `${home}\\demo\\index.js`, Target: 'const a = 1;', Replacement: 'const a = 2;', StartLine: 10 } },
          { name: 'run_command', args: { CommandLine: 'npm test' } },
        ],
      }),
      JSON.stringify({
        type: 'GENERIC', step_index: 3, created_at: t2, status: 'OK',
        content: `Created At: ${t1}\nCompleted At: ${t2}\nTask Description: npm test\nAll 5 tests passed\nCommand exited with code 0`,
      }),
      JSON.stringify({ type: 'CHECKPOINT', step_index: 4, created_at: new Date(now - 1000).toISOString(), content: 'compacted' }),
    ].join('\n'));

    const claudeDir = join(home, '.claude', 'projects', 'p1');
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(join(claudeDir, 'sess-claude-1.jsonl'), [
      JSON.stringify({ type: 'user', cwd: `${home}\\demo`, timestamp: t0, message: { content: '修 bug' } }),
      JSON.stringify({
        type: 'assistant', timestamp: t1,
        message: {
          id: 'm1', model: 'claude-sonnet-4-6',
          content: [
            { type: 'text', text: '已定位' },
            { type: 'tool_use', id: 'tu1', name: 'Edit', input: { file_path: `${home}\\demo\\fix.ts`, old_string: 'old()', new_string: 'fixed()' } },
            { type: 'tool_use', id: 'tu2', name: 'Bash', input: { command: 'git status' } },
          ],
          usage: { input_tokens: 500, cache_read_input_tokens: 4500, output_tokens: 100 },
        },
      }),
      JSON.stringify({
        type: 'user', timestamp: t2,
        message: { content: [{ type: 'tool_result', tool_use_id: 'tu2', content: 'On branch main' }] },
      }),
    ].join('\n'));

    const cbDir = join(home, '.codebuddy', 'projects', 'd-demo');
    mkdirSync(cbDir, { recursive: true });
    writeFileSync(join(cbDir, 'cb-sess-1.jsonl'), [
      JSON.stringify({ type: 'message', role: 'user', timestamp: now - 15_000, cwd: `${home}\\demo`, content: [{ type: 'input_text', text: '清理 CUDA 11.1' }] }),
      JSON.stringify({ type: 'reasoning', timestamp: now - 12_000, rawContent: [{ type: 'reasoning_text', text: '先检查环境变量' }] }),
      JSON.stringify({
        type: 'function_call', name: 'PowerShell', callId: 'call-1', timestamp: now - 11_000,
        arguments: JSON.stringify({ command: 'pwsh -Command Get-Item env:CUDA_PATH' }),
        message: { usage: { input_tokens: 10000, output_tokens: 200, total_tokens: 10200, cache_read_input_tokens: 8000 } },
        providerData: {
          messageId: 'cb-m1', stepSeq: 1, model: 'hy4.1-flash-free',
          rawUsage: { prompt_tokens: 10000, completion_tokens: 200, cache_read_input_tokens: 8000, completion_thinking_tokens: 80, credit: 0, model_calls: [{ duration_ms: 4000, time_to_first_token_ms: 1500 }] },
        },
      }),
      JSON.stringify({ type: 'function_call_result', name: 'PowerShell', callId: 'call-1', status: 'completed', timestamp: now - 9_500, output: { type: 'text', text: 'CUDA_PATH=D:\\CUDA' } }),
      JSON.stringify({
        type: 'function_call', name: 'Edit', callId: 'call-2', timestamp: now - 8_000,
        arguments: JSON.stringify({ file_path: `${home}\\demo\\switch.ps1`, old_string: 'v11.1', new_string: 'v12.8' }),
        providerData: { messageId: 'cb-m2', stepSeq: 2, model: 'hy4.1-flash-free', usage: { input_tokens: 12000, output_tokens: 300, cache_read_input_tokens: 10000 } },
      }),
      JSON.stringify({ type: 'function_call_result', name: 'Edit', callId: 'call-2', status: 'completed', timestamp: now - 7_900, output: { type: 'text', text: 'ok' } }),
    ].join('\n'));

    const agg = collectContextStats({ home, days: 7, force: true });
    assert.equal(agg.totals.sessions, 3);
    assert.equal(agg.totals.inputTokens, 1500 + 4000);
    assert.equal(agg.totals.cacheReadTokens, 13500 + 18000);
    assert.equal(agg.totals.outputTokens, 350 + 500);
    assert.ok(agg.totals.estCostUSD > 0);
    assert.ok(typeof agg.dataHash === 'string' && agg.dataHash.length > 0);
    assert.equal(agg.byEngine.antigravity.sessions, 1);
    assert.equal(agg.byEngine.claude.sessions, 1);
    assert.equal(agg.byEngine.codebuddy.sessions, 1);
    assert.equal(agg.byEngine.codebuddy.tokens, 4500);
    assert.equal(agg.byEngine.codebuddy.cache, 18000);
    assert.equal(agg.toolUsage.read_file, 2);
    assert.equal(agg.toolUsage.PowerShell, 1);
    assert.equal(agg.fileTypes.JavaScript, 1);
    assert.equal(agg.fileTypes.TypeScript, 1);
    assert.equal(agg.fileTypes.Shell, 1);
    assert.equal(agg.skills['demo-skill'], 1);
    assert.ok(agg.installedSkills.some(s => s.name === 'demo-skill' && s.plugin === 'demo-plugin'));
    assert.equal(agg.programCounts.npm, 1);
    assert.equal(agg.programCounts.git, 1);
    assert.equal(agg.programCounts.pwsh, 1);
    assert.ok(agg.execSummary.total >= 3);
    assert.ok(Array.isArray(agg.sessions[0].workspace));

    const cbDetail = collectContextStats({ home, engine: 'codebuddy', sessionId: 'native-codebuddy-cb-sess-1', force: true });
    assert.equal(cbDetail.session?.id, 'cb-sess-1');
    assert.equal(cbDetail.session.tokens.input, 4000);
    assert.equal(cbDetail.session.tokens.cache, 18000);
    assert.equal(cbDetail.session.tokens.output, 500);
    assert.equal(cbDetail.session.tokens.costUSD, 0);
    assert.equal(cbDetail.session.stepRecords.length, 2);
    assert.equal(cbDetail.session.stepRecords[0].ttft, 1.5);
    assert.equal(cbDetail.session.stepRecords[0].durSec, 4);
    assert.equal(cbDetail.session.stepRecords[0].ctxT, 10000);
    assert.equal(cbDetail.session.stepRecords[0].cachePct, 80);
    assert.equal(cbDetail.session.fileChanges.length, 1);
    assert.deepEqual(cbDetail.session.fileChanges[0].changes.removed, ['v11.1']);
    assert.deepEqual(cbDetail.session.fileChanges[0].changes.added, ['v12.8']);
    assert.equal(cbDetail.session.execRecords.length, 1);
    assert.equal(cbDetail.session.execRecords[0].prog, 'pwsh');
    assert.ok(cbDetail.session.context.used === 12000);

    const detail = collectContextStats({ home, engine: 'antigravity', sessionId: 'sess-agy-1', force: true });
    assert.equal(detail.session?.id, 'sess-agy-1');
    assert.ok(detail.session.contextEvents.length >= 2);
    assert.equal(detail.session.fileOps[0].path, '~/demo/index.js');
    assert.equal(detail.session.fileChanges.length, 1);
    assert.deepEqual(detail.session.fileChanges[0].changes.removed, ['const a = 1;']);
    assert.deepEqual(detail.session.fileChanges[0].changes.added, ['const a = 2;']);
    assert.equal(detail.session.fileChanges[0].lineStart, 10);
    assert.equal(detail.session.stepRecords.length, 2);
    assert.equal(detail.session.stepRecords[1].model, 'Compact');

    const nativeDetail = collectContextStats({ home, engine: 'claude', sessionId: 'native-claude-sess-claude-1', force: true });
    assert.equal(nativeDetail.session?.id, 'sess-claude-1');
    assert.equal(nativeDetail.session.fileChanges.length, 1);
    assert.deepEqual(nativeDetail.session.fileChanges[0].changes.added, ['fixed()']);
    assert.equal(nativeDetail.session.execRecords[0].prog, 'git');
    assert.match(nativeDetail.session.execRecords[0].output, /On branch main/);
    assert.equal(nativeDetail.session.stepRecords.length, 1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('collectContextStats classifies Codex developer prompts, custom tool calls/outputs, and reasoning separately', async () => {
  const { collectContextStats } = await import('../desktop/context-stats.mjs');
  const home = mkdtempSync(join(tmpdir(), 'td-codex-ctx-'));
  try {
    const sessDir = join(home, '.codex', 'sessions', '2026', '12', '30');
    mkdirSync(sessDir, { recursive: true });
    const iso = new Date().toISOString();
    const id = 'rollout-2026-12-30T15-00-00-11112222-3333-4444-5555-666677778888';
    const sysText = 'You are Codex, an agent. '.repeat(20).trim();
    const skillsText = '<skills_instructions>Local skills list</skills_instructions>';
    const multiText = '<multi_agent_role>Root agent</multi_agent_role>';
    const toolOut = 'file content '.repeat(80).trim();
    writeFileSync(join(sessDir, `${id}.jsonl`), [
      JSON.stringify({ timestamp: iso, type: 'session_meta', payload: { id: '11112222-3333-4444-5555-666677778888', cwd: home, base_instructions: { text: sysText } } }),
      JSON.stringify({ timestamp: iso, type: 'turn_context', payload: { model: 'gpt-5.4' } }),
      JSON.stringify({ timestamp: iso, type: 'response_item', payload: { type: 'additional_tools', role: 'developer', tools: [{ type: 'custom', name: 'exec', description: 'Run JS' }] } }),
      JSON.stringify({ timestamp: iso, type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: sysText }] } }),
      JSON.stringify({ timestamp: iso, type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: skillsText }] } }),
      JSON.stringify({ timestamp: iso, type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: multiText }] } }),
      JSON.stringify({ timestamp: iso, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'check bug' }] } }),
      JSON.stringify({ timestamp: iso, type: 'response_item', payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: 'Inspecting logs' }], encrypted_content: 'X'.repeat(5000) } }),
      JSON.stringify({ timestamp: iso, type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id: 'c1', input: 'ls -la' } }),
      JSON.stringify({ timestamp: iso, type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c1', output: [{ type: 'input_text', text: toolOut }] } }),
      JSON.stringify({ timestamp: iso, type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] } }),
      JSON.stringify({ timestamp: iso, type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 10000, cached_input_tokens: 4000, output_tokens: 200, reasoning_output_tokens: 50 }, total_token_usage: { input_tokens: 10000, cached_input_tokens: 4000, output_tokens: 200, reasoning_output_tokens: 50 } } } }),
    ].join('\n'));

    const res = collectContextStats({ home, engine: 'codex', sessionId: `native-codex-${id}`, force: true });
    const parts = res.session?.context?.parts;
    assert.ok(parts);
    assert.equal(parts['助手消息'].chars, 5);
    assert.equal(parts['系统提示词'].chars, sysText.length);
    assert.equal(parts['技能注入'].chars, skillsText.length);
    assert.equal(parts['注入内容'].chars, multiText.length);
    assert.equal(parts['用户消息'].chars, 9);
    assert.equal(parts['模型思考'].chars, 'Inspecting logs'.length);
    assert.equal(parts['工具结果'].chars, toolOut.length);
    assert.ok(parts['工具定义'].chars > 'ls -la'.length);
    assert.equal(res.session.toolCalls.exec, 1);
    const devEvent = res.session.contextEvents.find(ev => ev.text.includes('You are Codex'));
    assert.equal(devEvent?.type, 'SYSTEM_PROMPT');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('relocateWorkspace preserves workspace id, clears missing flag, and blocks duplicates', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'triodock-relocate-ws-')));
  const dataDir = join(dir, 'data');
  const oldWsDir = join(dir, 'project-old');
  const movedWsDir = join(dir, 'project-new');
  const otherWsDir = join(dir, 'other');
  mkdirSync(oldWsDir, { recursive: true });
  mkdirSync(otherWsDir, { recursive: true });

  const service = createTrioDockService({ dataDir, autoDiscover: false, env: { ...process.env, TRIODOCK_NATIVE_HISTORY_HOME: dir } });
  await service.start();
  try {
    const created = await service.invoke('pickWorkspace', undefined, oldWsDir);
    const other = await service.invoke('pickWorkspace', undefined, otherWsDir);
    await service.invoke('hubCreateTask', { title: '迁移测试任务', workspace: oldWsDir });

    renameSync(oldWsDir, movedWsDir);
    const snapMissing = await service.invoke('snapshot');
    const missingItem = snapMissing.workspaces.find(w => w.id === created.id);
    assert.equal(missingItem?.missing, true);

    await assert.rejects(
      () => service.invoke('relocateWorkspace', created.id, other.path),
      /已绑定/,
    );

    const relocated = await service.invoke('relocateWorkspace', created.id, movedWsDir);
    assert.equal(relocated.id, created.id);
    assert.equal(relocated.missing, false);
    assert.equal(relocated.name, 'project-new');

    const snapAfter = await service.invoke('snapshot');
    assert.equal(snapAfter.workspaces.find(w => w.id === created.id)?.missing, false);
    assert.equal(snapAfter.hub.tasks[0]?.workspace.toLowerCase(), relocated.path.toLowerCase());
  } finally {
    await service.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pickAttachments returns partial results per file, removeAttachment guards paths, and mergeAttachments handles images', async () => {
  const { mergeAttachments, normalizeAttachmentBatch } = await import('../src/state/attachments.js');
  const dir = mkdtempSync(join(tmpdir(), 'triodock-att-batch-'));
  const dataDir = join(dir, 'data');
  const imgFile = join(dir, 'ok.png');
  const emptyFile = join(dir, 'empty.txt');
  const outsideFile = join(dir, 'keep.txt');
  mkdirSync(dir, { recursive: true });
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  writeFileSync(imgFile, pngBytes);
  writeFileSync(emptyFile, '');
  writeFileSync(outsideFile, 'do not delete');

  const service = createTrioDockService({
    dataDir,
    autoDiscover: false,
    platform: { pickFiles: async () => [imgFile, emptyFile] },
    env: { ...process.env, TRIODOCK_NATIVE_HISTORY_HOME: dir },
  });
  await service.start();
  try {
    const picked = await service.invoke('pickAttachments');
    const batch = normalizeAttachmentBatch(picked);
    assert.equal(batch.items.length, 1);
    assert.equal(batch.items[0].kind, 'image');
    assert.equal(existsSync(batch.items[0].path), true);
    assert.equal(batch.errors.length, 1);
    assert.match(batch.errors[0], /empty\.txt/);

    const merged = mergeAttachments(batch.items, [{ name: 'note.txt', text: 'hello' }]);
    assert.equal(merged.attachments.length, 2);
    assert.equal(merged.errors.length, 0);

    const guard = await service.invoke('removeAttachment', outsideFile);
    assert.equal(guard.removed, false);
    assert.equal(existsSync(outsideFile), true);

    const removed = await service.invoke('removeAttachment', batch.items[0].path);
    assert.equal(removed.removed, true);
    assert.equal(existsSync(batch.items[0].path), false);
  } finally {
    await service.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('collectContextStats classifies CodeBuddy cb_summary as injected and uses monotonic step numbers', async () => {
  const { collectContextStats } = await import('../desktop/context-stats.mjs');
  const home = mkdtempSync(join(tmpdir(), 'td-cb-summary-'));
  try {
    const projDir = join(home, '.codebuddy', 'projects', 'demo');
    mkdirSync(projDir, { recursive: true });
    const now = Date.now();
    const summaryText = `<cb_summary>${'Summary text '.repeat(40)}</cb_summary>`;
    writeFileSync(join(projDir, 'cb-sum-1.jsonl'), [
      JSON.stringify({ type: 'message', role: 'user', timestamp: now - 5000, content: [{ type: 'input_text', text: 'fix cuda' }] }),
      JSON.stringify({ type: 'message', role: 'assistant', timestamp: now - 4000, content: [{ type: 'output_text', text: 'ok' }], providerData: { stepSeq: 1, model: 'hy4.1-flash-free', usage: { input_tokens: 1000, output_tokens: 20, cache_read_input_tokens: 500 } } }),
      JSON.stringify({ type: 'message', role: 'user', timestamp: now - 3000, content: [{ type: 'input_text', text: summaryText }] }),
      JSON.stringify({ type: 'message', role: 'assistant', timestamp: now - 2000, content: [{ type: 'output_text', text: 'done' }], providerData: { stepSeq: 1, model: 'hy4.1-flash-free', usage: { input_tokens: 2000, output_tokens: 30, cache_read_input_tokens: 1000 } } }),
    ].join('\n'));

    const res = collectContextStats({ home, engine: 'codebuddy', sessionId: 'native-codebuddy-cb-sum-1', force: true });
    const parts = res.session?.context?.parts;
    assert.ok(parts);
    assert.equal(parts['用户消息'].chars, 'fix cuda'.length);
    assert.equal(parts['注入内容'].chars, summaryText.length);
    assert.deepEqual(res.session.stepRecords.map(r => r.step), [1, 2]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('resolveAcpApprovalDetails merges cached session/update toolCall instead of showing empty {}', async () => {
  const { resolveAcpApprovalDetails } = await import('../desktop/adapters/acp-approval.mjs');
  const tools = new Map([
    ['call-1', {
      toolCallId: 'call-1',
      kind: 'execute',
      title: 'pwsh',
      rawInput: {
        command: 'powershell -File ocr.ps1',
        justification: '用系统 OCR 读取截图',
      },
    }],
  ]);
  const res = resolveAcpApprovalDetails({ toolCallId: 'call-1' }, tools);
  assert.equal(res.kind, 'execute');
  assert.equal(res.itemId, 'call-1');
  assert.equal(res.command, 'powershell -File ocr.ps1');
  assert.equal(res.reason, '用系统 OCR 读取截图');
});

test('mergeToolCallUpdate preserves prior metadata and formatToolOutputText caps oversized output', async () => {
  const { mergeToolCallUpdate, formatToolOutputText } = await import('../desktop/adapters/acp-approval.mjs');
  const merged = mergeToolCallUpdate(
    { toolCallId: 'c1', title: 'bash', kind: 'execute', rawInput: { cmd: 'ls' }, locations: [{ path: 'a.txt' }] },
    { toolCallId: 'c1', title: '', rawInput: {}, locations: [], status: 'completed', rawOutput: 'ok' },
  );
  assert.equal(merged.title, 'bash');
  assert.deepEqual(merged.rawInput, { cmd: 'ls' });
  assert.deepEqual(merged.locations, [{ path: 'a.txt' }]);
  assert.equal(merged.status, 'completed');
  assert.equal(merged.rawOutput, 'ok');

  const big = 'x'.repeat(20000);
  const capped = formatToolOutputText({ rawOutput: big }, 1000);
  assert.ok(capped.length < 1100);
  assert.match(capped, /truncated 19000 chars/);
});

test('PromptQueueManager.pauseAllPending pauses every pending item in the queue', async () => {
  const { PromptQueueManager } = await import('../desktop/prompt-queue.mjs');
  const store = new Store(':memory:');
  try {
    const pq = new PromptQueueManager(store);
    const a = pq.enqueue({ agent: 'codex', sessionKey: 's1', prompt: 'first' });
    const b = pq.enqueue({ agent: 'codex', sessionKey: 's1', prompt: 'second' });
    pq.pauseAllPending(a.queueKey, 'failed');
    const items = pq.list(a.queueKey);
    assert.equal(items.length, 2);
    assert.equal(items[0].id, a.id);
    assert.equal(items[0].status, 'paused');
    assert.equal(items[1].id, b.id);
    assert.equal(items[1].status, 'paused');
  } finally {
    store.db.close();
  }
});

test('service.openPath blocks UNC paths and paths outside authorized workspaces', async () => {
  const root = mkdtempSync(join(tmpdir(), 'td-openpath-'));
  const ws = join(root, 'ws');
  const inside = join(ws, 'ok.txt');
  const outside = join(root, 'secret.txt');
  mkdirSync(ws, { recursive: true });
  writeFileSync(inside, 'ok', 'utf8');
  writeFileSync(outside, 'secret', 'utf8');
  const opened = [];
  const svc = createTrioDockService({
    dataDir: join(root, 'data'),
    autoDiscover: false,
    env: { ...process.env, TRIODOCK_NATIVE_HISTORY_HOME: root },
    platform: {
      openPath: async p => { opened.push(p); return ''; },
      showItemInFolder: p => { opened.push(p); },
    },
  });
  await svc.start();
  try {
    await svc.invoke('pickWorkspace', undefined, ws);
    assert.equal(await svc.invoke('openPath', '\\\\evil-server\\share\\file.txt'), false);
    assert.equal(await svc.invoke('openPath', outside), false);
    assert.equal(await svc.invoke('openPath', inside), true);
    assert.equal(opened.length, 1);
  } finally {
    await svc.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

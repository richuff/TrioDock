import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'triodock-stream-flush-')));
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

  const waitFor = async (predicate, timeoutMs = 1500) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (predicate()) return;
      await new Promise(r => setTimeout(r, 10));
    }
    throw new Error('waitFor timed out');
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
    { id: 'dup-b', title: '帮我卸载一下本机的comfyUI', status: 'done', priority: 'normal', progress: 100, assigneeName: 'OpenCode', workspace: 'D:\\Myscript', updatedAt: '2026-12-28T01:00:00Z' },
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

test('ProgressHub.deduplicateTasks merges duplicate goals and preserves reports; syncJob records progress changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'triodock-hub-dedup-'));
  const store = new Store(join(dir, 'triodock.sqlite'));
  try {
    const hub = new ProgressHub(store);
    hub.syncJob({ id: 'job-1', agent: 'codebuddy', title: '清理本机无用缓存文件并释放空间', prompt: 'p1', cwd: 'D:\\Mygit', state: 'running', created: '2026-12-27T01:00:00Z' }, '开始扫描');
    hub.syncJob({ id: 'job-1', agent: 'codebuddy', title: '清理本机无用缓存文件并释放空间', prompt: 'p1', cwd: 'D:\\Mygit', state: 'running', created: '2026-12-27T01:00:00Z' }, '已扫描 12 GB');
    hub.syncJob({ id: 'job-2', agent: 'opencode', title: '清理本机无用缓存文件并释放空间', prompt: 'p2', cwd: 'D:\\Myscript', state: 'done', output: '共释放 12 GB', created: '2026-12-27T02:00:00Z' }, '完成');
    // Retry that fails must NOT downgrade an already-done task from 100%
    hub.syncJob({ id: 'job-3', agent: 'opencode', title: '清理本机无用缓存文件并释放空间', prompt: 'p3', cwd: 'D:\\Myscript', state: 'failed', error: '额度不足', created: '2026-12-27T03:00:00Z' }, '重试中断');

    const snap = hub.snapshot();
    assert.equal(snap.tasks.length, 1);
    assert.equal(snap.tasks[0].status, 'done');
    assert.equal(snap.tasks[0].progress, 100);
    assert.ok(snap.reports.length >= 4);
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

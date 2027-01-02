import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Scheduler } from '../desktop/scheduler.mjs';
import { Store } from '../desktop/store.mjs';

function makeEnv(t) {
  const dir = mkdtempSync(join(tmpdir(), 'triodock-interrupt-'));
  const store = new Store(join(dir, 'test.sqlite'));
  const ws = { id: randomUUID(), name: 'Demo', path: dir, shared: [] };
  store.set('workspaces', [ws]);
  const scheduler = new Scheduler(store, {
    commands: () => ({ opencode: 'fixture-opencode', claude: 'fixture-claude', codex: 'fixture-codex' }),
    claudeKey: () => 'test-key',
    worktreeRoot: join(dir, 'wt'),
    changed: () => {},
  });
  // Prevent background child launch during unit tests
  scheduler.pump = () => {};
  t.after(() => {
    scheduler.closed = true;
    store.db?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { store, scheduler, workspaceId: ws.id };
}

test('continueAgent after cancel with sessionId attaches interruptedContext with thinking and partial output', t => {
  const { store, scheduler, workspaceId } = makeEnv(t);
  const first = scheduler.submit({
    agent: 'opencode',
    workspaceId,
    title: 'Analyze bug',
    prompt: '帮我分析为什么登录失败',
  }, undefined, { requireAutomatic: true });
  store.append(first, 'frame:1', {
    op: 'put',
    blockId: 'think-1',
    block: { kind: 'summary', content: { text: '检查 auth.js 的 token 刷新逻辑' } },
  });
  store.append(first, 'frame:2', {
    op: 'put',
    blockId: 'tool-1',
    block: { kind: 'tool', name: 'read_file', path: 'src/auth.js' },
  });
  store.save({
    ...store.job(first.id),
    state: 'canceled',
    sessionId: 'sess-oc-1',
    resumable: true,
    output: '我先看了 auth.js，发现…',
  });

  const next = scheduler.continueAgent(first.id, '继续刚才的分析，直接修吧', 'opencode');
  assert.equal(next.resumeSessionId, 'sess-oc-1');
  assert.match(next.interruptedContext || '', /帮我分析为什么登录失败/);
  assert.match(next.interruptedContext || '', /检查 auth\.js 的 token 刷新逻辑/);
  assert.match(next.interruptedContext || '', /read_file: src\/auth\.js/);
  assert.match(next.interruptedContext || '', /我先看了 auth\.js，发现…/);
});

test('continueAgent after cancel without sessionId seeds thinking trace and interrupted status', t => {
  const { store, scheduler, workspaceId } = makeEnv(t);
  const first = scheduler.submit({
    agent: 'opencode',
    workspaceId,
    title: 'Early stop',
    prompt: '帮我优化首页性能',
  }, undefined, { requireAutomatic: true });
  store.append(first, 'frame:1', {
    op: 'put',
    blockId: 'think-1',
    block: { kind: 'summary', content: { text: '准备检查首屏 bundle 大小' } },
  });
  store.save({
    ...store.job(first.id),
    state: 'canceled',
    output: '',
  });

  const next = scheduler.continueAgent(first.id, '顺便把图片懒加载也加上', 'opencode');
  assert.equal(next.resumeSessionId, undefined);
  assert.ok(Array.isArray(next.importedSeed) && next.importedSeed.length >= 2);
  const assistantSeed = next.importedSeed.find(m => m.role === 'assistant');
  assert.ok(assistantSeed);
  assert.match(assistantSeed.text, /被中断/);
  assert.match(assistantSeed.text, /准备检查首屏 bundle 大小/);
});

test('continueAgent blacklists broken sessionIds across the conversation', t => {
  const { store, scheduler, workspaceId } = makeEnv(t);
  const t1 = scheduler.submit({
    agent: 'claude',
    workspaceId,
    title: 'Turn 1',
    prompt: '第一步',
  }, undefined, { requireAutomatic: true });
  store.save({ ...store.job(t1.id), state: 'done', sessionId: 'bad-sess', output: '完成了第一步' });

  const t2 = scheduler.continueAgent(t1.id, '第二步', 'claude');
  store.save({ ...store.job(t2.id), state: 'failed', error: 'session not found: bad-sess' });

  const t3 = scheduler.continueAgent(t2.id, '重试第二步', 'claude');
  assert.equal(t3.resumeSessionId, undefined);
  assert.ok(Array.isArray(t3.importedSeed) && t3.importedSeed.some(m => m.text.includes('完成了第一步')));
});

test('retry preserves sessionId, thinking trace context, and attempt 0 timeline blocks', t => {
  const { store, scheduler, workspaceId } = makeEnv(t);
  const job = scheduler.submit({
    agent: 'claude',
    workspaceId,
    title: 'Retry test',
    prompt: '修改配置并跑测试',
  }, undefined, { requireAutomatic: true });
  store.append(job, 'frame:1', {
    op: 'put',
    blockId: 'think-0',
    block: { kind: 'summary', content: { text: '已经定位到 tsconfig.json 的路径别名问题' } },
  });
  store.save({
    ...store.job(job.id),
    state: 'failed',
    sessionId: 'claude-sess-42',
    resumable: true,
    output: '正在检查 tsconfig…',
    error: '429 rate_limit_error',
  });

  const retried = scheduler.retry(job.id);
  assert.equal(retried.attempt, 1);
  assert.equal(retried.resumeSessionId, 'claude-sess-42');
  assert.match(retried.priorAttemptContext || '', /已经定位到 tsconfig\.json 的路径别名问题/);
  assert.match(retried.priorAttemptContext || '', /正在检查 tsconfig…/);
  assert.match(retried.priorAttemptContext || '', /429 rate_limit_error/);
  // Attempt 0 timeline blocks remain intact for UI display
  const blocks = store.turnBlocks(job.id);
  assert.ok(blocks.some(b => b.kind === 'summary' && b.content?.text?.includes('tsconfig.json')));
});

test('retry drops broken resumeSessionId on session-not-found and falls back to seeded context', t => {
  const { store, scheduler, workspaceId } = makeEnv(t);
  const t1 = scheduler.submit({
    agent: 'claude',
    workspaceId,
    title: 'First',
    prompt: '记住代号 AZURE-9',
  }, undefined, { requireAutomatic: true });
  store.save({ ...store.job(t1.id), state: 'done', sessionId: 'gone-sess', output: '好的，已记住 AZURE-9。' });

  const t2 = scheduler.continueAgent(t1.id, '代号是什么？', 'claude');
  store.save({
    ...store.job(t2.id),
    state: 'failed',
    error: 'No conversation found with session ID gone-sess',
  });

  const retried = scheduler.retry(t2.id);
  assert.equal(retried.resumeSessionId, null);
  assert.ok(Array.isArray(retried.importedSeed) && retried.importedSeed.some(m => m.text.includes('AZURE-9')));
  assert.match(retried.priorAttemptContext || '', /代号是什么/);
});

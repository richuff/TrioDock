import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../desktop/store.mjs';
import { PromptQueueManager, MAX_PROMPT_QUEUE_SIZE, buildQueueKey, formatPromptWithAttachments } from '../desktop/prompt-queue.mjs';
import { buildSnippet, searchConversations } from '../desktop/search.mjs';
import { Scheduler } from '../desktop/scheduler.mjs';

test('PromptQueueManager persists across Store reopen and isolates keys by engine + session', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'triodock-queue-'));
  const dbPath = join(dir, 'triodock.sqlite');
  try {
    const store1 = new Store(dbPath);
    const q1 = new PromptQueueManager(store1);
    const codexItem = q1.enqueue({
      agent: 'codex',
      sessionKey: 'ws-shared',
      workspaceId: 'ws-shared',
      prompt: '检查 Codex 队列',
      attachments: [{ name: 'shot.png', kind: 'image', path: 'C:/tmp/shot.png', mimeType: 'image/png' }],
      settings: { write: true, review: 'auto', effort: 'high' },
    });
    const claudeItem = q1.enqueue({
      agent: 'claude',
      sessionKey: 'ws-shared',
      workspaceId: 'ws-shared',
      prompt: '检查 Claude 队列',
      attachments: [{ name: 'notes.md', kind: 'text', text: 'hello world' }],
    });
    assert.notEqual(codexItem.queueKey, claudeItem.queueKey);
    assert.equal(codexItem.queueKey, buildQueueKey('codex', 'ws-shared'));
    store1.db.close();

    const store2 = new Store(dbPath);
    const q2 = new PromptQueueManager(store2);
    const codexList = q2.list('codex:ws-shared');
    const claudeList = q2.list('claude:ws-shared');
    assert.equal(codexList.length, 1);
    assert.equal(claudeList.length, 1);
    assert.equal(codexList[0].attachments[0].path, 'C:/tmp/shot.png');
    assert.equal(codexList[0].settings.effort, 'high');
    assert.equal(claudeList[0].attachments[0].text, 'hello world');
    store2.db.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('PromptQueueManager rejects 6th item without dropping the 1st item', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'triodock-queue-cap-'));
  try {
    const store = new Store(join(dir, 'triodock.sqlite'));
    const queue = new PromptQueueManager(store);
    for (let i = 1; i <= MAX_PROMPT_QUEUE_SIZE; i++) {
      queue.enqueue({ agent: 'deepseek', sessionKey: 'conv-1', prompt: `msg-${i}` });
    }
    assert.throws(
      () => queue.enqueue({ agent: 'deepseek', sessionKey: 'conv-1', prompt: 'msg-6' }),
      /待发送队列已满/,
    );
    const list = queue.list('deepseek:conv-1');
    assert.equal(list.length, MAX_PROMPT_QUEUE_SIZE);
    assert.deepEqual(list.map(item => item.prompt), ['msg-1', 'msg-2', 'msg-3', 'msg-4', 'msg-5']);
    store.db.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('PromptQueueManager pause blocks head draining, move reorders, and markUrgent promotes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'triodock-queue-ops-'));
  try {
    const store = new Store(join(dir, 'triodock.sqlite'));
    const queue = new PromptQueueManager(store);
    const a = queue.enqueue({ agent: 'codex', sessionKey: 'c1', prompt: 'first' });
    const b = queue.enqueue({ agent: 'codex', sessionKey: 'c1', prompt: 'second' });
    const c = queue.enqueue({ agent: 'codex', sessionKey: 'c1', prompt: 'third' });

    queue.move(c.id, 'up');
    assert.deepEqual(queue.list('codex:c1').map(x => x.id), [a.id, c.id, b.id]);

    queue.pause(a.id, '模拟失败');
    assert.equal(queue.peekDispatchable('codex:c1'), null);

    queue.markUrgent(b.id);
    const urgent = queue.peekDispatchable('codex:c1', { onlyUrgent: true });
    assert.equal(urgent.id, b.id);
    assert.equal(queue.list('codex:c1')[0].id, b.id);

    queue.remove(b.id);
    assert.equal(queue.peekDispatchable('codex:c1'), null);
    queue.resume(a.id);
    assert.equal(queue.peekDispatchable('codex:c1').id, a.id);

    const formatted = formatPromptWithAttachments('请看附件', [
      { name: 'a.txt', kind: 'text', text: 'line1' },
      { name: 'b.png', kind: 'image', path: 'D:/b.png' },
    ]);
    assert.match(formatted, /\[附件 a\.txt\]\nline1\n\[附件结束\]/);
    assert.match(formatted, /\[图片 b\.png\]\n路径: D:\/b\.png\n\[图片结束\]/);
    store.db.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('buildSnippet centers around match and returns accurate slice bounds', () => {
  const text = '前置上下文'.repeat(12) + ' 核心关键词NeedleText ' + '后续内容'.repeat(12);
  const hit = buildSnippet(text, 'needletext', 12);
  assert.ok(hit);
  assert.equal(hit.snippet.slice(hit.matchStart, hit.matchEnd).toLowerCase(), 'needletext');
  assert.ok(hit.snippet.startsWith('…'));
  assert.ok(hit.snippet.endsWith('…'));
});

test('searchConversations filters by agent, workspace, archived state, and searches native turns', async () => {
  const jobs = [
    {
      id: 'j1', conversationId: 'conv-a', agent: 'codex', workspaceId: 'ws-1', workspaceName: 'Alpha',
      title: '重构队列', prompt: '请修复待发送队列丢失', output: '已完成持久化 sqlite 表', updated: '2026-12-30T01:00:00Z', created: '2026-12-30T00:50:00Z',
    },
    {
      id: 'j2', conversationId: 'conv-a', agent: 'codex', workspaceId: 'ws-1', workspaceName: 'Alpha',
      title: '重构队列', prompt: '再加个容量限制', output: '第六条提示sqlite错误', updated: '2026-12-30T02:00:00Z', created: '2026-12-30T01:55:00Z',
    },
    {
      id: 'j-arch', conversationId: 'conv-arch', agent: 'claude', workspaceId: 'ws-2', workspaceName: 'Beta',
      title: '归档对话', prompt: 'sqlite 归档搜索词', output: 'archived result', updated: '2026-12-29T02:00:00Z', created: '2026-12-29T01:55:00Z',
    },
    {
      id: 'j-side', conversationId: 'conv-side', agent: 'codex', workspaceId: 'ws-1', workspaceName: 'Alpha',
      title: '侧问', prompt: 'sqlite should be ignored', sideQuestion: true, updated: '2026-12-30T03:00:00Z',
    },
  ];
  const nativeChats = [
    { id: 'native-claude-1', agent: 'claude', workspaceId: 'ws-2', workspaceName: 'Beta', title: '历史原生会话', preview: '普通预览', updated: '2026-12-28T01:00:00Z' },
  ];
  const archives = { 'conv-arch': true };
  const readNativeTurns = async chat => (chat.id === 'native-claude-1'
    ? [{ prompt: '你好', output: '没什么' }, { prompt: '请排查 sqlite WAL 锁冲突', output: '建议 busy_timeout' }]
    : []);

  // Default excludes archived and sideQuestion
  const all = await searchConversations({ jobs, nativeChats, archives, readNativeTurns }, { query: 'sqlite' });
  assert.equal(all.results.some(item => item.conversationId === 'conv-arch'), false);
  assert.equal(all.results.some(item => item.conversationId === 'conv-side'), false);
  assert.equal(all.results.filter(item => item.conversationId === 'conv-a').length, 2);
  const nativeHit = all.results.find(item => item.conversationId === 'native-claude-1');
  assert.ok(nativeHit);
  assert.equal(nativeHit.turnIndex, 1);
  assert.equal(nativeHit.field, 'prompt');

  // Archived only
  const onlyArchived = await searchConversations({ jobs, nativeChats, archives, readNativeTurns }, { query: 'sqlite', archived: 'only' });
  assert.equal(onlyArchived.results.length, 1);
  assert.equal(onlyArchived.results[0].conversationId, 'conv-arch');

  // Agent + workspace filter
  const filtered = await searchConversations({ jobs, nativeChats, archives, readNativeTurns }, { query: 'sqlite', agent: 'codex', workspaceId: 'ws-1', archived: 'include' });
  assert.ok(filtered.results.length >= 1);
  assert.ok(filtered.results.every(item => item.agent === 'codex' && item.workspaceId === 'ws-1'));
});

test('Scheduler invokes onJobSettled when canceling a queued job', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'triodock-sched-settled-'));
  try {
    const store = new Store(join(dir, 'triodock.sqlite'));
    const settled = [];
    store.set('workspaces', [{ id: '11111111-1111-4111-8111-111111111111', name: 'Demo', path: dir, shared: [] }]);
    const scheduler = new Scheduler(store, {
      commands: () => ({}),
      changed: () => {},
      onJobSettled: job => settled.push(job),
    });
    const job = store.create({
      id: '22222222-2222-4222-8222-222222222222',
      agent: 'codex',
      workspaceId: '11111111-1111-4111-8111-111111111111',
      title: 'queued',
      prompt: 'hello',
      state: 'queued',
    });
    await scheduler.cancel(job.id);
    assert.equal(settled.length, 1);
    assert.equal(settled[0].id, job.id);
    assert.equal(settled[0].state, 'canceled');
    store.db.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('notification navigation IPC and web action allowlists are wired', async () => {
  const [mainSrc, preloadSrc, httpSrc] = await Promise.all([
    readFile('desktop/main.mjs', 'utf8'),
    readFile('desktop/preload.cjs', 'utf8'),
    readFile('server/http.mjs', 'utf8'),
  ]);
  assert.match(mainSrc, /triodock:navigate-job/);
  assert.match(mainSrc, /openApproval:\s*payload\?\.kind === 'approval' \|\| payload\?\.kind === 'permission'/);
  assert.match(preloadSrc, /onNavigateJob\(/);
  assert.match(preloadSrc, /'promptQueue'/);
  assert.match(preloadSrc, /'searchConversations'/);
  assert.match(httpSrc, /'promptQueue'/);
  assert.match(httpSrc, /'searchConversations'/);
});

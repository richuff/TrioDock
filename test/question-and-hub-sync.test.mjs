import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../desktop/store.mjs';
import { ProgressHub } from '../server/hub.mjs';
import { fetchClaudeBalance } from '../desktop/usage.mjs';
import { extractChoices } from '../src/state/question-parser.js';

test('extractChoices parses CodeBuddy A/B recommendation block cleanly', () => {
  const sample = `需要确认两点才能动手：

1. **\`richuff-ui\` 的来源**：请说明包名或本地路径。
2. **React 的接入方式**：可选方案：
   - **A（推荐）**：允许我加入 Vite + React 构建链、并放宽 \`server.mjs\` 静态目录，你在本地执行 \`npm i && npm run build\`；
   - **B**：保持零构建，用 CDN 的 React/ReactDOM UMD + \`richuff-ui\` UMD（需运行时联网）。

告诉我 \`richuff-ui\` 的具体来源和选择 A/B，我就开始改。`;

  const parsed = extractChoices(sample);
  assert.ok(parsed);
  assert.equal(parsed.options.length, 2);
  assert.equal(parsed.options[0].id, 'A');
  assert.equal(parsed.options[0].recommended, true);
  assert.equal(parsed.options[1].id, 'B');
  assert.equal(parsed.options[1].recommended, false);
  assert.match(parsed.question, /A\/B/);
});

test('extractChoices ignores ordinary numbered lists and fenced code blocks', () => {
  assert.equal(extractChoices('已修改以下文件：\n1. src/a.js\n2. src/b.js\n完成。'), null);
  assert.equal(extractChoices('示例：\n```js\n// A. foo\n// B. bar\n```\n结束。'), null);
});

test('extractChoices handles explicit numbered choices when prompted', () => {
  const text = '请选择下一步：\n1. 直接重构并跑测试\n2. 先出设计方案';
  const parsed = extractChoices(text);
  assert.ok(parsed);
  assert.equal(parsed.options.length, 2);
  assert.equal(parsed.options[0].id, '1');
  assert.equal(parsed.options[1].id, '2');
});

test('extractChoices keeps full untruncated option text and description even at length 43', () => {
  const longOpt = '重装 Git for Windows 到默认位置（最稳）：彻底退出 Grok Build 并清理残留路径后重新安装';
  const parsed = extractChoices(`请选择：\n1. ${longOpt}\n2. 仅修改环境变量`);
  assert.ok(parsed);
  assert.ok(parsed.options[0].label.endsWith('…'));
  assert.equal(parsed.options[0].fullText, longOpt);
  assert.equal(parsed.options[0].description, longOpt);
  const edge43 = '一'.repeat(43);
  const edgeParsed = extractChoices(`请选择：\n1. ${edge43}\n2. 取消`);
  assert.equal(edgeParsed.options[0].label.length, 43);
  assert.equal(edgeParsed.options[0].description, edge43);
});

test('ProgressHub.syncJob updates task status without emitting synthetic hub_reports spam', () => {
  const dir = mkdtempSync(join(tmpdir(), 'triodock-hubsync-'));
  const store = new Store(join(dir, 'triodock.sqlite'));
  try {
    const hub = new ProgressHub(store, { changed: () => {} });
    const baseJob = {
      id: '11111111-1111-4111-8111-111111111111',
      agent: 'codebuddy',
      title: '重构前端',
      prompt: '使用 richuff-ui 重构',
      cwd: 'D:\\Mygit\\claude-ops-web',
      created: new Date().toISOString(),
    };
    hub.syncJob({ ...baseJob, state: 'queued' }, '已加入队列');
    hub.syncJob({ ...baseJob, state: 'running' }, '正在执行');
    hub.syncJob({ ...baseJob, state: 'running' }, '流式输出更新');
    hub.syncJob({ ...baseJob, state: 'done', output: '已完成分析，等待选择 A/B。' }, '任务已完成');

    const snap = hub.snapshot();
    assert.equal(snap.agents.length, 1);
    assert.equal(snap.agents[0].client, 'codebuddy');
    assert.equal(snap.agents[0].status, 'idle');
    assert.equal(snap.tasks.length, 1);
    assert.equal(snap.tasks[0].status, 'done');
    assert.equal(snap.tasks[0].progress, 100);
    // Lifecycle sync updates task status/progress only; reports must come from explicit AI/user calls.
    assert.equal(snap.reports.length, 0);
  } finally {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ProgressHub collapses multi-turn follow-up jobs into one conversation task and preserves AI title', () => {
  const dir = mkdtempSync(join(tmpdir(), 'triodock-hubconv-'));
  const store = new Store(join(dir, 'triodock.sqlite'));
  try {
    const titles = {};
    const hub = new ProgressHub(store, {
      changed: () => {},
      getConversationTitle: convId => titles[convId] || '',
    });
    const convId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const turn2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    hub.syncJob({
      id: convId,
      agent: 'codebuddy',
      title: '审查 TrioDock 当前改动与剩余缺陷',
      prompt: '审查代码',
      state: 'done',
      output: '完成初轮审查',
      created: '2026-12-29T01:00:00.000Z',
    }, '任务已完成');

    // Follow-up turn with short prompt must attach to the same conversation row and keep meaningful title.
    hub.syncJob({
      id: turn2,
      conversationId: convId,
      agent: 'codebuddy',
      title: '删了',
      prompt: '删了',
      state: 'running',
      created: '2026-12-29T01:05:00.000Z',
    }, '已开始执行');

    let snap = hub.snapshot();
    assert.equal(snap.tasks.length, 1);
    assert.equal(snap.tasks[0].id, convId);
    assert.equal(snap.tasks[0].title, '审查 TrioDock 当前改动与剩余缺陷');
    assert.equal(snap.tasks[0].status, 'in_progress');
    assert.equal(snap.tasks[0].progress, 35);
    assert.match(snap.tasks[0].currentAction, /删了/);

    // AI title update renames the conversation's task row in place.
    titles[convId] = 'TrioDock 代码审查与清理';
    assert.equal(hub.setTaskTitle(convId, titles[convId]), true);
    hub.syncJob({
      id: turn2,
      conversationId: convId,
      agent: 'codebuddy',
      title: '删了',
      prompt: '删了',
      state: 'done',
      output: '已删除',
      created: '2026-12-29T01:05:00.000Z',
    }, '任务已完成');

    snap = hub.snapshot();
    assert.equal(snap.tasks.length, 1);
    assert.equal(snap.tasks[0].title, 'TrioDock 代码审查与清理');
    assert.equal(snap.tasks[0].status, 'done');
    assert.equal(snap.tasks[0].progress, 100);
    assert.equal(snap.reports.length, 0);
  } finally {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ProgressHub ignores bare slash commands, upgrades trivial descriptions, and supports manual description edit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'triodock-hubslash-'));
  const store = new Store(join(dir, 'triodock.sqlite'));
  try {
    const hub = new ProgressHub(store, { changed: () => {} });
    hub.syncJob({
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      agent: 'deepseek',
      title: '/compact',
      prompt: '/compact',
      state: 'running',
      created: '2026-12-29T02:00:00.000Z',
    }, '已开始执行');
    assert.equal(hub.snapshot().tasks.length, 0);

    const dshConv = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    store.db.prepare(`
      INSERT INTO hub_tasks (id, title, description, workspace, status, priority, progress, created_by, created_at, updated_at)
      VALUES (?, ?, ?, '', 'failed', 'normal', 35, 'deepseek', '2026-12-29T03:00:00.000Z', '2026-12-29T03:00:00.000Z')
    `).run(dshConv, '排查电脑上 VSCode', '/compact');
    hub.syncJob({
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      conversationId: dshConv,
      agent: 'deepseek',
      title: '帮我查一下MyScript的TickDock的bug',
      prompt: '帮我查一下MyScript的TickDock的bug',
      state: 'running',
      created: '2026-12-29T03:10:00.000Z',
    }, '已开始执行');
    const upgraded = hub.snapshot().tasks.find(t => t.id === dshConv);
    assert.equal(upgraded.description, '帮我查一下MyScript的TickDock的bug');

    hub.updateTask({ taskId: dshConv, title: '审查 TickDock Bug', description: '检查并优化 TickDock' });
    const edited = hub.snapshot().tasks.find(t => t.id === dshConv);
    assert.equal(edited.title, '审查 TickDock Bug');
    assert.equal(edited.description, '检查并优化 TickDock');

    hub.syncJob({
      id: 'sq-job-1',
      conversationId: 'sq-job-1',
      agent: 'codebuddy',
      workspaceId: 'ws-1',
      title: '侧问：测试不入看板',
      prompt: '解释这段代码',
      state: 'done',
      sideQuestion: true,
      created: '2026-12-29T03:20:00.000Z',
    }, '任务已完成');
    assert.equal(hub.snapshot().tasks.find(t => t.id === 'sq-job-1'), undefined);
  } finally {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ProgressHub skips meaningless pings/smoke tests, derives imported task titles from prompt, and zeroes immediate failures', () => {
  const dir = mkdtempSync(join(tmpdir(), 'triodock-hubfilter-'));
  const store = new Store(join(dir, 'triodock.sqlite'));
  try {
    const hub = new ProgressHub(store, { changed: () => {} });
    const junkJobs = [
      { id: '10000000-0000-4000-8000-000000000001', agent: 'deepseek', title: '1', prompt: '1', state: 'running' },
      { id: '10000000-0000-4000-8000-000000000002', agent: 'deepseek', title: 'SSH会话连接', prompt: '1', importedFrom: 'deepseek:old-ssh', state: 'failed', error: 'timeout' },
      { id: '10000000-0000-4000-8000-000000000003', agent: 'deepseek', title: 'Reply with exactly the two', prompt: 'Reply with exactly the two letters OK.', state: 'done' },
      { id: '10000000-0000-4000-8000-000000000004', agent: 'codebuddy', title: '你好', prompt: '你好', state: 'done' },
      { id: '10000000-0000-4000-8000-000000000005', agent: 'deepseek', title: 'jix', prompt: 'jix', state: 'failed' },
    ];
    for (const j of junkJobs) hub.syncJob(j, '测试');
    assert.equal(hub.snapshot().tasks.length, 0);

    // Imported session with a real task prompt must use the prompt goal as task title, not the stale session title
    const realId = '20000000-0000-4000-8000-000000000001';
    hub.syncJob({
      id: realId,
      agent: 'deepseek',
      title: '排查电脑上 VSCode',
      prompt: '帮我查一下MyScript的TrioDock的bug和可以优化的项',
      importedFrom: 'deepseek:old-vscode',
      state: 'running',
      created: '2026-12-29T04:00:00.000Z',
    }, '开始执行');
    let task = hub.snapshot().tasks.find(t => t.id === realId);
    assert.ok(task);
    assert.equal(task.title, '帮我查一下MyScript的TrioDock的bug和可以优化的项');
    assert.equal(task.progress, 35);

    // Immediate first-turn failure with no output should reset progress to 0 instead of sticking at 35%
    hub.syncJob({
      id: realId,
      agent: 'deepseek',
      title: '排查电脑上 VSCode',
      prompt: '帮我查一下MyScript的TrioDock的bug和可以优化的项',
      importedFrom: 'deepseek:old-vscode',
      state: 'failed',
      error: '429 rate limit',
      output: '',
      created: '2026-12-29T04:00:00.000Z',
    }, '执行失败');
    task = hub.snapshot().tasks.find(t => t.id === realId);
    assert.equal(task.status, 'failed');
    assert.equal(task.progress, 0);

    // Manual board task title must NOT be overwritten by sidebar conversation title on later turns
    const convTitles = { [realId]: '旧会话名字' };
    const hubWithTitles = new ProgressHub(store, { changed: () => {}, getConversationTitle: id => convTitles[id] || '' });
    hubWithTitles.updateTask({ taskId: realId, title: '排查 TrioDock Bug 与优化项' });
    hubWithTitles.syncJob({
      id: '20000000-0000-4000-8000-000000000002',
      conversationId: realId,
      agent: 'deepseek',
      title: '继续',
      prompt: '继续',
      state: 'running',
      created: '2026-12-29T04:05:00.000Z',
    }, '继续执行');
    task = hubWithTitles.snapshot().tasks.find(t => t.id === realId);
    assert.equal(task.title, '排查 TrioDock Bug 与优化项');
  } finally {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fetchClaudeBalance rejects spoofed/HTTP BigModel hosts and aggregates max output_tokens per message id', async () => {
  const home = mkdtempSync(join(tmpdir(), 'triodock-sec-'));
  try {
    mkdirSync(join(home, '.claude', 'projects', 'p1'), { recursive: true });
    writeFileSync(join(home, '.claude', 'projects', 'p1', 's.jsonl'), [
      JSON.stringify({ timestamp: new Date().toISOString(), message: { id: 'm1', model: 'glm-5.3', usage: { input_tokens: 100, output_tokens: 5 } } }),
      JSON.stringify({ timestamp: new Date().toISOString(), message: { id: 'm1', model: 'glm-5.3', usage: { input_tokens: 100, output_tokens: 900 } } }),
    ].join('\n'));
    let called = false;
    const fetchImpl = async () => { called = true; throw new Error('must not call'); };
    for (const badUrl of ['https://evil-bigmodel.cn.attacker.com/api', 'https://jazz.ai/api', 'http://open.bigmodel.cn/api']) {
      const res = await fetchClaudeBalance({ home, baseUrl: badUrl, authToken: 'secret-tok', fetchImpl });
      assert.equal(called, false, `Should not leak token to ${badUrl}`);
      assert.equal(res.source, 'claude-local-jsonl');
      assert.equal(res.badge, '今 1K');
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

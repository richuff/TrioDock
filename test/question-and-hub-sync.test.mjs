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

test('ProgressHub.syncJob tracks TrioDock built-in agent lifecycle and deduplicates unchanged ticks', () => {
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
    // queued -> running -> done (duplicate running tick skipped!)
    assert.equal(snap.reports.length, 3);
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

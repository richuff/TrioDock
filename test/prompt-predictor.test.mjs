import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPredictPrompt,
  cleanPredictedPrompt,
  generateNextPromptPrediction,
} from '../desktop/prompt-predictor.mjs';

test('buildPredictPrompt includes recent turns compactly and strips code fences', () => {
  const prompt = buildPredictPrompt([
    { role: 'user', text: '修复登录页样式' },
    { role: 'assistant', text: '已修改 board.css：\n```css\n.a { color: red }\n```\n刷新即可查看。' },
  ]);
  assert.match(prompt, /用户：修复登录页样式/);
  assert.match(prompt, /助手：已修改 board\.css： \[代码块\] 刷新即可查看。/);
  assert.equal(buildPredictPrompt([]), '');
});

test('cleanPredictedPrompt strips prefixes/quotes and rejects filler or errors', () => {
  assert.equal(cleanPredictedPrompt('下一句：「再检查一下手机端暗色模式」'), '再检查一下手机端暗色模式');
  assert.equal(cleanPredictedPrompt('1. 运行测试并打包镜像'), '运行测试并打包镜像');
  assert.equal(cleanPredictedPrompt('好的。'), '');
  assert.equal(cleanPredictedPrompt('继续'), '');
  assert.equal(cleanPredictedPrompt('429 rate limit exceeded'), '');
  assert.equal(cleanPredictedPrompt('Error: unauthorized'), '');
  assert.equal(cleanPredictedPrompt(''), '');
});

test('generateNextPromptPrediction returns empty cleanly when no backend is available', async () => {
  const res = await generateNextPromptPrediction({
    turns: [{ role: 'user', text: '帮我查 bug' }, { role: 'assistant', text: '已查到原因并给出方案。' }],
    commands: {},
    skipOllama: true,
    timeoutMs: 1000,
  });
  assert.equal(res, '');
});

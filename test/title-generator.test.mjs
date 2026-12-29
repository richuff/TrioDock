import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanGeneratedTitle, fallbackTitle, generateConversationTitle } from '../desktop/title-generator.mjs';

test('cleanGeneratedTitle strips quotes, prefixes, punctuation, and errors', () => {
  assert.equal(cleanGeneratedTitle('标题：“修复项目选择弹层溢出Bug。”'), '修复项目选择弹层溢出Bug');
  assert.equal(cleanGeneratedTitle('Title: Fix popup overflow\nExtra line'), 'Fix popup overflow');
  assert.equal(cleanGeneratedTitle('Error: unauthorized'), '');
  assert.equal(cleanGeneratedTitle('`优化 SSH 侧边栏布局`'), '优化 SSH 侧边栏布局');
  assert.equal(cleanGeneratedTitle('1. 接入 Obsidian 知识库'), '接入 Obsidian 知识库');
});

test('fallbackTitle strips polite filler and keeps concise core clause', () => {
  assert.equal(fallbackTitle('请帮我修复一下弹层溢出的问题，有一部分超出页面了'), '修复一下弹层溢出的问题');
  assert.equal(fallbackTitle('@codebuddy 帮我排查登录接口超时'), '排查登录接口超时');
});

test('generateConversationTitle skips very short prompts and falls back cleanly without CLIs', async () => {
  assert.equal(await generateConversationTitle({ prompt: '你好', commands: {}, skipOllama: true }), '');
  const title = await generateConversationTitle({
    prompt: '请帮我把 Obsidian 知识库接入到 TrioDock 的扩展管理入口里面',
    commands: {},
    skipOllama: true,
  });
  assert.ok(title.length >= 4 && title.length <= 24);
  assert.equal(title.includes('请帮我'), false);
});

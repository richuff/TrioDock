import test from 'node:test';
import assert from 'node:assert/strict';
import { detectSelfDelegation, normalizeEngineAlias } from '../src/state/delegation.js';
import {
  buildSelfDelegationGuardNote,
  detectSelfDelegation as detectBackendSelfDelegation,
  hasDelegationIntent,
} from '../desktop/delegation.mjs';

test('normalizeEngineAlias maps common engine spellings cleanly', () => {
  assert.equal(normalizeEngineAlias('OpenCode'), 'opencode');
  assert.equal(normalizeEngineAlias('@codebuddy'), 'codebuddy');
  assert.equal(normalizeEngineAlias('Claude Code'), 'claude');
  assert.equal(normalizeEngineAlias('agy'), 'antigravity');
  assert.equal(normalizeEngineAlias('OpenAI Codex'), 'codex');
  assert.equal(normalizeEngineAlias('unknown-tool'), null);
});

test('detectSelfDelegation catches Chinese natural-language self assignment and strips leading clause', () => {
  const res = detectSelfDelegation('将任务指派给opencode，重新设计一下这个网页，用richuff-ui来改网页', 'opencode');
  assert.ok(res?.matched);
  assert.equal(res.targetAgent, 'opencode');
  assert.equal(res.strippedPrompt, '重新设计一下这个网页，用richuff-ui来改网页');

  const res2 = detectSelfDelegation('请把当前任务委派给 CodeBuddy：修复登录报错', 'codebuddy');
  assert.ok(res2?.matched);
  assert.equal(res2.strippedPrompt, '修复登录报错');

  const res3 = detectSelfDelegation('转交给 agy，帮我审查改动', 'antigravity');
  assert.ok(res3?.matched);
  assert.equal(res3.strippedPrompt, '帮我审查改动');
});

test('detectSelfDelegation catches @self mention and English delegate phrasing', () => {
  const mention = detectSelfDelegation('@opencode 重新设计网页', 'opencode');
  assert.ok(mention?.matched);
  assert.equal(mention.kind, 'mention');
  assert.equal(mention.strippedPrompt, '重新设计网页');

  const en = detectSelfDelegation('Please delegate this task to codex: add tests', 'codex');
  assert.ok(en?.matched);
  assert.equal(en.strippedPrompt, 'add tests');
});

test('detectSelfDelegation ignores other agents and normal prose mentioning current agent', () => {
  assert.equal(detectSelfDelegation('将任务指派给codebuddy，重新设计网页', 'opencode'), null);
  assert.equal(detectSelfDelegation('@codebuddy 重新设计网页', 'opencode'), null);
  assert.equal(detectSelfDelegation('请排查 opencode 适配器的报错', 'opencode'), null);
  assert.equal(detectSelfDelegation('检查 desktop/adapters/opencode.mjs 里的超时逻辑', 'opencode'), null);
});

test('backend delegation guard matches self assignment and builds non-empty note', () => {
  assert.ok(detectBackendSelfDelegation('将任务指派给opencode，重新设计一下这个网页', 'opencode')?.matched);
  assert.equal(detectBackendSelfDelegation('将任务指派给codebuddy，重新设计一下这个网页', 'opencode'), null);
  const note = buildSelfDelegationGuardNote('opencode');
  assert.match(note, /OpenCode/);
  assert.match(note, /严禁/);
  assert.match(note, /CodeBuddy/);
});

test('hasDelegationIntent ignores ordinary prompts that only mention an engine or file name', () => {
  assert.equal(hasDelegationIntent('检查 desktop/adapters/opencode.mjs 里的超时逻辑'), false);
  assert.equal(hasDelegationIntent('帮我审查这段代码的并发风险'), false);
  assert.equal(hasDelegationIntent('请检查 opencode 适配器的重连逻辑'), false);
  assert.equal(hasDelegationIntent('mail me at foo@codex.com'), false);
  assert.equal(hasDelegationIntent('文档里写的 `@codex` 触发逻辑有问题'), false);
  assert.equal(hasDelegationIntent('看这段代码：\n```\n@codebuddy hello\n```'), false);
});

test('hasDelegationIntent detects explicit handoff and collaboration requests', () => {
  assert.equal(hasDelegationIntent('让 codex 审查这批改动'), true);
  assert.equal(hasDelegationIntent('把任务交给 CodeBuddy 处理'), true);
  assert.equal(hasDelegationIntent('@codebuddy 修复登录接口'), true);
  assert.equal(hasDelegationIntent('Please delegate this task to codex'), true);
  assert.equal(hasDelegationIntent('帮我问问 @codex 的意见'), true);
});

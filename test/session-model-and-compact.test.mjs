import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('server preferences persists per-session model selections separately from agent defaults', () => {
  const serviceMjs = readFileSync(new URL('../server/service.mjs', import.meta.url), 'utf8');
  assert.match(serviceMjs, /sessionModel:\s*z\.object\(\{\s*agent:\s*agentId,\s*sessionId:\s*z\.string\(\)/);
  assert.match(serviceMjs, /next\.sessionModels\s*=\s*Object\.fromEntries/);
});

test('AgentWorkspace scopes model selection per conversation and saves to sessionModel', () => {
  const mainJsx = readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8');
  assert.match(mainJsx, /session-model\/\$\{agent\}:\$\{sessionModelScope\}/);
  assert.match(mainJsx, /api\.preferences\(\{\s*sessionModel:\s*\{\s*agent,\s*sessionId:\s*sessionModelScope/);
  assert.match(mainJsx, /<AutoCompactToast[\s\S]*?modelKey=\{modelId \|\| ''\}/);
});

test('ComposerToolbar toggleFast delegates solely to saveModel to avoid cross-session leak', () => {
  const toolbar = readFileSync(new URL('../src/components/ComposerToolbar.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(toolbar, /change\(\{\s*serviceTier:\s*next\s*\}\)/);
});

test('AutoCompactToast defaults to family scope and skips same-model switches', () => {
  const i18n = readFileSync(new URL('../src/context-panel/agy-i18n.js', import.meta.url), 'utf8');
  assert.match(i18n, /acScope:\s*'family'/);
  const ctx = readFileSync(new URL('../src/components/ContextOverview.jsx', import.meta.url), 'utf8');
  assert.match(ctx, /const sameModelKey = Boolean\(/);
  assert.match(ctx, /const sameModelLabel = displayLabel === st\.lastModel \|\| modelFamily\(displayLabel\) === modelFamily\(st\.lastModel\)/);
  assert.match(ctx, /if \(sameModelKey \|\| sameModelLabel\) \{/);
});

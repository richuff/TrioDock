import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('codex and claude provider model normalization allows up to 200 models', () => {
  const codex = readFileSync(new URL('../desktop/codex-providers.mjs', import.meta.url), 'utf8');
  const claude = readFileSync(new URL('../desktop/claude-providers.mjs', import.meta.url), 'utf8');
  assert.match(codex, /if \(out\.length >= 200\) break;/);
  assert.match(claude, /if \(out\.length >= 200\) break;/);
});

test('service codexModels and claudeModels re-fetch active provider /models when force=true', () => {
  const service = readFileSync(new URL('../server/service.mjs', import.meta.url), 'utf8');
  assert.match(service, /if \(activeCp && force\)[\s\S]*?testClaudeProviderConnection/);
  assert.match(service, /if \(force\)[\s\S]*?testCodexProviderConnection/);
});

test('all three provider panels auto-import all fetched models without manual clicking', () => {
  const codexPanel = readFileSync(new URL('../src/components/CodexProvidersPanel.jsx', import.meta.url), 'utf8');
  const claudePanel = readFileSync(new URL('../src/components/ClaudeProvidersPanel.jsx', import.meta.url), 'utf8');
  const dshPanel = readFileSync(new URL('../src/components/DeepSeekProvidersPanel.jsx', import.meta.url), 'utf8');
  assert.match(codexPanel, /已自动导入 \$\{added\} 个模型/);
  assert.doesNotMatch(codexPanel, /testResult\.models\.slice\(0, 24\)/);
  assert.match(claudePanel, /已自动导入 \$\{added\} 个模型/);
  assert.doesNotMatch(claudePanel, /testResult\.models\.slice\(0, 24\)/);
  assert.match(dshPanel, /已自动导入 \$\{additions\.length\} 个模型/);
});

test('ComposerToolbar refresh button spins immediately and CSS covers both spinning classes', () => {
  const toolbar = readFileSync(new URL('../src/components/ComposerToolbar.jsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/chat-controls.css', import.meta.url), 'utf8');
  assert.match(toolbar, /refreshingModels/);
  assert.match(toolbar, /className=\{loading \? 'spinning' : undefined\}/);
  assert.match(css, /\.model-menu-refresh \.is-spinning/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExtensionsHub } from '../desktop/extensions-hub.mjs';

test('extensionsHub separates TrioDock plugins from Antigravity/Obsidian and enforces spec validation', () => {
  const root = mkdtempSync(join(tmpdir(), 'triodock-ext-test-'));
  const homeDir = join(root, 'home');
  const dataDir = join(root, 'data');
  try {
    // Seed an Antigravity external plugin
    const agDir = join(homeDir, '.gemini', 'config', 'plugins', 'ext-sample');
    mkdirSync(agDir, { recursive: true });
    writeFileSync(join(agDir, 'plugin.json'), JSON.stringify({ name: 'ext-sample', version: '1.0.0', description: 'AG plugin' }));

    const hub = createExtensionsHub({ homeDir, dataDir, env: {} });
    const s0 = hub.snapshot();
    assert.equal(s0.counts.plugins, 0);
    assert.equal(s0.counts.antigravityPlugins, 1);
    assert.equal(s0.counts.externalPlugins, 1);
    assert.equal(s0.triodockPluginsDir, join(dataDir, 'plugins'));

    // Scaffold sample TrioDock plugin
    const sample = hub.createSamplePlugin();
    assert.equal(existsSync(join(sample.path, 'plugin.json')), true);
    assert.equal(sample.snapshot.counts.plugins, 1);
    assert.equal(sample.snapshot.triodockPlugins[0].valid, true);
    assert.equal(sample.snapshot.triodockPlugins[0].enabled, true);
    assert.equal(sample.snapshot.triodockPlugins[0].skillCount, 1);
    assert.equal(sample.snapshot.triodockPlugins[0].hasRules, true);
    assert.ok(sample.snapshot.skills.some(s => s.source === 'triodock' && s.name === 'hello-triodock'));

    // Cannot overwrite existing sample plugin
    assert.throws(() => hub.createSamplePlugin(), /已存在/);

    // Toggle off hides its skill from active skills list & persists state
    const disabledSnap = hub.togglePlugin('hello-triodock', false);
    assert.equal(disabledSnap.triodockPlugins[0].enabled, false);
    assert.equal(disabledSnap.skills.some(s => s.source === 'triodock' && s.name === 'hello-triodock'), false);

    // Invalid manifest with path traversal is flagged
    const badDir = join(dataDir, 'plugins', 'bad-plugin');
    mkdirSync(badDir, { recursive: true });
    writeFileSync(join(badDir, 'plugin.json'), JSON.stringify({
      schemaVersion: 2,
      id: 'BAD ID',
      name: '',
      version: 'not-semver',
      capabilities: ['unknown'],
      entry: { mcp: '../evil.json' },
    }));
    const sBad = hub.snapshot();
    const bad = sBad.triodockPlugins.find(p => p.path === badDir);
    assert.ok(bad);
    assert.equal(bad.valid, false);
    assert.ok(bad.issues.some(i => i.includes('schemaVersion')));
    assert.ok(bad.issues.some(i => i.includes('..')));

    // Spec reader returns plugin specification content
    const spec = hub.readPluginSpec();
    assert.ok(spec.content.includes('TrioDock 插件接入规范'));
    assert.ok(spec.content.includes('plugin.json'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

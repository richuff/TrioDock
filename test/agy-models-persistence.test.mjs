import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  groupAntigravityModels,
  normalizeAntigravitySelection,
  resolveAntigravityModel,
} from '../desktop/discovery.mjs';
import { createTrioDockService } from '../server/service.mjs';

const sampleAgyRaw = [
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
  { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' },
  { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
  { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
  { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
  { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
  { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
  { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
  { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
  { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)' },
];

test('groupAntigravityModels groups effort variants and keeps orchestrators/singletons standalone', () => {
  const grouped = groupAntigravityModels(sampleAgyRaw);
  assert.equal(grouped.length, 5);
  const neon = grouped.find(m => m.id === 'gemini-4-neon');
  assert.equal(neon.label, 'Gemini 4 Neon');
  assert.deepEqual(neon.efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(neon.defaultEffort, 'medium');
  assert.equal(neon.variantIds.xhigh, 'gemini-4-neon-xhigh');

  const hydrogen = grouped.find(m => m.id === 'gemini-4-hydrogen');
  assert.deepEqual(hydrogen.efforts, ['low', 'medium', 'high']);
  assert.equal(hydrogen.variantIds.high, 'gemini-4-hydrogen-high');

  // Orchestrators and single-effort models stay standalone
  assert.ok(grouped.some(m => m.id === 'gemini-pro-orchestrator-neon' && !m.efforts));
  assert.ok(grouped.some(m => m.id === 'gemini-pro-orchestrator' && !m.efforts));
  assert.ok(grouped.some(m => m.id === 'gpt-oss-120b-medium' && !m.efforts));

  // Idempotent when called on already-grouped models
  assert.deepEqual(groupAntigravityModels(grouped), grouped);
});

test('normalizeAntigravitySelection and resolveAntigravityModel round-trip legacy and grouped IDs', () => {
  const grouped = groupAntigravityModels(sampleAgyRaw);
  assert.deepEqual(
    normalizeAntigravitySelection(grouped, 'gemini-4-hydrogen-medium', ''),
    { modelId: 'gemini-4-hydrogen', effort: 'medium' },
  );
  assert.deepEqual(
    resolveAntigravityModel(grouped, 'gemini-4-neon', 'xhigh'),
    { modelId: 'gemini-4-neon-xhigh', effort: undefined },
  );
  assert.deepEqual(
    resolveAntigravityModel(grouped, 'gemini-4-neon', ''),
    { modelId: 'gemini-4-neon-medium', effort: undefined },
  );
  assert.deepEqual(
    resolveAntigravityModel(grouped, 'gemini-pro-orchestrator-neon', 'high'),
    { modelId: 'gemini-pro-orchestrator-neon', effort: 'high' },
  );
});

test('service preferences persist permanently across server restarts', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'triodock-persist-'));
  let first;
  let second;
  try {
    first = createTrioDockService({ dataDir, mode: 'server', autoDiscover: false, env: { ...process.env, TRIODOCK_NATIVE_HISTORY_HOME: dataDir } });
    await first.start();
    await first.invoke('preferences', { theme: 'dark', colorTheme: 'wisteria', wallpaperStyle: 'subtle', motion: false });
    await first.invoke('preferences', { lastPage: 'antigravity', lastWorkspace: 'ws-1', sidebarCollapsed: true });
    await first.invoke('preferences', { composerModel: { agent: 'antigravity', modelId: 'gemini-4-neon', effort: 'xhigh' } });
    await first.invoke('preferences', { composerPermission: { agent: 'antigravity', write: true, review: 'auto', followUp: false } });
    await first.invoke('preferences', { agentProject: { agent: 'antigravity', workspaceId: 'ws-1' } });
    await first.invoke('preferences', { layout: { changesWidth: 420, artifactWidth: 510 } });
    await first.invoke('preferences', { readMarker: { id: 'job-1', updated: '2026-12-26T10:00:00Z' } });
    await first.stop();
    first = null;

    second = createTrioDockService({ dataDir, mode: 'server', autoDiscover: false, env: { ...process.env, TRIODOCK_NATIVE_HISTORY_HOME: dataDir } });
    await second.start();
    const p = second.snapshot().preferences;
    assert.equal(p.theme, 'dark');
    assert.equal(p.colorTheme, 'wisteria');
    assert.equal(p.wallpaperStyle, 'subtle');
    assert.equal(p.motion, false);
    assert.equal(p.lastPage, 'antigravity');
    assert.equal(p.lastWorkspace, 'ws-1');
    assert.equal(p.sidebarCollapsed, true);
    assert.deepEqual(p.composerModels.antigravity, { modelId: 'gemini-4-neon', effort: 'xhigh' });
    assert.deepEqual(p.composerPermissions.antigravity, { write: true, review: 'auto', followUp: false });
    assert.equal(p.agentProjects.antigravity, 'ws-1');
    assert.deepEqual(p.layout, { changesWidth: 420, artifactWidth: 510 });
    assert.equal(p.readMarkers['job-1'], '2026-12-26T10:00:00Z');
  } catch (err) {
    console.error('TEST_ERROR:', err);
    throw err;
  } finally {
    await first?.stop().catch(() => {});
    await second?.stop().catch(() => {});
    await rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }
});

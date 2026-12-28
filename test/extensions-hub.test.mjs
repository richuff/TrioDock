import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExtensionsHub } from '../desktop/extensions-hub.mjs';

test('extensions-hub builds redacted MCP matrix and syncs Obsidian across all 4 CLI clients', () => {
  const home = mkdtempSync(join(tmpdir(), 'td-ext-home-'));
  const vault = join(home, 'vault');
  try {
    mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
    mkdirSync(join(home, '.codex'), { recursive: true });
    mkdirSync(join(home, '.config', 'opencode'), { recursive: true });
    mkdirSync(join(home, '.codebuddy'), { recursive: true });
    mkdirSync(join(vault, '.obsidian', 'plugins', 'obsidian-local-rest-api'), { recursive: true });

    writeFileSync(join(home, '.gemini', 'config', 'obsidian-mcp-bridge.mjs'), '// bridge');
    writeFileSync(join(home, '.gemini', 'config', 'mcp_config.json'), JSON.stringify({
      mcpServers: {
        obsidian: {
          command: 'node',
          args: [join(home, '.gemini', 'config', 'obsidian-mcp-bridge.mjs')],
          env: { OBSIDIAN_API_KEY: 'super-secret', OBSIDIAN_API_URL: 'https://127.0.0.1:27124/mcp' },
        },
      },
    }));
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { existing: { command: 'echo', args: ['hi'] } } }));
    writeFileSync(join(home, '.config', 'opencode', 'opencode.json'), JSON.stringify({ mcp: { servers: { existing: { type: 'local', command: ['echo'] } } } }));
    writeFileSync(join(home, '.codebuddy', 'mcp.json'), JSON.stringify({ mcpServers: {} }));
    writeFileSync(join(home, '.codex', 'config.toml'), '[mcp_servers.existing]\ncommand = "echo"\n');
    writeFileSync(join(vault, '.obsidian', 'community-plugins.json'), JSON.stringify(['obsidian-local-rest-api']));
    writeFileSync(join(vault, '.obsidian', 'plugins', 'obsidian-local-rest-api', 'data.json'), JSON.stringify({ port: 27124, apiKey: 'secret' }));
    writeFileSync(join(vault, '.obsidian', 'plugins', 'obsidian-local-rest-api', 'manifest.json'), JSON.stringify({ name: 'Local REST API', version: '3.0.0' }));

    const hub = createExtensionsHub({ homeDir: home, vaultPathOverride: vault });
    const snap1 = hub.snapshot();
    const obs = snap1.mcp.find(m => m.name === 'obsidian');
    assert.ok(obs);
    assert.deepEqual(obs.envKeys, ['OBSIDIAN_API_KEY', 'OBSIDIAN_API_URL']);
    assert.equal(JSON.stringify(obs).includes('super-secret'), false);
    assert.equal(obs.clients.antigravity, true);
    assert.equal(obs.clients.claude, false);
    assert.equal(snap1.plugins.some(p => p.source === 'obsidian' && p.name === 'Local REST API'), true);

    const syncRes = hub.syncMcp({ name: 'obsidian', clients: ['claude', 'codex', 'opencode', 'codebuddy'] });
    assert.deepEqual(syncRes.updated, ['claude', 'codex', 'opencode', 'codebuddy']);

    const obs2 = syncRes.snapshot.mcp.find(m => m.name === 'obsidian');
    assert.equal(obs2.connectedCount, 5);
    assert.equal(JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')).mcpServers.existing.command, 'echo');
    assert.equal(JSON.parse(readFileSync(join(home, '.config', 'opencode', 'opencode.json'), 'utf8')).mcp.servers.obsidian.type, 'local');
    assert.match(readFileSync(join(home, '.codex', 'config.toml'), 'utf8'), /\[mcp_servers\.obsidian\]/);
    assert.match(readFileSync(join(home, '.codex', 'config.toml'), 'utf8'), /\[mcp_servers\.obsidian\.env\]/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('extensions-hub confines Obsidian vault and Skill reads safely', () => {
  const home = mkdtempSync(join(tmpdir(), 'td-ext-safe-'));
  const vault = join(home, 'vault');
  try {
    mkdirSync(join(vault, 'notes'), { recursive: true });
    mkdirSync(join(home, '.claude', 'skills', 'demo-skill'), { recursive: true });
    writeFileSync(join(home, '.claude', 'skills', 'demo-skill', 'SKILL.md'), '---\nname: demo-skill\ndescription: Demo desc\n---\n# Hello\n');
    writeFileSync(join(home, 'outside.md'), 'secret');

    const hub = createExtensionsHub({ homeDir: home, vaultPathOverride: vault });
    hub.obsidianWrite('notes/hello', '# Hello\n\nObsidian sync works.');
    const list = hub.obsidianList('notes');
    assert.equal(list.entries[0].name, 'hello.md');
    assert.equal(hub.obsidianRead('notes/hello.md').content.includes('Obsidian sync works'), true);
    assert.equal(hub.obsidianSearch('sync works').results.length, 1);
    assert.throws(() => hub.obsidianRead('../outside.md'), /超出/);
    assert.throws(() => hub.obsidianWrite('../evil.md', 'bad'), /超出/);

    const snap = hub.snapshot();
    assert.equal(snap.skills[0].name, 'demo-skill');
    assert.equal(snap.skills[0].description, 'Demo desc');
    assert.equal(hub.readSkill(snap.skills[0].path).content.includes('# Hello'), true);
    assert.throws(() => hub.readSkill(join(home, 'outside.md')), /SKILL\.md/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

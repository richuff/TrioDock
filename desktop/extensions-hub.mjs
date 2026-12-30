import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP_DIRS = new Set(['.git', '.obsidian', '.trash', 'node_modules', '.DS_Store']);
const MAX_NOTE_BYTES = 200 * 1024;
const MAX_SEARCH_RESULTS = 30;
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const VALID_CAPABILITIES = new Set(['mcp', 'skills', 'rules', 'prompts', 'ui']);
const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const FALLBACK_PLUGIN_SPEC = `# TrioDock 插件接入规范（v1）

插件目录：\`<TrioDock dataDir>/plugins/<plugin-id>/\`

必备文件：\`plugin.json\`（包含 \`schemaVersion: 1\`、\`id\`、\`name\`、\`version\`、\`description\`、\`capabilities\`）。
可选目录/文件：\`mcp.json\`、\`skills/<name>/SKILL.md\`、\`rules/*.md\`、\`prompts/templates.json\`、\`README.md\`。
安全红线：禁止硬编码密钥、禁止 \`..\` 路径越界、扫描阶段不执行插件脚本。
`;

function isSafeRelativeEntry(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || isAbsolute(trimmed) || trimmed.includes('\0')) return false;
  const norm = trimmed.replace(/\\/g, '/');
  if (norm.split('/').some(part => part === '..')) return false;
  return true;
}

function validateTrioDockManifest(manifest, dirName) {
  const issues = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return ['缺少或无法解析 plugin.json'];
  }
  const id = String(manifest.id || '').trim();
  if (!id) issues.push('缺少 id 字段');
  else if (!PLUGIN_ID_RE.test(id)) issues.push('id 仅支持小写字母、数字、点、下划线、短横线（1-64位）');
  if (!String(manifest.name || '').trim()) issues.push('缺少 name 字段');
  const version = String(manifest.version || '').trim();
  if (!version) issues.push('缺少 version 字段');
  else if (!VERSION_RE.test(version)) issues.push('version 建议使用语义化版本（如 1.0.0）');
  if (manifest.schemaVersion !== undefined && manifest.schemaVersion !== 1) {
    issues.push(`暂不支持的 schemaVersion：${manifest.schemaVersion}`);
  }
  if (manifest.capabilities !== undefined) {
    if (!Array.isArray(manifest.capabilities)) {
      issues.push('capabilities 必须为数组');
    } else {
      for (const cap of manifest.capabilities) {
        if (!VALID_CAPABILITIES.has(cap)) issues.push(`未知 capability：${cap}`);
      }
    }
  }
  if (manifest.entry && typeof manifest.entry === 'object') {
    for (const [k, v] of Object.entries(manifest.entry)) {
      if (v !== undefined && v !== '' && !isSafeRelativeEntry(v)) {
        issues.push(`entry.${k} 不能使用绝对路径或包含 ..`);
      }
    }
  }
  if (id && dirName && id !== dirName) {
    issues.push(`建议目录名（${dirName}）与 plugin.json 的 id（${id}）保持一致`);
  }
  return issues;
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!existsSync(filePath)) return fallback;
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, obj) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

function isInsideDir(rootDir, targetPath) {
  const rel = relative(resolve(rootDir), resolve(targetPath));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function parseFrontmatter(text) {
  const raw = String(text || '');
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { name: '', description: '' };
  const fm = m[1];
  const get = key => {
    const line = fm.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'));
    if (!line) return '';
    return line[1].trim().replace(/^["']|["']$/g, '');
  };
  return { name: get('name'), description: get('description') };
}

function parseTomlMcpServers(tomlText) {
  const servers = {};
  const lines = String(tomlText || '').split(/\r?\n/);
  let current = '';
  let sectionKind = '';
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const sec = line.match(/^\[mcp_servers\.(?:"([^"]+)"|([A-Za-z0-9_-]+))(\.env)?\]$/);
    if (sec) {
      current = sec[1] || sec[2];
      sectionKind = sec[3] ? 'env' : 'main';
      if (!servers[current]) servers[current] = { command: '', args: [], url: '', env: {} };
      continue;
    }
    if (line.startsWith('[')) {
      current = '';
      sectionKind = '';
      continue;
    }
    if (!current) continue;
    const kv = line.match(/^([A-Za-z0-9._-]+)\s*=\s*(.+)$/);
    if (!kv) continue;
    const [, key, rawVal] = kv;
    const unquote = s => s.trim().replace(/^["']|["']$/g, '');
    if (sectionKind === 'env') {
      servers[current].env[key] = unquote(rawVal);
    } else if (key === 'command') {
      servers[current].command = unquote(rawVal);
    } else if (key === 'url') {
      servers[current].url = unquote(rawVal);
    } else if (key === 'args') {
      try {
        const parsed = JSON.parse(rawVal);
        if (Array.isArray(parsed)) servers[current].args = parsed.map(String);
      } catch {
        servers[current].args = [];
      }
    }
  }
  return servers;
}

function tomlEscape(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function upsertTomlMcpServer(tomlText, name, def) {
  const safeName = String(name).replace(/[^A-Za-z0-9._-]/g, '');
  if (!safeName) throw new Error('无效的 MCP 服务名称');
  const lines = String(tomlText || '').split(/\r?\n/);
  const filtered = [];
  let skipping = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('[')) {
      skipping = new RegExp(`^\\[mcp_servers\\.${safeName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\.|\\])`).test(trimmed);
    }
    if (!skipping) filtered.push(line);
  }
  while (filtered.length > 0 && filtered[filtered.length - 1].trim() === '') filtered.pop();

  const block = [];
  block.push(`[mcp_servers.${safeName}]`);
  if (def.url) {
    block.push(`url = "${tomlEscape(def.url)}"`);
  } else {
    block.push(`command = "${tomlEscape(def.command)}"`);
    if (Array.isArray(def.args) && def.args.length > 0) {
      block.push(`args = [${def.args.map(a => `"${tomlEscape(a)}"`).join(', ')}]`);
    }
  }
  const envEntries = Object.entries(def.env || {}).filter(([, v]) => v !== undefined && v !== null);
  if (envEntries.length > 0) {
    block.push('');
    block.push(`[mcp_servers.${safeName}.env]`);
    for (const [k, v] of envEntries) {
      block.push(`${k} = "${tomlEscape(v)}"`);
    }
  }
  return [...filtered, '', ...block, ''].join('\n');
}

function normalizeServerDef(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (Array.isArray(raw.command)) {
    return {
      transport: raw.type || 'stdio',
      command: String(raw.command[0] || ''),
      args: raw.command.slice(1).map(String),
      url: raw.url ? String(raw.url) : '',
      env: raw.env && typeof raw.env === 'object' ? { ...raw.env } : raw.environment && typeof raw.environment === 'object' ? { ...raw.environment } : {},
    };
  }
  return {
    transport: raw.url || raw.serverUrl ? 'http' : (raw.type || 'stdio'),
    command: raw.command ? String(raw.command) : '',
    args: Array.isArray(raw.args) ? raw.args.map(String) : [],
    url: raw.url || raw.serverUrl ? String(raw.url || raw.serverUrl) : '',
    env: raw.env && typeof raw.env === 'object' ? { ...raw.env } : {},
  };
}

function summarizeCommand(def) {
  if (!def) return '';
  if (def.url) {
    try {
      const u = new URL(def.url);
      return `${u.protocol}//${u.host}${u.pathname}`;
    } catch {
      return def.url.slice(0, 80);
    }
  }
  const args = (def.args || []).map(a => (a.length > 48 ? `${basename(a)}` : a));
  return [basename(def.command || ''), ...args].filter(Boolean).join(' ').slice(0, 120);
}

export function createExtensionsHub({ homeDir = homedir(), dataDir = '', vaultPathOverride = '', env = process.env } = {}) {
  const defaultTrioDockPluginsDir = dataDir
    ? join(dataDir, 'plugins')
    : join(homeDir, '.triodock', 'plugins');
  const extraDirs = String(env?.TRIODOCK_PLUGINS_DIR || '')
    .split(delimiter)
    .map(s => s.trim())
    .filter(Boolean);
  const paths = {
    triodockPlugins: defaultTrioDockPluginsDir,
    triodockExtraPlugins: extraDirs,
    triodockStateFile: join(defaultTrioDockPluginsDir, '.state.json'),
    antigravityMcp: join(homeDir, '.gemini', 'config', 'mcp_config.json'),
    claude: join(homeDir, '.claude.json'),
    codex: join(homeDir, '.codex', 'config.toml'),
    opencode: join(homeDir, '.config', 'opencode', 'opencode.json'),
    codebuddy: join(homeDir, '.codebuddy', 'mcp.json'),
    obsidianConfig: join(homeDir, 'AppData', 'Roaming', 'obsidian', 'obsidian.json'),
    obsidianBridge: join(homeDir, '.gemini', 'config', 'obsidian-mcp-bridge.mjs'),
    antigravityPlugins: join(homeDir, '.gemini', 'config', 'plugins'),
    antigravityBuiltinSkills: join(homeDir, '.gemini', 'antigravity', 'builtin', 'skills'),
    claudeSkills: join(homeDir, '.claude', 'skills'),
    codexSkills: join(homeDir, '.codex', 'skills'),
    agentsSkills: join(homeDir, '.agents', 'skills'),
    codebuddySkills: join(homeDir, '.codebuddy', 'skills'),
  };

  function readPluginState() {
    const raw = readJsonSafe(paths.triodockStateFile, null);
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  }

  function writePluginState(nextState) {
    mkdirSync(paths.triodockPlugins, { recursive: true });
    writeJsonAtomic(paths.triodockStateFile, nextState);
  }

  function allTrioDockPluginRoots() {
    return [...new Set([paths.triodockPlugins, ...paths.triodockExtraPlugins])];
  }

  function resolveVault() {
    if (vaultPathOverride) {
      return {
        name: basename(vaultPathOverride),
        path: resolve(vaultPathOverride),
        exists: existsSync(vaultPathOverride),
      };
    }
    const cfg = readJsonSafe(paths.obsidianConfig, null);
    const entries = Object.values(cfg?.vaults || {});
    if (entries.length === 0) return { name: '', path: '', exists: false };
    const open = entries.find(v => v?.open) || entries.sort((a, b) => (b?.ts || 0) - (a?.ts || 0))[0];
    const p = String(open?.path || '');
    return {
      name: p ? basename(p) : '',
      path: p,
      exists: Boolean(p && existsSync(p)),
    };
  }

  function readAllMcpRaw() {
    const antigravity = {};
    const agJson = readJsonSafe(paths.antigravityMcp, null);
    for (const [k, v] of Object.entries(agJson?.mcpServers || {})) antigravity[k] = normalizeServerDef(v);

    const claude = {};
    const clJson = readJsonSafe(paths.claude, null);
    for (const [k, v] of Object.entries(clJson?.mcpServers || {})) claude[k] = normalizeServerDef(v);

    const codex = {};
    if (existsSync(paths.codex)) {
      try {
        const parsed = parseTomlMcpServers(readFileSync(paths.codex, 'utf8'));
        for (const [k, v] of Object.entries(parsed)) codex[k] = normalizeServerDef(v);
      } catch {}
    }

    const opencode = {};
    const ocJson = readJsonSafe(paths.opencode, null);
    const ocServers = { ...(ocJson?.mcp?.servers || {}), ...(ocJson?.mcpServers || {}) };
    for (const [k, v] of Object.entries(ocServers)) {
      if (k === 'servers') continue;
      opencode[k] = normalizeServerDef(v);
    }

    const codebuddy = {};
    const cbJson = readJsonSafe(paths.codebuddy, null);
    for (const [k, v] of Object.entries(cbJson?.mcpServers || {})) codebuddy[k] = normalizeServerDef(v);

    return { antigravity, claude, codex, opencode, codebuddy };
  }

  function collectMcpMatrix() {
    const raw = readAllMcpRaw();
    const names = new Set();
    for (const map of Object.values(raw)) for (const k of Object.keys(map)) names.add(k);

    const list = [];
    for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
      const def = raw.antigravity[name] || raw.claude[name] || raw.codex[name] || raw.opencode[name] || raw.codebuddy[name];
      const clients = {
        antigravity: Boolean(raw.antigravity[name]),
        claude: Boolean(raw.claude[name]),
        codex: Boolean(raw.codex[name]),
        opencode: Boolean(raw.opencode[name]),
        codebuddy: Boolean(raw.codebuddy[name]),
      };
      const connectedCount = Object.values(clients).filter(Boolean).length;
      list.push({
        name,
        transport: def?.transport || 'stdio',
        summary: summarizeCommand(def),
        envKeys: Object.keys(def?.env || {}).sort(),
        clients,
        connectedCount,
        syncable: Boolean(def && (def.command || def.url)),
      });
    }
    return list;
  }

  function collectTrioDockPlugins() {
    const state = readPluginState();
    const list = [];
    const seenIds = new Set();
    for (const root of allTrioDockPluginRoots()) {
      if (!existsSync(root)) continue;
      let dirs = [];
      try {
        dirs = readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.'));
      } catch {
        continue;
      }
      for (const entry of dirs) {
        const dir = join(root, entry.name);
        const manifestPath = join(dir, 'plugin.json');
        const manifest = readJsonSafe(manifestPath, null);
        const issues = validateTrioDockManifest(manifest, entry.name);
        const rawId = String(manifest?.id || entry.name).trim();
        const pluginId = `triodock:${rawId}`;
        if (seenIds.has(pluginId)) continue;
        seenIds.add(pluginId);

        const skillsRel = isSafeRelativeEntry(manifest?.entry?.skillsDir) ? manifest.entry.skillsDir : 'skills';
        const rulesRel = isSafeRelativeEntry(manifest?.entry?.rulesDir) ? manifest.entry.rulesDir : 'rules';
        const mcpRel = isSafeRelativeEntry(manifest?.entry?.mcp) ? manifest.entry.mcp : 'mcp.json';
        const promptsRel = isSafeRelativeEntry(manifest?.entry?.prompts) ? manifest.entry.prompts : join('prompts', 'templates.json');

        const skillsDir = join(dir, skillsRel);
        let skillCount = 0;
        if (isInsideDir(dir, skillsDir) && existsSync(skillsDir)) {
          try {
            skillCount = readdirSync(skillsDir, { withFileTypes: true })
              .filter(d => d.isDirectory() && existsSync(join(skillsDir, d.name, 'SKILL.md'))).length;
          } catch {}
        }
        const rulesDir = join(dir, rulesRel);
        let hasRules = false;
        if (isInsideDir(dir, rulesDir) && existsSync(rulesDir)) {
          try {
            hasRules = readdirSync(rulesDir).some(f => /\.md$/i.test(f));
          } catch {}
        }
        const mcpFile = join(dir, mcpRel);
        const hasMcp = isInsideDir(dir, mcpFile) && (existsSync(mcpFile) || existsSync(join(dir, 'mcp-server.mjs')));
        const promptsFile = join(dir, promptsRel);
        const hasPrompts = isInsideDir(dir, promptsFile) && existsSync(promptsFile);
        const enabled = state[rawId]?.enabled !== false;

        list.push({
          id: pluginId,
          rawId,
          name: String(manifest?.name || entry.name),
          source: 'triodock',
          version: manifest?.version ? String(manifest.version) : '',
          description: String(manifest?.description || '').slice(0, 180),
          author: manifest?.author ? String(manifest.author) : '',
          license: manifest?.license ? String(manifest.license) : '',
          path: dir,
          manifestExists: Boolean(manifest),
          valid: issues.length === 0,
          issues,
          enabled,
          skillCount,
          hasMcp,
          hasRules,
          hasPrompts,
          skillsDir: skillCount > 0 ? skillsDir : '',
          capabilities: Array.isArray(manifest?.capabilities) ? manifest.capabilities.filter(c => VALID_CAPABILITIES.has(c)) : [],
        });
      }
    }
    return list.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }

  function collectPlugins(vault) {
    const triodockPlugins = collectTrioDockPlugins();
    const externalPlugins = [];
    if (existsSync(paths.antigravityPlugins)) {
      let dirs = [];
      try { dirs = readdirSync(paths.antigravityPlugins, { withFileTypes: true }).filter(d => d.isDirectory()); } catch {}
      for (const entry of dirs) {
        const dir = join(paths.antigravityPlugins, entry.name);
        const manifest = readJsonSafe(join(dir, 'plugin.json'), null) || readJsonSafe(join(dir, 'package.json'), null) || {};
        const skillsDir = join(dir, 'skills');
        let skillCount = 0;
        if (existsSync(skillsDir)) {
          try {
            skillCount = readdirSync(skillsDir, { withFileTypes: true })
              .filter(d => d.isDirectory() && existsSync(join(skillsDir, d.name, 'SKILL.md'))).length;
          } catch {}
        }
        const hasMcp = existsSync(join(dir, 'mcp-server.mjs')) || existsSync(join(dir, 'mcp_config.json'));
        const hasRules = existsSync(join(dir, 'rules'));
        externalPlugins.push({
          id: `antigravity:${entry.name}`,
          rawId: entry.name,
          name: String(manifest.name || entry.name),
          source: 'antigravity',
          version: manifest.version ? String(manifest.version) : '',
          description: String(manifest.description || '').slice(0, 180),
          path: dir,
          enabled: true,
          valid: true,
          issues: [],
          skillCount,
          hasMcp,
          hasRules,
          hasPrompts: false,
        });
      }
    }

    if (vault.exists) {
      const community = readJsonSafe(join(vault.path, '.obsidian', 'community-plugins.json'), []);
      if (Array.isArray(community)) {
        for (const id of community) {
          const dir = join(vault.path, '.obsidian', 'plugins', String(id));
          const manifest = readJsonSafe(join(dir, 'manifest.json'), null) || {};
          externalPlugins.push({
            id: `obsidian:${id}`,
            rawId: String(id),
            name: String(manifest.name || id),
            source: 'obsidian',
            version: manifest.version ? String(manifest.version) : '',
            description: String(manifest.description || '').slice(0, 180),
            path: dir,
            enabled: true,
            valid: true,
            issues: [],
            skillCount: 0,
            hasMcp: String(id).includes('rest-api') || String(id).includes('mcp'),
            hasRules: false,
            hasPrompts: false,
          });
        }
      }
    }

    externalPlugins.sort((a, b) => a.source.localeCompare(b.source) || a.name.localeCompare(b.name));
    return { triodockPlugins, externalPlugins, all: [...triodockPlugins, ...externalPlugins] };
  }

  function scanSkillDir(baseDir, source, pluginName = '') {
    const found = [];
    if (!existsSync(baseDir)) return found;
    let entries = [];
    try { entries = readdirSync(baseDir, { withFileTypes: true }); } catch { return found; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const skillFile = join(baseDir, entry.name, 'SKILL.md');
      if (!existsSync(skillFile)) continue;
      let text = '';
      try { text = readFileSync(skillFile, 'utf8').slice(0, 4096); } catch {}
      const fm = parseFrontmatter(text);
      found.push({
        id: `${source}:${pluginName ? `${pluginName}/` : ''}${entry.name}`,
        name: fm.name || entry.name,
        description: fm.description || '',
        source,
        plugin: pluginName,
        path: skillFile,
      });
    }
    return found;
  }

  function collectSkills(triodockPlugins = []) {
    const skills = [];
    for (const p of triodockPlugins) {
      if (!p.enabled || !p.skillsDir) continue;
      skills.push(...scanSkillDir(p.skillsDir, 'triodock', p.rawId || p.name));
    }
    if (existsSync(paths.antigravityPlugins)) {
      let dirs = [];
      try { dirs = readdirSync(paths.antigravityPlugins, { withFileTypes: true }).filter(d => d.isDirectory()); } catch {}
      for (const d of dirs) {
        skills.push(...scanSkillDir(join(paths.antigravityPlugins, d.name, 'skills'), 'plugin', d.name));
      }
    }
    skills.push(...scanSkillDir(paths.antigravityBuiltinSkills, 'builtin'));
    skills.push(...scanSkillDir(paths.claudeSkills, 'claude'));
    skills.push(...scanSkillDir(paths.codexSkills, 'codex'));
    skills.push(...scanSkillDir(paths.agentsSkills, 'agents'));
    skills.push(...scanSkillDir(paths.codebuddySkills, 'codebuddy'));
    return skills.sort((a, b) => a.source.localeCompare(b.source) || a.name.localeCompare(b.name));
  }

  function allowedSkillRoots() {
    return [
      ...allTrioDockPluginRoots(),
      paths.antigravityPlugins,
      paths.antigravityBuiltinSkills,
      paths.claudeSkills,
      paths.codexSkills,
      paths.agentsSkills,
      paths.codebuddySkills,
    ];
  }

  function obsidianStatus(mcpList, vault) {
    let restPort = null;
    let hasApiKey = false;
    let restInstalled = false;
    if (vault.exists) {
      const restData = readJsonSafe(join(vault.path, '.obsidian', 'plugins', 'obsidian-local-rest-api', 'data.json'), null);
      if (restData) {
        restInstalled = true;
        restPort = Number(restData.port) || 27124;
        hasApiKey = Boolean(restData.apiKey);
      }
    }
    const obsMcp = mcpList.find(m => m.name === 'obsidian') || null;
    return {
      vaultName: vault.name,
      vaultPath: vault.path,
      vaultExists: vault.exists,
      restInstalled,
      restPort,
      hasApiKey,
      bridgeExists: existsSync(paths.obsidianBridge),
      clients: obsMcp ? obsMcp.clients : {
        antigravity: false,
        claude: false,
        codex: false,
        opencode: false,
        codebuddy: false,
      },
    };
  }

  function snapshot() {
    const vault = resolveVault();
    const mcp = collectMcpMatrix();
    const { triodockPlugins, externalPlugins, all } = collectPlugins(vault);
    const skills = collectSkills(triodockPlugins);
    return {
      mcp,
      plugins: all,
      triodockPlugins,
      externalPlugins,
      triodockPluginsDir: paths.triodockPlugins,
      skills,
      obsidian: obsidianStatus(mcp, vault),
      counts: {
        mcp: mcp.length,
        plugins: triodockPlugins.length,
        externalPlugins: externalPlugins.length,
        antigravityPlugins: externalPlugins.filter(p => p.source === 'antigravity').length,
        obsidianPlugins: externalPlugins.filter(p => p.source === 'obsidian').length,
        skills: skills.length,
      },
    };
  }

  function togglePlugin(pluginId, enabled) {
    const raw = String(pluginId || '').replace(/^triodock:/, '').trim();
    if (!PLUGIN_ID_RE.test(raw)) throw new Error('无效的 TrioDock 插件 ID');
    const state = readPluginState();
    state[raw] = { ...(state[raw] || {}), enabled: Boolean(enabled), updatedAt: new Date().toISOString() };
    writePluginState(state);
    return snapshot();
  }

  function ensurePluginsDir() {
    mkdirSync(paths.triodockPlugins, { recursive: true });
    return paths.triodockPlugins;
  }

  function createSamplePlugin() {
    const root = ensurePluginsDir();
    const sampleDir = join(root, 'hello-triodock');
    if (existsSync(sampleDir)) {
      throw new Error('示例插件 hello-triodock 已存在，可直接打开目录编辑');
    }
    const manifest = {
      schemaVersion: 1,
      id: 'hello-triodock',
      name: 'Hello TrioDock',
      version: '1.0.0',
      description: 'TrioDock 原生插件示例，包含一条 Skill 与规则文件，可按接入规范继续扩展。',
      author: 'TrioDock',
      license: 'MIT',
      minTrioDockVersion: '0.1.0',
      capabilities: ['skills', 'rules'],
      engines: ['claude', 'codex', 'antigravity', 'opencode', 'codebuddy', 'deepseek'],
      entry: {
        skillsDir: 'skills',
        rulesDir: 'rules',
      },
      permissions: {
        network: false,
        fsWrite: false,
        env: [],
      },
    };
    mkdirSync(join(sampleDir, 'skills', 'hello'), { recursive: true });
    mkdirSync(join(sampleDir, 'rules'), { recursive: true });
    writeJsonAtomic(join(sampleDir, 'plugin.json'), manifest);
    writeFileSync(
      join(sampleDir, 'skills', 'hello', 'SKILL.md'),
      '---\nname: hello-triodock\ndescription: TrioDock 插件示例技能，演示如何编写自定义工作流指令。\n---\n\n# Hello TrioDock\n\n当用户触发此技能时，用简明中文总结当前任务目标并给出 3 条可执行步骤。\n',
      'utf8',
    );
    writeFileSync(
      join(sampleDir, 'rules', 'default.md'),
      '# Hello TrioDock 规则示例\n\n- 保持输出精炼，避免泄露任何本地密钥。\n',
      'utf8',
    );
    writeFileSync(
      join(sampleDir, 'README.md'),
      '# Hello TrioDock\n\n这是一个符合 TrioDock 插件接入规范 v1 的示例插件。\n修改 `plugin.json`、`skills/hello/SKILL.md` 或 `rules/default.md` 后，在「扩展与知识库 → 插件」点击刷新即可生效。\n',
      'utf8',
    );
    return { path: sampleDir, snapshot: snapshot() };
  }

  function readPluginSpec() {
    const candidates = [
      join(MODULE_DIR, '..', 'docs', 'plugin-spec.md'),
      join(process.cwd(), 'docs', 'plugin-spec.md'),
    ];
    for (const p of candidates) {
      try {
        if (existsSync(p)) {
          return { path: p, content: readFileSync(p, 'utf8') };
        }
      } catch {}
    }
    return { path: '', content: FALLBACK_PLUGIN_SPEC };
  }

  function readSkill(filePath) {
    const target = resolve(String(filePath || ''));
    if (basename(target) !== 'SKILL.md') throw new Error('仅允许预览 SKILL.md 文件');
    if (!allowedSkillRoots().some(root => isInsideDir(root, target))) {
      throw new Error('无权访问该路径');
    }
    if (!existsSync(target)) throw new Error('文件不存在');
    const content = readFileSync(target, 'utf8').slice(0, MAX_NOTE_BYTES);
    return { path: target, content };
  }

  function syncMcp({ name, clients } = {}) {
    const serverName = String(name || '').trim();
    if (!serverName) throw new Error('缺少 MCP 服务名称');
    const targetClients = Array.isArray(clients)
      ? clients.filter(c => ['antigravity', 'claude', 'codex', 'opencode', 'codebuddy'].includes(c))
      : [];
    if (targetClients.length === 0) throw new Error('请选择要同步的目标客户端');

    const raw = readAllMcpRaw();
    const def = raw.antigravity[serverName] || raw.opencode[serverName] || raw.codex[serverName] || raw.claude[serverName] || raw.codebuddy[serverName];
    if (!def || (!def.command && !def.url)) {
      throw new Error(`未找到可同步的 MCP 配置: ${serverName}`);
    }

    const updated = [];
    for (const client of targetClients) {
      if (client === 'antigravity') {
        const doc = readJsonSafe(paths.antigravityMcp, {}) || {};
        doc.mcpServers = doc.mcpServers && typeof doc.mcpServers === 'object' ? doc.mcpServers : {};
        doc.mcpServers[serverName] = def.url
          ? { serverUrl: def.url, ...(Object.keys(def.env || {}).length ? { env: def.env } : {}) }
          : { command: def.command, args: def.args || [], ...(Object.keys(def.env || {}).length ? { env: def.env } : {}) };
        writeJsonAtomic(paths.antigravityMcp, doc);
        updated.push('antigravity');
      } else if (client === 'claude') {
        const doc = readJsonSafe(paths.claude, {}) || {};
        doc.mcpServers = doc.mcpServers && typeof doc.mcpServers === 'object' ? doc.mcpServers : {};
        doc.mcpServers[serverName] = def.url
          ? { url: def.url, ...(Object.keys(def.env || {}).length ? { env: def.env } : {}) }
          : { command: def.command, args: def.args || [], ...(Object.keys(def.env || {}).length ? { env: def.env } : {}) };
        writeJsonAtomic(paths.claude, doc);
        updated.push('claude');
      } else if (client === 'codebuddy') {
        const doc = readJsonSafe(paths.codebuddy, {}) || {};
        doc.mcpServers = doc.mcpServers && typeof doc.mcpServers === 'object' ? doc.mcpServers : {};
        doc.mcpServers[serverName] = def.url
          ? { url: def.url, ...(Object.keys(def.env || {}).length ? { env: def.env } : {}) }
          : { command: def.command, args: def.args || [], ...(Object.keys(def.env || {}).length ? { env: def.env } : {}) };
        writeJsonAtomic(paths.codebuddy, doc);
        updated.push('codebuddy');
      } else if (client === 'opencode') {
        const doc = readJsonSafe(paths.opencode, {}) || {};
        doc.mcp = doc.mcp && typeof doc.mcp === 'object' ? doc.mcp : {};
        doc.mcp.servers = doc.mcp.servers && typeof doc.mcp.servers === 'object' ? doc.mcp.servers : {};
        doc.mcp.servers[serverName] = def.url
          ? { type: 'remote', url: def.url, ...(Object.keys(def.env || {}).length ? { env: def.env } : {}) }
          : { type: 'local', command: [def.command, ...(def.args || [])], ...(Object.keys(def.env || {}).length ? { env: def.env } : {}) };
        writeJsonAtomic(paths.opencode, doc);
        updated.push('opencode');
      } else if (client === 'codex') {
        const existing = existsSync(paths.codex) ? readFileSync(paths.codex, 'utf8') : '';
        const nextToml = upsertTomlMcpServer(existing, serverName, def);
        mkdirSync(dirname(paths.codex), { recursive: true });
        const tmp = `${paths.codex}.${process.pid}.${Date.now()}.tmp`;
        writeFileSync(tmp, nextToml, 'utf8');
        renameSync(tmp, paths.codex);
        updated.push('codex');
      }
    }
    return { ok: true, name: serverName, updated, snapshot: snapshot() };
  }

  function resolveVaultFile(relPath = '') {
    const vault = resolveVault();
    if (!vault.exists) throw new Error('未找到本地 Obsidian 仓库');
    const clean = String(relPath || '').replace(/^[/\\]+/, '');
    const target = resolve(vault.path, clean);
    if (!isInsideDir(vault.path, target)) {
      throw new Error('路径超出 Obsidian 仓库范围');
    }
    return { vault, target, rel: relative(vault.path, target).replace(/\\/g, '/') };
  }

  function obsidianList(relPath = '') {
    const { vault, target, rel } = resolveVaultFile(relPath);
    if (!existsSync(target)) throw new Error('目录不存在');
    const entries = readdirSync(target, { withFileTypes: true })
      .filter(d => !SKIP_DIRS.has(d.name) && !d.name.startsWith('.'))
      .map(d => {
        const full = join(target, d.name);
        let size = 0;
        let mtime = null;
        try {
          const st = statSync(full);
          size = st.size;
          mtime = st.mtime.toISOString();
        } catch {}
        return {
          name: d.name,
          path: relative(vault.path, full).replace(/\\/g, '/'),
          isDir: d.isDirectory(),
          ext: d.isDirectory() ? '' : extname(d.name).toLowerCase(),
          size,
          mtime,
        };
      })
      .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name, 'zh-CN') : a.isDir ? -1 : 1));
    return { vaultName: vault.name, vaultPath: vault.path, cwd: rel, entries };
  }

  function obsidianSearch(query) {
    const q = String(query || '').trim().toLocaleLowerCase();
    const vault = resolveVault();
    if (!vault.exists || !q) return { vaultName: vault.name, results: [] };
    const results = [];
    const walk = dir => {
      if (results.length >= MAX_SEARCH_RESULTS) return;
      let entries = [];
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (results.length >= MAX_SEARCH_RESULTS) return;
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (/\.(md|markdown|txt)$/i.test(entry.name)) {
          const rel = relative(vault.path, full).replace(/\\/g, '/');
          const nameHit = rel.toLocaleLowerCase().includes(q);
          let snippet = '';
          let contentHit = false;
          try {
            const st = statSync(full);
            if (st.size <= 512 * 1024) {
              const body = readFileSync(full, 'utf8');
              const idx = body.toLocaleLowerCase().indexOf(q);
              if (idx >= 0) {
                contentHit = true;
                const start = Math.max(0, idx - 32);
                const end = Math.min(body.length, idx + q.length + 68);
                snippet = body.slice(start, end).replace(/\s+/g, ' ').trim();
              }
            }
          } catch {}
          if (nameHit || contentHit) {
            results.push({ name: entry.name, path: rel, snippet });
          }
        }
      }
    };
    walk(vault.path);
    return { vaultName: vault.name, results };
  }

  function obsidianRead(relPath) {
    const { vault, target, rel } = resolveVaultFile(relPath);
    if (!existsSync(target) || statSync(target).isDirectory()) throw new Error('笔记文件不存在');
    const st = statSync(target);
    if (st.size > MAX_NOTE_BYTES) throw new Error('笔记超过 200KB，请在 Obsidian 中打开查看');
    return {
      vaultName: vault.name,
      path: rel,
      name: basename(target),
      content: readFileSync(target, 'utf8'),
      mtime: st.mtime.toISOString(),
    };
  }

  function obsidianWrite(relPath, content) {
    const raw = String(relPath || '').trim();
    if (!raw) throw new Error('请输入笔记路径');
    const normalized = raw.endsWith('.md') ? raw : `${raw}.md`;
    const { vault, target, rel } = resolveVaultFile(normalized);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, String(content ?? ''), 'utf8');
    return { ok: true, vaultName: vault.name, path: rel, name: basename(target) };
  }

  function obsidianOpenUrl(relPath = '') {
    const vault = resolveVault();
    if (!vault.exists) throw new Error('未找到本地 Obsidian 仓库');
    const params = new URLSearchParams({ vault: vault.name });
    if (relPath) params.set('file', String(relPath).replace(/\.md$/i, ''));
    return `obsidian://open?${params.toString()}`;
  }

  return {
    snapshot,
    togglePlugin,
    ensurePluginsDir,
    createSamplePlugin,
    readPluginSpec,
    readSkill,
    syncMcp,
    obsidianList,
    obsidianSearch,
    obsidianRead,
    obsidianWrite,
    obsidianOpenUrl,
  };
}

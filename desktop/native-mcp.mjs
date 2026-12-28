import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'smol-toml';

export function codexMcpSnippet(config) {
  const environment = Object.entries(config.env).map(([key, value]) => `${key} = ${JSON.stringify(value)}`);
  return [
    '[mcp_servers.triodock]', `command = ${JSON.stringify(config.command)}`, `args = ${JSON.stringify(config.args)}`,
    '', '[mcp_servers.triodock.env]', ...environment,
  ].join('\n');
}

async function readConfig(file) {
  try { return await readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function directoryExists(path) {
  if (!path) return false;
  try { return (await stat(path)).isDirectory(); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function claudeConfigPath(appData, localAppData, appId) {
  const family = /^([\w.-]+)!/.exec(appId || '')?.[1];
  const supportedFolders = [
    family && localAppData && join(localAppData, 'Claude-Data', family.toLowerCase()),
    family && localAppData && join(localAppData, 'Packages', family, 'LocalCache', 'Roaming', 'Claude'),
  ];
  for (const folder of supportedFolders) {
    if (await directoryExists(folder)) return join(folder, 'claude_desktop_config.json');
  }
  return appData && join(appData, 'Claude', 'claude_desktop_config.json');
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function isOwnedByTrioDock(existing, format = 'standard') {
  if (!object(existing)) return false;
  if (format === 'opencode') {
    const command = Array.isArray(existing.command) ? existing.command : [];
    const pointsToMcpScript = command.some(arg => typeof arg === 'string' && /[\\/]desktop[\\/]mcp\.mjs$/i.test(arg));
    const hasTrioEnv = object(existing.environment)
      && typeof existing.environment.TRIODOCK_PIPE === 'string'
      && (typeof existing.environment.TRIODOCK_MCP_TOKEN === 'string' || /triodock/i.test(existing.environment.TRIODOCK_PIPE));
    return pointsToMcpScript && hasTrioEnv;
  }
  const args = Array.isArray(existing.args) ? existing.args : [];
  const pointsToMcpScript = args.some(arg => typeof arg === 'string' && /[\\/]desktop[\\/]mcp\.mjs$/i.test(arg));
  const hasTrioEnv = object(existing.env)
    && typeof existing.env.TRIODOCK_PIPE === 'string'
    && (typeof existing.env.TRIODOCK_MCP_TOKEN === 'string' || /triodock/i.test(existing.env.TRIODOCK_PIPE));
  return pointsToMcpScript && hasTrioEnv;
}

function replaceTomlTriodockSections(text, snippet) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const kept = [];
  let skipping = false;
  let sawTriodock = false;
  const isTriodockHeader = line => /^\s*\[\s*(?:["']?mcp_servers["']?)\s*\.\s*(?:["']?triodock["']?)(?:\s*\.\s*(?:["']?env["']?))?\s*\]\s*$/.test(line);
  const isAnyHeader = line => /^\s*\[/.test(line);
  for (const line of lines) {
    if (isAnyHeader(line)) {
      if (isTriodockHeader(line)) {
        skipping = true;
        sawTriodock = true;
        continue;
      }
      skipping = false;
    }
    if (!skipping) kept.push(line);
  }
  if (!sawTriodock) return null;
  const base = kept.join(eol).trimEnd();
  return [base, snippet.replaceAll('\n', eol)].filter(Boolean).join(eol + eol) + eol;
}

async function writeAtomic(file, original, next, status) {
  await mkdir(dirname(file), { recursive: true });
  if (original === null) {
    await writeFile(file, next, { flag: 'wx', mode: 0o600 });
    return status;
  }
  await writeFile(file + '.triodock.bak', original, { flag: 'wx', mode: 0o600 }).catch(error => {
    if (error.code !== 'EEXIST') throw error;
  });
  const temporary = `${file}.triodock-${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, (original.startsWith('\uFEFF') ? '\uFEFF' : '') + next, { flag: 'wx', mode: 0o600 });
    if (await readConfig(file) !== original) return 'changed';
    await rename(temporary, file);
    return status;
  } finally {
    await rm(temporary, { force: true });
  }
}

export function opencodeMcpConfig(config) {
  return {
    type: 'local',
    command: [config.command, ...config.args],
    environment: config.env,
  };
}

async function register(file, config, format = 'standard') {
  const toml = format === 'toml';
  const isOpenCode = format === 'opencode';
  const original = await readConfig(file);
  const text = (original || '').replace(/^\uFEFF/, '');
  const document = text.trim() ? (toml ? parse(text) : JSON.parse(text)) : {};
  if (!object(document)) throw new Error('无效的 MCP 配置');

  const entry = isOpenCode ? opencodeMcpConfig(config) : config;
  let servers;
  let writeServers;
  if (isOpenCode) {
    const mcpBlock = document.mcp ?? {};
    if (!object(mcpBlock)) throw new Error('无效的 OpenCode MCP 配置');
    servers = mcpBlock.servers ?? {};
    if (!object(servers)) throw new Error('无效的 OpenCode MCP 服务列表');
    writeServers = nextServers => ({ ...document, mcp: { ...mcpBlock, servers: nextServers } });
  } else {
    const serversKey = toml ? 'mcp_servers' : 'mcpServers';
    servers = document[serversKey] ?? {};
    if (!object(servers)) throw new Error('无效的 MCP 服务列表');
    writeServers = nextServers => ({ ...document, [serversKey]: nextServers });
  }

  let updatingExisting = false;
  if (Object.hasOwn(servers, 'triodock')) {
    const existing = servers.triodock;
    const sameConnection = isOpenCode
      ? (existing?.type === 'local'
        && isDeepStrictEqual(existing?.command, entry.command)
        && ['TRIODOCK_PIPE', 'TRIODOCK_MCP_TOKEN'].every(key => existing.environment?.[key] === entry.environment[key]))
      : (isDeepStrictEqual(existing?.command, config.command)
        && isDeepStrictEqual(existing?.args, config.args)
        && ['TRIODOCK_PIPE', 'TRIODOCK_MCP_TOKEN'].every(key => existing.env?.[key] === config.env[key]));
    if (sameConnection) return 'registered';
    if (!isOwnedByTrioDock(existing, format)) return 'conflict';
    updatingExisting = true;
  }

  let next;
  if (toml) {
    const snippet = codexMcpSnippet(config);
    if (updatingExisting) {
      next = replaceTomlTriodockSections(text, snippet);
      if (!next) return 'conflict';
    } else {
      next = [text.trimEnd(), snippet].filter(Boolean).join('\n\n') + '\n';
    }
    parse(next);
  } else {
    next = JSON.stringify(writeServers({ ...servers, triodock: entry }), null, 2) + '\n';
  }

  return writeAtomic(file, original, next, updatingExisting ? 'updated' : 'added');
}

export async function registerNativeMcp({ home, appData, localAppData, codexHome, geminiHome, xdgConfigHome, installed, appId, config }) {
  const opencodeConfigDir = isAbsolute(xdgConfigHome || '') ? xdgConfigHome : join(home, '.config');
  const targetPaths = {
    claude: () => claudeConfigPath(appData, localAppData, appId),
    ...(Object.hasOwn(installed, 'claudeCode') ? { claudeCode: () => join(home, '.claude.json') } : {}),
    codex: () => join(isAbsolute(codexHome || '') ? codexHome : join(home, '.codex'), 'config.toml'),
    antigravity: () => join(isAbsolute(geminiHome || '') ? geminiHome : join(home, '.gemini'), 'config', 'mcp_config.json'),
    ...(Object.hasOwn(installed, 'opencode') ? { opencode: () => join(opencodeConfigDir, 'opencode', 'opencode.json') } : {}),
    ...(Object.hasOwn(installed, 'codebuddy') ? { codebuddy: () => join(home, '.codebuddy', 'mcp.json') } : {}),
  };
  return Object.fromEntries(await Promise.all(Object.entries(targetPaths).map(async ([agent, target]) => {
    if (!installed[agent]) return [agent, 'unavailable'];
    const tokenAgent = agent === 'claudeCode' ? 'claude' : agent;
    const format = agent === 'codex' ? 'toml' : agent === 'opencode' ? 'opencode' : 'standard';
    try {
      const file = await target();
      return [agent, file ? await register(file, config(tokenAgent), format) : 'unavailable'];
    } catch {
      return [agent, 'error'];
    }
  })));
}

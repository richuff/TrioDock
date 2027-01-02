import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolveDshHome } from './deepseek-providers.mjs';

const DEFAULT_DESKTOP_DIR = process.env.RELAY_SSH_DESKTOP_DIR || process.env.AGY_SSH_DESKTOP_DIR || 'D:\\Mygit\\relay-ssh';
const DEFAULT_DATA_DIR = process.env.AGY_SSH_DATA_DIR || join(homedir(), '.agy-ssh');
const REQUEST_TIMEOUT_MS = 15_000;

function safeReadJson(filePath, fallback) {
  try {
    if (!existsSync(filePath)) return fallback;
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function sanitizeServer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name || '').trim();
  if (!name) return null;
  return {
    name,
    host: String(raw.hostname || raw.host || '').trim(),
    port: Number(raw.port) > 0 ? Number(raw.port) : 22,
    user: String(raw.user || raw.username || '').trim(),
    group: String(raw.group || '').trim(),
    tags: Array.isArray(raw.tags) ? raw.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 6) : [],
    note: String(raw.note || raw.description || '').trim(),
    authType: String(raw.authType || (raw.credentialId ? 'credential' : raw.identityFile ? 'key' : '')).trim(),
    hasJump: Boolean(raw.proxyJump),
  };
}

function sanitizeSession(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    id: String(raw.id || ''),
    alias: String(raw.alias || ''),
    name: String(raw.name || ''),
    server: String(raw.server || ''),
    cwd: String(raw.cwd || ''),
    state: String(raw.state || ''),
    commandCount: Number(raw.commandCount) || 0,
    idleMs: Number(raw.idleMs) || 0,
    createdAt: raw.createdAt || null,
  };
}

function inspectMcpConfigs() {
  const home = homedir();
  const checkJson = (filePath, matcher) => {
    const data = safeReadJson(filePath, null);
    if (!data) return false;
    return matcher(data);
  };
  let codex = false;
  try {
    const tomlPath = join(home, '.codex', 'config.toml');
    if (existsSync(tomlPath)) {
      const text = readFileSync(tomlPath, 'utf8');
      codex = /\[mcp_servers\.(?:relay-ssh|agy-ssh)\]/i.test(text);
    }
  } catch {}
  let deepseek = false;
  try {
    const dshHome = resolveDshHome({ home });
    if (dshHome) {
      const acpPatch = join(dshHome, 'profiles', 'acp', 'cordis.patch.yml');
      if (existsSync(acpPatch)) {
        deepseek = /relay-ssh|agy-ssh/i.test(readFileSync(acpPatch, 'utf8'));
      }
    }
  } catch {}
  return {
    claude: checkJson(join(home, '.claude.json'), d => Boolean(d?.mcpServers?.['relay-ssh'] || d?.mcpServers?.['agy-ssh'])),
    codex,
    opencode: checkJson(join(home, '.config', 'opencode', 'opencode.json'), d => Boolean(d?.mcp?.['relay-ssh'] || d?.mcp?.servers?.['relay-ssh'] || d?.mcpServers?.['relay-ssh'] || d?.mcp?.['agy-ssh'] || d?.mcp?.servers?.['agy-ssh'] || d?.mcpServers?.['agy-ssh'])),
    codebuddy: checkJson(join(home, '.codebuddy', 'mcp.json'), d => Boolean(d?.mcpServers?.['relay-ssh'] || d?.mcpServers?.['agy-ssh'])),
    deepseek,
  };
}

async function fetchJson(url, { method = 'GET', token = '', body = null, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = {};
    if (token) headers['X-Agy-Ssh-Token'] = token;
    if (body !== null) headers['Content-Type'] = 'application/json';
    const res = await fetch(url, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    return { status: res.status, ok: res.ok && data?.ok !== false, data };
  } finally {
    clearTimeout(timer);
  }
}

export function createSshBridge({ desktopDir = DEFAULT_DESKTOP_DIR, dataDir = DEFAULT_DATA_DIR } = {}) {
  const resolvedDir = resolve(desktopDir);
  const backendEntry = join(resolvedDir, 'backend', 'server.mjs');
  const portFile = join(dataDir, 'desktop-port.json');
  const serversFile = join(dataDir, 'servers.json');
  const historyFile = join(dataDir, 'history.json');

  let managedChild = null;
  let startingPromise = null;

  function readPortInfo() {
    const info = safeReadJson(portFile, null);
    if (!info || !Number(info.port) || !info.token) return null;
    return {
      port: Number(info.port),
      pid: Number(info.pid) || null,
      token: String(info.token),
      startedAt: info.startedAt || null,
    };
  }

  function readOfflineServers() {
    const raw = safeReadJson(serversFile, []);
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.servers) ? raw.servers : [];
    return list.map(sanitizeServer).filter(Boolean);
  }

  function readOfflineHistory(serverFilter = '', limit = 12) {
    const raw = safeReadJson(historyFile, []);
    const list = Array.isArray(raw) ? raw : [];
    const filtered = serverFilter
      ? list.filter(item => String(item?.server || '') === serverFilter)
      : list;
    return filtered.slice(-limit).reverse().map(item => ({
      server: String(item?.server || ''),
      command: String(item?.command || ''),
      ok: Boolean(item?.ok),
      ms: Number(item?.ms) || 0,
      time: item?.time || item?.ts || null,
    }));
  }

  async function probeLive() {
    const info = readPortInfo();
    if (!info) return null;
    try {
      const res = await fetchJson(`http://127.0.0.1:${info.port}/api/status`, { timeoutMs: 2000 });
      if (res.ok && (res.data?.app === 'relay-ssh' || res.data?.app === 'agy-ssh-desktop')) {
        return { ...info, status: res.data };
      }
    } catch {}
    return null;
  }

  async function requestLive(pathname, { method = 'GET', body = null, timeoutMs = REQUEST_TIMEOUT_MS, autoStart = false } = {}) {
    let live = await probeLive();
    if (!live && autoStart) {
      await startBackend();
      live = await probeLive();
    }
    if (!live) {
      throw new Error('RelaySSH 后端未运行，请先点击「启动连接」。');
    }
    const res = await fetchJson(`http://127.0.0.1:${live.port}${pathname}`, {
      method,
      token: live.token,
      body,
      timeoutMs,
    });
    if (!res.ok) {
      const msg = res.data?.error || `请求失败 (${res.status})`;
      throw new Error(String(msg));
    }
    return res.data;
  }

  async function startBackend() {
    const existing = await probeLive();
    if (existing) {
      return { started: false, alreadyRunning: true, port: existing.port };
    }
    if (!existsSync(backendEntry)) {
      throw new Error(`未找到 RelaySSH 后端：${backendEntry}`);
    }
    if (startingPromise) return startingPromise;
    startingPromise = (async () => {
      try {
        const child = spawn(process.execPath, [backendEntry], {
          cwd: resolvedDir,
          stdio: 'ignore',
          windowsHide: true,
          env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: '1',
            AGY_SSH_DATA_DIR: dataDir,
          },
        });
        managedChild = child;
        child.once('exit', () => {
          if (managedChild === child) managedChild = null;
        });
        for (let i = 0; i < 30; i += 1) {
          await new Promise(r => setTimeout(r, 200));
          const live = await probeLive();
          if (live) {
            return { started: true, managed: true, port: live.port };
          }
          if (child.exitCode !== null) {
            throw new Error(`RelaySSH 后端退出 (code ${child.exitCode})`);
          }
        }
        throw new Error('启动 RelaySSH 后端超时');
      } finally {
        startingPromise = null;
      }
    })();
    return startingPromise;
  }

  async function status() {
    const installed = existsSync(backendEntry);
    const live = await probeLive();
    const mcp = inspectMcpConfigs();
    if (!live) {
      return {
        installed,
        desktopDir: resolvedDir,
        dataDir,
        running: false,
        managed: Boolean(managedChild && managedChild.exitCode === null),
        port: null,
        uptime: 0,
        version: '',
        servers: readOfflineServers(),
        sessions: [],
        mcp,
      };
    }
    let servers = [];
    let sessions = [];
    try {
      const srvRes = await fetchJson(`http://127.0.0.1:${live.port}/api/servers`, { token: live.token, timeoutMs: 4000 });
      if (srvRes.ok && Array.isArray(srvRes.data?.servers)) {
        servers = srvRes.data.servers.map(sanitizeServer).filter(Boolean);
      } else {
        servers = readOfflineServers();
      }
    } catch {
      servers = readOfflineServers();
    }
    try {
      const sesRes = await fetchJson(`http://127.0.0.1:${live.port}/api/sessions/list`, { token: live.token, timeoutMs: 4000 });
      if (sesRes.ok && Array.isArray(sesRes.data?.sessions)) {
        sessions = sesRes.data.sessions.map(sanitizeSession).filter(Boolean);
      }
    } catch {}
    return {
      installed,
      desktopDir: resolvedDir,
      dataDir,
      running: true,
      managed: Boolean(managedChild && managedChild.exitCode === null),
      port: live.port,
      uptime: Number(live.status?.uptime) || 0,
      version: String(live.status?.version || ''),
      servers,
      sessions,
      mcp,
    };
  }

  async function test(server) {
    const name = String(server || '').trim();
    if (!name) throw new Error('请选择服务器');
    const data = await requestLive('/api/test', {
      method: 'POST',
      body: { server: name },
      timeoutMs: 15_000,
      autoStart: true,
    });
    return {
      ok: Boolean(data.ok),
      server: name,
      out: String(data.out || '').trim().slice(0, 500),
      err: String(data.err || '').trim().slice(0, 500),
    };
  }

  async function healthCheck(server, detailed = false) {
    const name = String(server || '').trim();
    if (!name) throw new Error('请选择服务器');
    const data = await requestLive('/api/health-check', {
      method: 'POST',
      body: { server: name, detailed: Boolean(detailed) },
      timeoutMs: 25_000,
      autoStart: true,
    });
    return {
      ok: Boolean(data.ok),
      server: name,
      uptime: String(data.uptime || ''),
      memory: String(data.memory || ''),
      disk: String(data.disk || ''),
      cwd: String(data.cwd || ''),
      topProcesses: data.topProcesses ? String(data.topProcesses) : '',
      checkedAt: data.checkedAt || new Date().toISOString(),
    };
  }

  async function sessionStart(server, name = '') {
    const serverName = String(server || '').trim();
    if (!serverName) throw new Error('请选择服务器');
    const body = { server: serverName };
    if (name && String(name).trim()) body.name = String(name).trim();
    const data = await requestLive('/api/sessions/start', {
      method: 'POST',
      body,
      timeoutMs: 25_000,
      autoStart: true,
    });
    return sanitizeSession(data.session);
  }

  async function sessionClose(session) {
    const sid = String(session || '').trim();
    if (!sid) throw new Error('缺少 session ID');
    const data = await requestLive('/api/sessions/close', {
      method: 'POST',
      body: { session: sid },
      timeoutMs: 10_000,
      autoStart: false,
    });
    return { ok: true, closed: data.closed };
  }

  async function exec({ server, session, command, timeout = 30_000 } = {}) {
    const cmd = String(command || '').trim();
    if (!cmd) throw new Error('请输入要执行的命令');
    const ms = Math.min(120_000, Math.max(1000, Number(timeout) || 30_000));
    if (session) {
      const data = await requestLive('/api/sessions/send', {
        method: 'POST',
        body: { session: String(session), command: cmd, timeout: ms, source: 'triodock' },
        timeoutMs: ms + 5000,
        autoStart: false,
      });
      return {
        ok: Boolean(data.ok),
        code: Number(data.code ?? (data.ok ? 0 : 1)),
        stdout: String(data.stdout || ''),
        stderr: String(data.stderr || ''),
        cwd: String(data.cwd || ''),
        ms: Number(data.ms) || 0,
      };
    }
    const serverName = String(server || '').trim();
    if (!serverName) throw new Error('请选择服务器或会话');
    const data = await requestLive('/api/exec', {
      method: 'POST',
      body: { server: serverName, command: cmd, timeout: ms, source: 'triodock' },
      timeoutMs: ms + 5000,
      autoStart: true,
    });
    return {
      ok: Boolean(data.ok),
      code: Number(data.code ?? (data.ok ? 0 : 1)),
      stdout: String(data.stdout || data.out || ''),
      stderr: String(data.stderr || data.err || ''),
      cwd: String(data.cwd || ''),
      ms: Number(data.ms) || 0,
    };
  }

  async function history(server = '', limit = 12) {
    const srv = String(server || '').trim();
    const max = Math.min(50, Math.max(1, Number(limit) || 12));
    const live = await probeLive();
    if (!live) return readOfflineHistory(srv, max);
    try {
      const q = new URLSearchParams();
      if (srv) q.set('server', srv);
      const data = await fetchJson(`http://127.0.0.1:${live.port}/api/history${q.toString() ? `?${q}` : ''}`, {
        token: live.token,
        timeoutMs: 4000,
      });
      const list = Array.isArray(data.data?.history) ? data.data.history : Array.isArray(data.data) ? data.data : null;
      if (data.ok && list) {
        return list.slice(-max).reverse().map(item => ({
          server: String(item?.server || ''),
          command: String(item?.command || ''),
          ok: Boolean(item?.ok),
          ms: Number(item?.ms) || 0,
          time: item?.time || item?.ts || null,
        }));
      }
    } catch {}
    return readOfflineHistory(srv, max);
  }

  function stop() {
    if (managedChild && managedChild.exitCode === null) {
      try { managedChild.kill(); } catch {}
    }
    managedChild = null;
  }

  return {
    desktopDir: resolvedDir,
    dataDir,
    status,
    startBackend,
    test,
    healthCheck,
    sessionStart,
    sessionClose,
    exec,
    history,
    stop,
  };
}

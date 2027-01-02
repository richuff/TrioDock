import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const DEFAULT_AGY_BROWSER_STATE_DIR = path.join(os.homedir(), '.gemini', 'agy-browser');

export const AGY_BROWSER_ACTIONS = [
  'status',
  'list_tabs',
  'new_tab',
  'navigate',
  'switch_tab',
  'close_tab',
  'snapshot',
  'get_text',
  'click',
  'type',
  'press_key',
  'scroll',
  'eval',
  'screenshot',
  'detach',
];

function candidateBrowserPaths(kind, env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const progFiles = env.ProgramFiles || 'C:\\Program Files';
    const progFiles86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    if (kind === 'edge') {
      return [
        path.join(progFiles86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(progFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ];
    }
    return [
      path.join(progFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(progFiles86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ];
  }
  if (platform === 'darwin') {
    if (kind === 'edge') {
      return ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'];
    }
    return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  }
  if (kind === 'edge') {
    return ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'];
  }
  return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
}

export function findExternalBrowsers({ env = process.env, platform = process.platform, exists = existsSync } = {}) {
  const findFirst = kind => candidateBrowserPaths(kind, env, platform).find(p => exists(p)) || '';
  return {
    chrome: findFirst('chrome'),
    edge: findFirst('edge'),
  };
}

export function normalizeBrowserName(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'edge' || raw === 'msedge' || raw === 'microsoft edge') return 'edge';
  if (raw === 'chrome' || raw === 'google chrome') return 'chrome';
  return '';
}

export function resolveBrowserChoice(requested, preferred = 'chrome', installed = {}) {
  const explicit = normalizeBrowserName(requested);
  const pref = normalizeBrowserName(preferred) || 'chrome';
  const target = explicit || pref;
  if (installed?.[target]) return { browser: target, path: installed[target], fallback: false };
  const alt = target === 'chrome' ? 'edge' : 'chrome';
  if (installed?.[alt]) return { browser: alt, path: installed[alt], fallback: true };
  return { browser: target, path: '', fallback: true };
}

export async function launchExternalBrowser(rawUrl, options = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    throw new Error('请输入有效的 http:// 或 https:// 网址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持打开 http:// 或 https:// 网页');
  }

  const installed = options.installed || findExternalBrowsers({ env: options.env, platform: options.platform });
  const chosen = resolveBrowserChoice(options.browser, options.preferred || 'chrome', installed);
  const spawnImpl = options.spawnImpl || spawn;

  if (chosen.path) {
    const child = spawnImpl(chosen.path, [parsed.href], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child?.unref?.();
    return {
      opened: true,
      browser: chosen.browser,
      path: chosen.path,
      fallback: chosen.fallback,
      url: parsed.href,
    };
  }

  if (typeof options.fallbackOpen === 'function') {
    await options.fallbackOpen(parsed.href);
    return {
      opened: true,
      browser: 'system',
      path: '',
      fallback: true,
      url: parsed.href,
    };
  }

  throw new Error('未找到可用的 Chrome 或 Edge 浏览器可执行文件');
}

function normalizeBridgeBrowser(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'chrome' || s === 'google-chrome' || s === 'googlechrome') return 'chrome';
  if (s === 'edge' || s === 'msedge' || s === 'microsoft-edge') return 'edge';
  return '';
}

function isPidAlive(pid) {
  if (typeof pid !== 'number' || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function getAgyBrowserBridgeFile(stateDir, browser = '') {
  const dir = stateDir || process.env.AGY_BROWSER_STATE_DIR || DEFAULT_AGY_BROWSER_STATE_DIR;
  const norm = normalizeBridgeBrowser(browser);
  return path.join(dir, norm ? `bridge-${norm}.json` : 'bridge.json');
}

function readBridgeFile(file) {
  if (!existsSync(file)) return null;
  try {
    const info = JSON.parse(readFileSync(file, 'utf8'));
    if (!Number.isInteger(info?.port) || info.port < 1 || info.port > 65535 || typeof info?.token !== 'string' || !info.token) {
      return null;
    }
    if (info.pid && !isPidAlive(info.pid)) return null;
    return { ...info, file, browser: normalizeBridgeBrowser(info.browser) || '' };
  } catch {
    return null;
  }
}

function listConnectedBridges(stateDir) {
  const found = [];
  const seenPorts = new Set();
  for (const name of ['chrome', 'edge']) {
    const info = readBridgeFile(getAgyBrowserBridgeFile(stateDir, name));
    if (info && !seenPorts.has(info.port)) {
      seenPorts.add(info.port);
      found.push({ ...info, browser: name });
    }
  }
  const legacy = readBridgeFile(getAgyBrowserBridgeFile(stateDir, ''));
  if (legacy && !seenPorts.has(legacy.port)) {
    seenPorts.add(legacy.port);
    found.push(legacy);
  }
  return found;
}

function readBridgeInfo(stateDir, browser = '') {
  const norm = normalizeBridgeBrowser(browser);
  if (norm) {
    const typed = readBridgeFile(getAgyBrowserBridgeFile(stateDir, norm));
    if (typed) return { ...typed, browser: norm };
    const legacy = readBridgeFile(getAgyBrowserBridgeFile(stateDir, ''));
    if (legacy && legacy.browser === norm) return { ...legacy, browser: norm };
    throw new Error(
      `未检测到 ${norm === 'edge' ? 'Microsoft Edge' : 'Google Chrome'} 的 Agy Browser Bridge 连接。请确保该浏览器已打开并启用了 Agy Browser Bridge 扩展。`,
    );
  }
  const all = listConnectedBridges(stateDir);
  if (all.length > 0) return all[0];
  const file = getAgyBrowserBridgeFile(stateDir);
  throw new Error(
    `未检测到 Agy Browser Bridge 连接（缺少 ${file}）。请确保 Chrome 或 Edge 已打开并启用了 Agy Browser Bridge 扩展。`,
  );
}

async function resolveBridgeForTab(stateDir, tabId, explicitBrowser = '') {
  const norm = normalizeBridgeBrowser(explicitBrowser);
  if (norm) return readBridgeInfo(stateDir, norm);
  const bridges = listConnectedBridges(stateDir);
  if (bridges.length <= 1 || typeof tabId !== 'number') {
    return readBridgeInfo(stateDir, '');
  }
  const matches = await Promise.all(
    bridges.map(async info => {
      try {
        const res = await postBridge(info, '/command', { action: 'list_tabs', params: {} }, 5_000);
        const tabs = Array.isArray(res?.result?.tabs) ? res.result.tabs : [];
        return tabs.some(t => t?.id === tabId) ? info : null;
      } catch {
        return null;
      }
    }),
  );
  return matches.find(Boolean) || bridges[0];
}

const MAX_BRIDGE_RESPONSE_BYTES = 32 * 1024 * 1024;

function assertHttpUrl(rawUrl, fieldName = 'url') {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    throw new Error(`无效的 ${fieldName}：仅支持 http:// 或 https:// 网址`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`不允许的协议（${parsed.protocol}）：仅支持 http:// 或 https://`);
  }
  return parsed.href;
}

function applySilentBridgeDefaults(action, rawParams = {}) {
  const params = rawParams && typeof rawParams === 'object' ? { ...rawParams } : {};
  if (action === 'new_tab') {
    if (params.url !== undefined && params.url !== 'about:blank') {
      params.url = assertHttpUrl(params.url, 'url');
    }
    if (params.active === undefined) params.active = false;
  } else if (action === 'navigate') {
    params.url = assertHttpUrl(params.url, 'url');
  } else if (action === 'switch_tab') {
    if (params.focusWindow === undefined) params.focusWindow = false;
  } else if (action === 'screenshot') {
    if (params.activate === undefined) params.activate = false;
  }
  return params;
}

function postBridge(info, pathname, payload, timeoutMs = 35_000) {
  return new Promise((resolve, reject) => {
    const body = payload ? JSON.stringify(payload) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: info.port,
        path: pathname,
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${info.token}`,
          ...(body
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body),
              }
            : {}),
        },
        timeout: timeoutMs,
      },
      res => {
        const chunks = [];
        let totalBytes = 0;
        res.on('data', chunk => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_BRIDGE_RESPONSE_BYTES) {
            req.destroy(new Error('Agy Browser Bridge 响应体过大'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          try {
            const parsed = JSON.parse(text);
            if (res.statusCode >= 400 || parsed.ok === false) {
              reject(new Error(parsed.error || `Bridge HTTP ${res.statusCode}`));
              return;
            }
            resolve(parsed);
          } catch (err) {
            reject(new Error(`Bridge 返回非有效 JSON: ${err.message}`));
          }
        });
      },
    );
    const browserLabel = info.browser === 'edge' ? 'Microsoft Edge' : info.browser === 'chrome' ? 'Google Chrome' : '浏览器';
    const actionLabel = typeof payload?.action === 'string' && payload.action ? payload.action : pathname;
    const timeoutSec = Math.max(1, Math.round(timeoutMs / 1000));
    req.on('timeout', () => req.destroy(new Error(`Agy Browser Bridge 请求超时（${browserLabel} · ${actionLabel}，${timeoutSec}s）。若目标标签页处于后台，可能被浏览器省电/休眠节流；该操作可能仍在执行，请先用 browser_status 或 browser_eval 核查页面状态再重试，避免重复提交。`)));
    req.on('error', err => reject(new Error(err.message?.startsWith('Agy Browser Bridge 请求超时') ? err.message : `无法连接 Agy Browser Bridge (127.0.0.1:${info.port}): ${err.message}`)));
    if (body) req.write(body);
    req.end();
  });
}

export async function callAgyBrowser(action, params = {}, options = {}) {
  const cleanAction = String(action || '').replace(/^browser_/, '');
  if (!AGY_BROWSER_ACTIONS.includes(cleanAction)) {
    throw new Error(`不支持的浏览器桥接操作: ${action}`);
  }
  const rawParams = params && typeof params === 'object' ? { ...params } : {};
  const explicitBrowser = normalizeBridgeBrowser(options.browser || rawParams.browser);
  delete rawParams.browser;
  const safeParams = applySilentBridgeDefaults(cleanAction, rawParams);
  const stateDir = options.stateDir || process.env.AGY_BROWSER_STATE_DIR || DEFAULT_AGY_BROWSER_STATE_DIR;

  if (cleanAction === 'status' && !explicitBrowser) {
    const bridges = listConnectedBridges(stateDir);
    if (bridges.length === 0) {
      readBridgeInfo(stateDir, '');
    }
    const entries = await Promise.all(
      bridges.map(async info => {
        const key = info.browser || 'default';
        try {
          const res = await postBridge(info, '/command', { action: 'status', params: {} }, options.timeoutMs || 5_000);
          return [key, { connected: true, port: info.port, ...res.result }];
        } catch (err) {
          return [key, { connected: false, port: info.port, error: err instanceof Error ? err.message : String(err) }];
        }
      }),
    );
    const browsers = Object.fromEntries(entries);
    const primary = entries.find(([, v]) => v.connected)?.[1] || {};
    return {
      ...primary,
      connected: entries.some(([, v]) => v.connected),
      browsers,
    };
  }

  if (cleanAction === 'list_tabs' && !explicitBrowser) {
    const bridges = listConnectedBridges(stateDir);
    if (bridges.length === 0) readBridgeInfo(stateDir, '');
    const allTabs = [];
    for (const info of bridges) {
      try {
        const res = await postBridge(info, '/command', { action: 'list_tabs', params: {} }, options.timeoutMs || 8_000);
        const tabs = Array.isArray(res?.result?.tabs) ? res.result.tabs : [];
        for (const tab of tabs) {
          allTabs.push({ ...tab, ...(info.browser ? { browser: info.browser } : {}) });
        }
      } catch {}
    }
    return { tabs: allTabs };
  }

  const info = await resolveBridgeForTab(stateDir, safeParams.tabId, explicitBrowser);
  const response = await postBridge(info, '/command', { action: cleanAction, params: safeParams }, options.timeoutMs || 35_000);
  const result = response.result;

  if (cleanAction === 'screenshot' && result?.base64) {
    const destDir = path.join(stateDir, 'screenshots');
    mkdirSync(destDir, { recursive: true });
    const realDestDir = realpathSync(destDir);
    let outPath = path.join(realDestDir, `screenshot-${Date.now()}.png`);
    if (safeParams.outputPath) {
      const candidate = path.resolve(realDestDir, path.basename(String(safeParams.outputPath)));
      const rawResolved = path.resolve(String(safeParams.outputPath));
      const rel = path.relative(realDestDir, rawResolved);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        outPath = rawResolved;
      } else {
        outPath = candidate;
      }
      if (!outPath.toLowerCase().endsWith('.png')) outPath = `${outPath}.png`;
    }
    mkdirSync(path.dirname(outPath), { recursive: true });
    const buf = Buffer.from(result.base64, 'base64');
    writeFileSync(outPath, buf);
    return {
      savedPath: outPath,
      bytes: buf.length,
      mode: result.mode,
      tab: result.tab,
    };
  }

  return result;
}

export async function probeAgyBrowserStatus(options = {}) {
  const stateDir = options.stateDir || process.env.AGY_BROWSER_STATE_DIR || DEFAULT_AGY_BROWSER_STATE_DIR;
  const bridges = listConnectedBridges(stateDir);
  const explicitBrowser = normalizeBridgeBrowser(options.browser);
  if (bridges.length === 0) {
    return { connected: false, bridgePresent: false, controlEnabled: false, browsers: {}, error: '未连接浏览器扩展' };
  }
  try {
    const status = await callAgyBrowser('status', {}, { stateDir, browser: explicitBrowser, timeoutMs: options.timeoutMs || 3_000 });
    return {
      connected: Boolean(status?.connected ?? true),
      bridgePresent: true,
      controlEnabled: Boolean(status?.controlEnabled ?? true),
      activeTab: status?.activeTab || null,
      browsers: status?.browsers || (explicitBrowser ? { [explicitBrowser]: status } : {}),
      error: null,
    };
  } catch (err) {
    return {
      connected: false,
      bridgePresent: true,
      controlEnabled: false,
      browsers: {},
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

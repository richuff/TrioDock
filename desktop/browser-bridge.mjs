import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

export function getAgyBrowserBridgeFile(stateDir) {
  const dir = stateDir || process.env.AGY_BROWSER_STATE_DIR || DEFAULT_AGY_BROWSER_STATE_DIR;
  return path.join(dir, 'bridge.json');
}

function readBridgeInfo(stateDir) {
  const file = getAgyBrowserBridgeFile(stateDir);
  if (!existsSync(file)) {
    throw new Error(
      `未检测到 Agy Browser Bridge 连接（缺少 ${file}）。请确保 Chrome 或 Edge 已打开并启用了 Agy Browser Bridge 扩展。`,
    );
  }
  const info = JSON.parse(readFileSync(file, 'utf8'));
  if (!info?.port || !info?.token) {
    throw new Error(`Agy Browser Bridge 状态文件无效: ${file}`);
  }
  return info;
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
        res.on('data', chunk => chunks.push(chunk));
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
    req.on('timeout', () => req.destroy(new Error('Agy Browser Bridge 请求超时')));
    req.on('error', err => reject(new Error(`无法连接 Agy Browser Bridge (127.0.0.1:${info.port}): ${err.message}`)));
    if (body) req.write(body);
    req.end();
  });
}

export async function callAgyBrowser(action, params = {}, options = {}) {
  const cleanAction = String(action || '').replace(/^browser_/, '');
  if (!AGY_BROWSER_ACTIONS.includes(cleanAction)) {
    throw new Error(`不支持的浏览器桥接操作: ${action}`);
  }
  const stateDir = options.stateDir || process.env.AGY_BROWSER_STATE_DIR || DEFAULT_AGY_BROWSER_STATE_DIR;
  const info = readBridgeInfo(stateDir);
  const response = await postBridge(info, '/command', { action: cleanAction, params }, options.timeoutMs || 35_000);
  const result = response.result;

  if (cleanAction === 'screenshot' && result?.base64) {
    const destDir = path.join(stateDir, 'screenshots');
    mkdirSync(destDir, { recursive: true });
    const outPath = params?.outputPath
      ? path.resolve(String(params.outputPath))
      : path.join(destDir, `screenshot-${Date.now()}.png`);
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
  const file = getAgyBrowserBridgeFile(stateDir);
  if (!existsSync(file)) {
    return { connected: false, bridgePresent: false, controlEnabled: false, error: '未连接浏览器扩展' };
  }
  try {
    const status = await callAgyBrowser('status', {}, { stateDir, timeoutMs: options.timeoutMs || 3_000 });
    return {
      connected: true,
      bridgePresent: true,
      controlEnabled: Boolean(status?.controlEnabled ?? true),
      activeTab: status?.activeTab || null,
      error: null,
    };
  } catch (err) {
    return {
      connected: false,
      bridgePresent: true,
      controlEnabled: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

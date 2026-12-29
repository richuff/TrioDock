import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function isTailscaleIp(value) {
  if (typeof value !== 'string') return false;
  const ip = value.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    const c = Number(v4[3]);
    const d = Number(v4[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) return false;
    // RFC 6598 CGNAT range used by Tailscale: 100.64.0.0/10
    return a === 100 && b >= 64 && b <= 127;
  }
  // Tailscale IPv6 ULA prefix: fd7a:115c:a1e0::/48
  return ip.startsWith('fd7a:115c:a1e0:');
}

export function isTailscaleHost(hostname) {
  if (typeof hostname !== 'string') return false;
  const host = hostname.trim().toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (isTailscaleIp(host)) return true;
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net$/.test(host);
}

export function normalizeAllowedHosts(input) {
  const items = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[\s,;]+/)
      : [];
  const result = [];
  const seen = new Set();
  for (const raw of items) {
    let item = String(raw || '').trim().toLowerCase();
    if (!item) continue;
    if (/^https?:\/\//i.test(item)) {
      item = item.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    }
    // Strip port unless bare IPv6
    if (item.startsWith('[')) {
      const end = item.indexOf(']');
      item = end > 0 ? item.slice(1, end) : item;
    } else if (/^[^:]+:\d+$/.test(item)) {
      item = item.slice(0, item.lastIndexOf(':'));
    }
    item = item.replace(/\.$/, '');
    if (!item || seen.has(item)) continue;
    if (!/^[a-z0-9.:-]+$/.test(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result.slice(0, 32);
}

export function resolveTailscaleBinary({ env = process.env } = {}) {
  const candidates = [];
  if (process.platform === 'win32') {
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    const localAppData = env.LOCALAPPDATA || '';
    candidates.push(
      join(programFiles, 'Tailscale', 'tailscale.exe'),
      localAppData ? join(localAppData, 'Tailscale', 'tailscale.exe') : '',
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
      '/usr/local/bin/tailscale',
      '/opt/homebrew/bin/tailscale',
    );
  } else {
    candidates.push('/usr/bin/tailscale', '/usr/local/bin/tailscale');
  }
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return 'tailscale';
}

export async function probeTailscale({ env = process.env, timeoutMs = 2500 } = {}) {
  const bin = resolveTailscaleBinary({ env });
  const base = {
    installed: false,
    running: false,
    backendState: null,
    hostName: null,
    dnsName: null,
    tailscaleIPs: [],
    ipv4: null,
    serveConfigured: false,
    serveUrl: null,
    error: null,
  };
  let statusJson;
  try {
    const { stdout } = await execFileAsync(bin, ['status', '--json'], {
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
    });
    statusJson = JSON.parse(stdout || '{}');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { ...base, error: '未检测到 Tailscale CLI' };
    }
    return {
      ...base,
      installed: true,
      error: error?.killed ? '检测 Tailscale 超时' : (error?.message || 'Tailscale 未运行'),
    };
  }

  const backendState = statusJson?.BackendState || null;
  const self = statusJson?.Self || {};
  const ips = Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs.filter(ip => typeof ip === 'string') : [];
  const ipv4 = ips.find(ip => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) || null;
  const dnsName = typeof self.DNSName === 'string' ? self.DNSName.replace(/\.$/, '').toLowerCase() || null : null;
  const running = backendState === 'Running';

  let serveConfigured = false;
  let serveUrl = null;
  if (running && dnsName) {
    try {
      const { stdout } = await execFileAsync(bin, ['serve', 'status', '--json'], {
        timeout: 1500,
        windowsHide: true,
        maxBuffer: 512 * 1024,
      });
      const text = String(stdout || '');
      if (/3777/.test(text) || /"TCP"|"Web"/.test(text)) {
        const parsed = JSON.parse(text || '{}');
        if (parsed && typeof parsed === 'object' && parsed.Web && Object.keys(parsed.Web).length > 0) {
          const matchKey = Object.keys(parsed.Web).find(k => JSON.stringify(parsed.Web[k] || {}).includes('3777'));
          if (matchKey) {
            serveConfigured = true;
            const hostOnly = matchKey.replace(/:443$/, '');
            serveUrl = `https://${hostOnly}`;
          }
        }
      }
    } catch {
      // serve status may require elevation or be empty; ignore gracefully
    }
  }

  return {
    installed: true,
    running,
    backendState,
    hostName: self.HostName || null,
    dnsName,
    tailscaleIPs: ips,
    ipv4,
    serveConfigured,
    serveUrl,
    error: running ? null : (backendState ? `Tailscale 状态: ${backendState}` : 'Tailscale 未连接'),
  };
}

export function resolveBindHost({ bindMode = 'loopback', tailscaleIpv4 = null, envHost = '' } = {}) {
  const override = String(envHost || '').trim();
  if (override) return { host: override, warning: null };
  if (bindMode === 'all') return { host: '0.0.0.0', warning: null };
  if (bindMode === 'tailscale') {
    if (tailscaleIpv4 && isTailscaleIp(tailscaleIpv4)) {
      return { host: tailscaleIpv4, warning: null };
    }
    return {
      host: '127.0.0.1',
      warning: '未检测到活跃的 Tailscale IPv4，已安全回退至 127.0.0.1',
    };
  }
  return { host: '127.0.0.1', warning: null };
}

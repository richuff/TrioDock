import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize, sep } from 'node:path';
import { homedir } from 'node:os';
import { timingSafeEqual } from 'node:crypto';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { HUB_ACTIONS } from './hub.mjs';

const gzipAsync = promisify(gzip);
import { isTailscaleHost, normalizeAllowedHosts } from '../desktop/remote-access.mjs';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

const COOKIE_NAME = 'triodock_token';
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const ALLOWED_WEB_ACTIONS = new Set([
  'readFile', 'listWorkspaceFiles', 'openPath', 'openExternal', 'externalBrowserStatus', 'preview', 'releasePreview', 'snapshot', 'serverInfo',
  'readNativeHistory', 'readNativeCodexChanges', 'setConversationArchive', 'refreshNativeHistory', 'predictNextPrompt',
  'pickClaudeExport', 'events', 'connect', 'discover', 'pickWorkspace', 'knowledge', 'gitState', 'gitWorkspaceStatus', 'gitWorkspaceDiff',
  'workspaceSharing', 'removeWorkspace', 'relocateWorkspace', 'pickExecutable', 'route', 'preferences', 'claudeKey',
  'claudeTerminal', 'openClaudeDesktop', 'prefillClaudeDesktop', 'loginCodex', 'cancelCodexLogin',
  'mcpConfig', 'configureNativeMcp', 'submit', 'continueCodex', 'continueAgent', 'continueImported',
  'cancel', 'retry', 'approve', 'promptQueue', 'searchConversations', 'pickAttachments', 'removeAttachment', 'pasteAttachment', 'saveImageAttachment', 'claudeModels', 'antigravityModels',
  'codexModels', 'opencodeModels', 'codebuddyModels', 'deepseekModels',
  'claudeProviders', 'claudeSaveProvider', 'claudeDeleteProvider', 'claudeSetActiveProvider', 'claudeTestProvider',
  'codexProviders', 'codexHomeProviders', 'codexSaveProvider', 'codexDeleteProvider', 'codexSetActiveProvider', 'codexTestProvider',
  'deepseekProviders', 'deepseekSaveProvider', 'deepseekDeleteProvider', 'deepseekSyncProviders', 'deepseekSetDefaultModel', 'deepseekFetchProviderModels',
  'terminal', 'pipelines', 'savePipeline', 'startPipeline', 'handoff', 'startHandoff',
  'replay', 'manualOpen', 'manualComplete', 'openFolder', 'copy',
  'balances', 'balance', 'contextStats', 'remoteStatus',
  'sshStatus', 'sshStartBackend', 'sshTest', 'sshHealthCheck', 'sshSessionStart', 'sshSessionClose', 'sshExec', 'sshHistory',
  'extensionsSnapshot', 'extensionTogglePlugin', 'extensionCreateSamplePlugin', 'extensionPluginSpec', 'extensionReadSkill', 'extensionSyncMcp',
  'obsidianList', 'obsidianSearch', 'obsidianRead', 'obsidianWrite', 'obsidianOpen',
  'hubSnapshot', 'hubCheckin', 'hubCreateTask', 'hubClaimTask', 'hubReportProgress',
  'hubFinishTask', 'hubUpdateTask', 'hubDeleteTask', 'hubRestoreTask', 'hubClearOffline',
]);

function safeEqualHex(expected, received) {
  if (typeof expected !== 'string' || typeof received !== 'string') return false;
  if (!/^[0-9a-f]{64}$/.test(expected) || !/^[0-9a-f]{64}$/.test(received)) return false;
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(received, 'hex'));
}

function parseCookies(header) {
  const result = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try { result[key] = decodeURIComponent(val); } catch { /* ignore malformed cookie */ }
  }
  return result;
}

function parseHostname(hostHeader) {
  if (!hostHeader) return null;
  try {
    return new URL(`http://${hostHeader}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isAllowedHostHeader(hostHeader, bindHost = '127.0.0.1', { allowedHosts = [], allowTailscale = true } = {}) {
  if (!hostHeader) return false;
  const host = parseHostname(hostHeader);
  if (!host) return false;
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]') return true;
  const normalizedBind = String(bindHost || '').toLowerCase();
  if (normalizedBind && normalizedBind !== '0.0.0.0' && normalizedBind !== '::' && host === normalizedBind) return true;
  const cleanHost = host.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (allowTailscale && isTailscaleHost(cleanHost)) return true;
  if (allowedHosts.includes(cleanHost)) return true;
  return false;
}

function isHttpsRequest(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  return Boolean(req.socket?.encrypted);
}

function isSameOriginOrLocal(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (!req.headers.host) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const expectedHost = new URL(`http://${req.headers.host}`).host.toLowerCase();
    return parsed.host.toLowerCase() === expectedHost;
  } catch {
    return false;
  }
}

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

async function sendJsonCompact(req, res, status, payload, extraHeaders = {}) {
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  const acceptGzip = /\bgzip\b/i.test(String(req?.headers?.['accept-encoding'] || ''));
  if (acceptGzip && raw.length > 1024) {
    try {
      const zipped = await gzipAsync(raw);
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Encoding': 'gzip',
        'Vary': 'Accept-Encoding',
        'Cache-Control': 'no-store',
        ...extraHeaders,
      });
      res.end(zipped);
      return;
    } catch {}
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(raw);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let failed = false;
    const chunks = [];
    req.on('data', chunk => {
      if (failed) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        failed = true;
        const err = new Error('请求体过大');
        err.status = 413;
        reject(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (failed) return;
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        const err = new Error('JSON 格式无效');
        err.status = 400;
        reject(err);
      }
    });
    req.on('error', err => { if (!failed) reject(err); });
  });
}

export async function startHttpServer({
  service,
  preview,
  distDir = join(import.meta.dirname, '../dist'),
  host = '127.0.0.1',
  port = 3777,
  token,
  serveStatic = true,
  allowedHosts = [],
  allowTailscale = true,
} = {}) {
  if (!service) throw new Error('startHttpServer 需要提供 service');
  let authToken = token || service.getOrCreateWebToken();
  const normalizedAllowedHosts = normalizeAllowedHosts(allowedHosts);
  const sseClients = new Set();

  const safeBroadcast = chunk => {
    for (const res of sseClients) {
      if (res.destroyed || res.writableEnded || res.writableLength > 65_536) {
        sseClients.delete(res);
        try { if (!res.destroyed) res.destroy(); } catch {}
        continue;
      }
      try {
        res.write(chunk);
      } catch {
        sseClients.delete(res);
      }
    }
  };
  const onChanged = () => safeBroadcast('event: changed\ndata: {}\n\n');
  const onClaudeTerminal = payload => safeBroadcast(`event: claude-terminal\ndata: ${JSON.stringify(payload)}\n\n`);
  const onOpenBrowser = () => {}; // Desktop Electron receives open-browser over IPC; web/mobile iframes hit X-Frame-Options / CSP.
  service.events.on('changed', onChanged);
  service.events.on('claude-terminal', onClaudeTerminal);
  service.events.on('open-browser', onOpenBrowser);

  const keepalive = setInterval(() => safeBroadcast('event: ping\ndata: {}\n\n'), 15_000);
  keepalive.unref?.();

  function extractToken(req, url, allowQuery = false) {
    const auth = req.headers.authorization;
    if (auth?.startsWith('Bearer ')) return auth.slice(7).trim();
    if (typeof req.headers['x-triodock-token'] === 'string') return req.headers['x-triodock-token'].trim();
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[COOKIE_NAME]) return cookies[COOKIE_NAME];
    if (allowQuery) {
      const queryToken = url.searchParams.get('token');
      if (queryToken) return queryToken;
    }
    return '';
  }

  function isAuthorized(req, url, allowQuery = false) {
    return safeEqualHex(authToken, extractToken(req, url, allowQuery));
  }

  function setAuthCookie(res, req) {
    const secure = req && isHttpsRequest(req) ? '; Secure' : '';
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=${encodeURIComponent(authToken)}; Max-Age=31536000; HttpOnly; SameSite=Strict; Path=/${secure}`);
  }

  const server = createServer(async (req, res) => {
    try {
      const scheme = isHttpsRequest(req) ? 'https' : 'http';
      const url = new URL(req.url || '/', `${scheme}://${req.headers.host || `${host}:${port}`}`);
      const pathname = url.pathname;

      if (!isAllowedHostHeader(req.headers.host, host, { allowedHosts: normalizedAllowedHosts, allowTailscale }) || !isSameOriginOrLocal(req)) {
        sendJson(res, 403, { error: '禁止跨源访问本地 TrioDock 服务' });
        return;
      }
      // Public health check
      if (req.method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { ok: true, service: 'triodock-server', version: '0.1.0' });
        return;
      }

      // Sandboxed artifact/mermaid preview endpoint (token UUID is the capability secret)
      if (req.method === 'GET' && pathname.startsWith('/preview/')) {
        const previewToken = pathname.slice('/preview/'.length).replace(/\/$/, '');
        const html = preview?.get(previewToken);
        if (!html) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Preview not found');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': preview.csp,
        });
        res.end(html);
        return;
      }

      // Query token exchange on landing page: sets HttpOnly cookie and strips token from URL bar
      if (req.method === 'GET' && pathname === '/' && url.searchParams.has('token')) {
        const queryToken = url.searchParams.get('token') || '';
        if (safeEqualHex(authToken, queryToken)) {
          setAuthCookie(res, req);
          const rawPrefix = String(req.headers['x-forwarded-prefix'] || '').trim();
          const prefix = /^\/[A-Za-z0-9/_-]+$/.test(rawPrefix) ? rawPrefix.replace(/\/+$/, '') : '';
          res.writeHead(302, { Location: `${prefix}/` });
          res.end();
          return;
        }
      }

      if (req.method === 'GET' && pathname === '/api/meta') {
        sendJson(res, 200, {
          mode: 'web',
          authRequired: true,
          authenticated: isAuthorized(req, url),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/auth') {
        const body = await readJsonBody(req);
        if (!safeEqualHex(authToken, String(body?.token || '').trim())) {
          sendJson(res, 401, { error: '访问令牌无效' });
          return;
        }
        setAuthCookie(res, req);
        sendJson(res, 200, { ok: true });
        return;
      }

      // Protected API routes
      if (pathname.startsWith('/api/')) {
        if (!isAuthorized(req, url, false)) {
          sendJson(res, 401, { error: '未授权：请提供有效的 TrioDock 访问令牌' });
          return;
        }

        if (req.method === 'GET' && pathname === '/api/events') {
          if (sseClients.size >= 64) {
            sendJson(res, 503, { error: '实时连接数已达上限，请关闭多余标签页' });
            return;
          }
          if (req.destroyed || res.destroyed) return;
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
          });
          res.write('event: connected\ndata: {}\n\n');
          sseClients.add(res);
          const drop = () => sseClients.delete(res);
          req.on('close', drop);
          res.on('close', drop);
          res.on('error', drop);
          return;
        }

        if (req.method === 'GET' && pathname === '/api/hub') {
          const ws = url.searchParams.get('workspace') || undefined;
          await sendJsonCompact(req, res, 200, { value: service.hub.snapshot(ws) });
          return;
        }

        if (req.method === 'POST' && pathname.startsWith('/api/hub/')) {
          const action = pathname.slice('/api/hub/'.length);
          if (!HUB_ACTIONS.has(action)) {
            sendJson(res, 404, { error: `未知 Hub 接口: ${action}` });
            return;
          }
          const body = await readJsonBody(req);
          // Do not trust caller-supplied `client` to spoof agent identities; authenticate as 'user'.
          const principal = { agent: 'user' };
          const payload = body?.data && typeof body.data === 'object' ? body.data : (() => {
            const { client: _ignored, ...rest } = (body && typeof body === 'object' ? body : {});
            return rest;
          })();
          const value = await service.hub.dispatch(principal, action, payload);
          sendJson(res, 200, { value });
          return;
        }

        if (req.method === 'POST' && pathname === '/api/invoke') {
          const body = await readJsonBody(req);
          const action = body?.action;
          const args = Array.isArray(body?.args) ? body.args : [];
          if (!ALLOWED_WEB_ACTIONS.has(action)) {
            sendJson(res, 400, { error: `不支持的网页端操作: ${String(action)}` });
            return;
          }
          let value;
          if (action === 'readFile') {
            const targetArg = String(args[0] || '');
            let cleanTarget = targetArg;
            if (/^file:\/\//i.test(cleanTarget)) {
              cleanTarget = cleanTarget.replace(/^file:\/\/(?:localhost)?/i, '').replace(/^\/([A-Za-z]:)/, '$1');
              try { cleanTarget = decodeURIComponent(cleanTarget); } catch {}
            }
            if (/%2e/i.test(cleanTarget) || /%2f/i.test(cleanTarget) || /%5c/i.test(cleanTarget) || /^\\\\/.test(cleanTarget)) {
              sendJson(res, 403, { error: '网页端仅允许预览已添加工作区内的文件' });
              return;
            }
            const normTarget = normalize(cleanTarget).toLowerCase();
            const wsList = service.getWorkspaces?.() || service.snapshot?.()?.workspaces || [];
            const roots = wsList
              .map(ws => ws?.path ? normalize(ws.path).replace(/[\\/]+$/, '').toLowerCase() : '')
              .filter(Boolean);
            const isImgExt = /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(cleanTarget);
            const agyBrainRoot = normalize(join(homedir(), '.gemini', 'antigravity', 'brain')).replace(/[\\/]+$/, '').toLowerCase();
            const attachRoot = service.dataDir
              ? normalize(join(service.dataDir, 'attachments')).replace(/[\\/]+$/, '').toLowerCase()
              : normalize(join(homedir(), 'AppData', 'Roaming', 'TrioDock', 'attachments')).replace(/[\\/]+$/, '').toLowerCase();
            const inSafeImageRoot = isImgExt && (
              normTarget.startsWith(agyBrainRoot + sep.toLowerCase())
              || normTarget.startsWith(attachRoot + sep.toLowerCase())
            );
            const inWorkspace = inSafeImageRoot || roots.some(root => normTarget === root || normTarget.startsWith(root + sep.toLowerCase()));
            if (!inWorkspace && !args[1]) {
              sendJson(res, 403, { error: '网页端仅允许预览已添加工作区内的文件' });
              return;
            }
            if (!inWorkspace && args[1]) {
              const ws = wsList.find(w => w.id === args[1]);
              const wsRoot = ws?.path ? normalize(ws.path).replace(/[\\/]+$/, '').toLowerCase() : '';
              const relNorm = wsRoot && !/^(?:[A-Za-z]:|[\\/])/.test(cleanTarget) ? normalize(join(ws.path, cleanTarget)).toLowerCase() : normTarget;
              if (!wsRoot || !(relNorm === wsRoot || relNorm.startsWith(wsRoot + sep.toLowerCase()))) {
                sendJson(res, 403, { error: '网页端仅允许预览已添加工作区内的文件' });
                return;
              }
            }
          }
          if (action === 'preview' && preview) value = await preview.build(...args);
          else if (action === 'releasePreview' && preview) value = preview.release(...args);
          else value = await service.invoke(action, ...args);
          await sendJsonCompact(req, res, 200, { value });
          return;
        }

        sendJson(res, 404, { error: 'API 路径不存在' });
        return;
      }

      // Static web frontend hosting
      if (!serveStatic || req.method !== 'GET') {
        sendJson(res, 404, { error: 'Not found' });
        return;
      }

      const rootDir = normalize(distDir).replace(/[\\/]+$/, '');
      const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
      const normalized = normalize(join(rootDir, rel));
      if (!normalized.startsWith(rootDir + sep) && normalized !== rootDir) {
        sendJson(res, 403, { error: 'Forbidden' });
        return;
      }
      let target = normalized;
      const targetStat = await stat(target).catch(() => null);
      if (!targetStat || !targetStat.isFile()) {
        if (extname(rel)) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        target = join(rootDir, 'index.html');
      }
      const content = await readFile(target);
      const mime = MIME_TYPES[extname(target).toLowerCase()] || 'application/octet-stream';
      const noCache = target.endsWith('index.html') || target.endsWith('sw.js') || target.endsWith('.webmanifest');
      const headers = { 'Content-Type': mime, 'Cache-Control': noCache ? 'no-cache, no-store' : 'public, max-age=3600' };
      if (target.endsWith('sw.js')) headers['Service-Worker-Allowed'] = '/';
      res.writeHead(200, headers);
      res.end(content);
    } catch (error) {
      if (res.headersSent || res.writableEnded || res.destroyed) {
        try { res.end(); } catch {}
        return;
      }
      sendJson(res, error?.status || 400, { error: error?.message || String(error) });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const url = `http://${host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host}:${actualPort}`;

  return {
    server,
    port: actualPort,
    host,
    allowedHosts: normalizedAllowedHosts,
    url,
    get accessUrl() { return `${url}/?token=${authToken}`; },
    get token() { return authToken; },
    setToken: nextToken => {
      if (typeof nextToken === 'string' && /^[0-9a-f]{64}$/.test(nextToken)) {
        authToken = nextToken;
        for (const res of sseClients) {
          try { res.end(); } catch { /* ignore */ }
        }
        sseClients.clear();
      }
    },
    close: async () => {
      clearInterval(keepalive);
      service.events.off('changed', onChanged);
      service.events.off('claude-terminal', onClaudeTerminal);
      service.events.off('open-browser', onOpenBrowser);
      for (const res of sseClients) {
        try { res.end(); } catch { /* ignore */ }
      }
      sseClients.clear();
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(() => resolve()));
    },
  };
}

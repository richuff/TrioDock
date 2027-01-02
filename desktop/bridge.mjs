import { unlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';

export const BRIDGE_IDLE_TIMEOUT_MS = 15_000;
export const BRIDGE_DISPATCH_TIMEOUT_MS = 45_000;

export function createIdentity() {
  return randomBytes(32).toString('hex');
}

export async function listenBridge(path, authorize, dispatch, options = {}) {
  const idleTimeoutMs = Number(options?.idleTimeoutMs) > 0 ? Number(options.idleTimeoutMs) : BRIDGE_IDLE_TIMEOUT_MS;
  const dispatchTimeoutMs = Number(options?.dispatchTimeoutMs) > 0 ? Number(options.dispatchTimeoutMs) : BRIDGE_DISPATCH_TIMEOUT_MS;
  if (process.platform !== 'win32') {
    try { unlinkSync(path); } catch {}
  }
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.setTimeout(idleTimeoutMs, () => socket.destroy());
    socket.setEncoding('utf8');
    let buffer = '';
    let handled = false;
    socket.on('data', async chunk => {
      if (handled) return;
      buffer += chunk;
      if (buffer.length > 100000) return socket.destroy();
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      handled = true;
      socket.pause();
      socket.setTimeout(0);
      let actionName = '';
      let timer = null;
      const reply = payload => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (!socket.destroyed && socket.writable) {
          socket.end(JSON.stringify(payload));
        }
      };
      try {
        const { token, action, data } = JSON.parse(buffer.slice(0, end));
        actionName = typeof action === 'string' ? action : '';
        const principal = authorize(token);
        if (!principal) throw new Error('MCP 连接无效，请重新复制连接配置');
        const value = await Promise.race([
          Promise.resolve().then(() => dispatch(principal, action, data)),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              const seconds = Math.max(1, Math.round(dispatchTimeoutMs / 1000));
              const label = actionName ? `（${actionName}，${seconds}s）` : `（${seconds}s）`;
              reject(new Error(`TrioDock MCP 请求处理超时${label}；后台操作可能仍在执行，请先检查状态再决定是否重试，避免重复提交。`));
            }, dispatchTimeoutMs);
            timer.unref?.();
          }),
        ]);
        reply({ value });
      } catch (error) {
        reply({ error: error?.message || String(error || '未知错误') });
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, resolve);
  });
  return () => {
    for (const socket of sockets) socket.destroy();
    server.close();
    if (process.platform !== 'win32') {
      try { unlinkSync(path); } catch {}
    }
  };
}

export function matchToken(expected, received) {
  return typeof expected === 'string' && /^[0-9a-f]{64}$/.test(expected)
    && typeof received === 'string' && /^[0-9a-f]{64}$/.test(received)
    && timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(received, 'hex'));
}

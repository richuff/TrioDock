import { unlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';

export function createIdentity() {
  return randomBytes(32).toString('hex');
}

export async function listenBridge(path, authorize, dispatch) {
  if (process.platform !== 'win32') {
    try { unlinkSync(path); } catch {}
  }
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.setTimeout(15000, () => socket.destroy());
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
      try {
        const { token, action, data } = JSON.parse(buffer.slice(0, end));
        const principal = authorize(token);
        if (!principal) throw new Error('MCP 连接无效，请重新复制连接配置');
        const value = await dispatch(principal, action, data);
        socket.end(JSON.stringify({ value }));
      } catch (error) {
        socket.end(JSON.stringify({ error: error?.message || String(error || '未知错误') }));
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

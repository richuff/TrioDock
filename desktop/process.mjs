import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { extname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const system32 = process.env.SystemRoot ? join(process.env.SystemRoot, 'System32') : '';
export const systemTool = name => system32 ? join(system32, name) : name;
export const run = (file, args, options = {}) => execute(file, args, {
  windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024, ...options,
});

export const nativeExecutable = file => isAbsolute(file) && (process.platform !== 'win32' || extname(file).toLowerCase() === '.exe');
export const nodeScriptExecutable = file => isAbsolute(file) && !['.exe', '.cmd', '.bat', '.ps1'].includes(extname(file).toLowerCase());

export function worker(file, args, { cwd, env, onMessage, onDiagnostic }) {
  const child = spawn(file, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.on('error', () => {});
  let diagnostic = '';
  const errors = createInterface({ input: child.stderr });
  errors.on('line', line => {
    diagnostic = `${diagnostic}\n${line}`.slice(-4000);
    onDiagnostic?.(line);
  });
  const lines = createInterface({ input: child.stdout });
  let protocolError;
  let stopping;
  let closed = false;
  lines.on('line', line => {
    if (!line.trim() || protocolError) return;
    try {
      const data = JSON.parse(line);
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('无效的协议帧');
      onMessage(data);
    } catch (error) {
      const preview = line.trim().slice(0, 160);
      if (preview) onDiagnostic?.(`[stdout-invalid-json] ${preview}`);
      protocolError = new Error(error instanceof SyntaxError ? `执行器输出了无效 JSON：${preview}` : error.message);
      void handle.stop().catch(() => {});
    }
  });
  const done = new Promise((resolve, reject) => {
    child.once('error', err => { closed = true; reject(err); });
    child.once('close', (code, signal) => {
      closed = true;
      return protocolError ? reject(protocolError) : resolve({ code, signal, diagnostic: diagnostic.trim() });
    });
  });
  // Consumers can attach their handler after the protocol handshake starts.
  done.catch(() => {});
  const handle = {
    done,
    send(value) {
      if (child.stdin.destroyed || child.stdin.writableEnded) return;
      child.stdin.write(`${JSON.stringify(value)}\n`);
    },
    end() { child.stdin.end(); },
    stop() { return stopping ??= terminate(); },
  };
  async function terminate() {
    if (child.pid && !closed) {
      if (process.platform === 'win32') {
        try { await run(systemTool('taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], { timeout: 5000 }); }
        catch { try { child.kill('SIGKILL'); } catch {} }
      } else if (child.exitCode === null && child.signalCode === null) {
        try { child.kill('SIGTERM'); } catch {}
      }
    }
    let timer;
    const exited = closed ? true : await Promise.race([
      done.then(() => true, () => true),
      new Promise(resolve => {
        timer = setTimeout(() => resolve(false), 3000);
        timer.unref?.();
      }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
    if (!exited) {
      if (process.platform !== 'win32' && child.exitCode === null && child.signalCode === null) {
        try { child.kill('SIGKILL'); } catch {}
      }
      try { lines.close(); } catch {}
      try { errors.close(); } catch {}
      try { child.stdin?.destroy(); } catch {}
      try { child.stdout?.destroy(); } catch {}
      try { child.stderr?.destroy(); } catch {}
    }
  }
  return handle;
}

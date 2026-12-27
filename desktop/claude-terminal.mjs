import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { z } from 'zod';

const workspaceId = z.string().uuid();
const size = z.object({ cols: z.number().int().min(2).max(500), rows: z.number().int().min(2).max(300) });
const action = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('status'), workspaceId }),
  z.object({ kind: z.literal('start'), workspaceId, size }),
  z.object({ kind: z.literal('input'), id: workspaceId, text: z.string().max(262_144) }),
  z.object({ kind: z.literal('resize'), id: workspaceId, size }),
  z.object({ kind: z.literal('stop'), id: workspaceId }),
]);

export function createClaudeTerminal({ executable, workspace, send }) {
  const sessions = new Map();
  const starting = new Map();
  let closing = false;
  let runtime;
  const info = ({ id, buffer, sequence, exitCode }) => ({ id, buffer, sequence, exitCode });

  function publish(session, chunk) {
    send({ id: session.id, sequence: ++session.sequence, chunk, exitCode: session.exitCode });
  }

  async function handle(input) {
    const data = action.parse(input);
    if (data.kind === 'status') {
      const session = sessions.get(data.workspaceId);
      return session ? info(session) : null;
    }
    if (data.kind === 'start') {
      const inFlight = starting.get(data.workspaceId);
      if (inFlight) return inFlight;
      const promise = (async () => {
        const command = executable();
        if (!command) throw new Error('请先在设置中选择 Claude Code CLI');
        const project = workspace(data.workspaceId);
        const cwd = await realpath(project.path);
        if (cwd !== project.path || !(await stat(cwd)).isDirectory()) throw new Error('项目目录已变化，请重新添加');
        const { spawn } = await (runtime ??= import('node-pty').catch(error => { runtime = null; throw error; }));
        if (closing) throw new Error('TrioDock 正在退出');
        const previous = sessions.get(data.workspaceId);
        if (previous?.exitCode === null) return info(previous);
        if (sessions.size >= 8 && !previous) {
          const finished = [...sessions].find(([, session]) => session.exitCode !== null);
          if (!finished) throw new Error('请先结束一个 Claude Code 终端');
          sessions.delete(finished[0]);
        }

        // Claude Code owns the terminal, credentials and prompts. TrioDock only transports terminal I/O.
        const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
        delete env.ELECTRON_RUN_AS_NODE;
        const pty = spawn(command, [], { cwd, env, name: 'xterm-256color', ...data.size });
        const session = { id: randomUUID(), pty, buffer: '', sequence: 0, exitCode: null };
        sessions.set(data.workspaceId, session);
        pty.onData(chunk => {
          session.buffer = (session.buffer + chunk).slice(-200_000);
          publish(session, chunk);
        });
        pty.onExit(({ exitCode }) => {
          session.exitCode = exitCode ?? 1;
          publish(session, '');
        });
        return info(session);
      })().finally(() => {
        if (starting.get(data.workspaceId) === promise) starting.delete(data.workspaceId);
      });
      starting.set(data.workspaceId, promise);
      return promise;
    }

    const session = [...sessions.values()].find(item => item.id === data.id);
    if (!session || session.exitCode !== null || closing) return;
    if (data.kind === 'input') session.pty.write(data.text);
    if (data.kind === 'resize') session.pty.resize(data.size.cols, data.size.rows);
    if (data.kind === 'stop') session.pty.kill();
  }

  function stop() {
    closing = true;
    for (const session of sessions.values()) {
      if (session.exitCode !== null) continue;
      try { session.pty.kill(); } catch { /* The terminal may have just exited. */ }
    }
  }

  return { handle, stop };
}

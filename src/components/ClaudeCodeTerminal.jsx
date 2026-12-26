import React, { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { api } from '../client/api';

export default function ClaudeCodeTerminal({ project, available, perform }) {
  const host = useRef(null);
  const controls = useRef(null);
  const [session, setSession] = useState(null);
  const [busy, setBusy] = useState(Boolean(project?.id));
  const workspaceId = project?.id;

  useEffect(() => {
    const terminal = new Terminal({ cursorBlink: true, scrollback: 3000, fontSize: 13,
      fontFamily: 'Cascadia Mono, Consolas, Microsoft YaHei UI, monospace',
      theme: { background: '#20212b', foreground: '#eeeaf0' } });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host.current);

    let mounted = true;
    let id;
    let sequence = 0;
    let live = false;
    let pending;
    let previousSize = '';

    function accept(event) {
      if (event.id !== id || event.sequence <= sequence) return;
      sequence = event.sequence;
      if (event.chunk) terminal.write(event.chunk);
      if (event.exitCode !== null) {
        live = false;
        setSession({ exitCode: event.exitCode });
      }
    }

    const size = () => ({ cols: Math.max(2, Math.min(500, terminal.cols)), rows: Math.max(2, Math.min(300, terminal.rows)) });
    function resize() {
      if (!host.current?.clientWidth || !host.current?.clientHeight) return;
      fit.fit();
      const next = size();
      const key = `${next.cols}x${next.rows}`;
      if (!live || key === previousSize) return;
      previousSize = key;
      void perform(() => api.claudeTerminal({ kind: 'resize', id, size: next }));
    }

    async function attach(kind) {
      if (!workspaceId || pending) return;
      pending = [];
      if (kind === 'start') setBusy(true);
      const result = await perform(() => api.claudeTerminal(kind === 'start'
        ? { kind, workspaceId, size: size() } : { kind, workspaceId }));
      if (!mounted) return;
      const events = pending;
      pending = null;
      setBusy(false);
      if (!result) return;
      id = result.id;
      sequence = result.sequence;
      live = result.exitCode === null;
      previousSize = '';
      terminal.reset();
      terminal.write(result.buffer);
      setSession({ exitCode: result.exitCode });
      for (const event of events) accept(event);
      if (kind === 'start') requestAnimationFrame(() => { if (mounted) { resize(); terminal.focus(); } });
    }

    controls.current = {
      start: () => attach('start'),
      stop: () => live && perform(() => api.claudeTerminal({ kind: 'stop', id })),
    };
    const stopListening = api.onClaudeTerminal(event => {
      if (pending) pending.push(event);
      else accept(event);
    });
    const input = terminal.onData(text => { if (live) void perform(() => api.claudeTerminal({ kind: 'input', id, text })); });
    const observer = new ResizeObserver(resize);
    observer.observe(host.current);
    void attach('status');
    return () => {
      mounted = false;
      controls.current = null;
      stopListening();
      observer.disconnect();
      input.dispose();
      terminal.dispose();
    };
  }, [workspaceId, perform]);

  const running = session?.exitCode === null;
  return <section className="claude-code-terminal" aria-label="本机 Claude Code 终端">
    <header>
      <strong>Claude Code</strong>
      {project && <span title={project.path}>{project.path}</span>}
      {running ? <button className="button" type="button" onClick={() => controls.current?.stop()}>结束 Claude Code</button>
        : <button className="button" type="button" disabled={!available || !workspaceId || busy} onClick={() => controls.current?.start()}>
          {busy ? '正在启动…' : session ? '重新打开 Claude Code' : '启动 Claude Code'}
        </button>}
    </header>
    {!session && <p>{!available ? '请先在设置中选择 Claude Code CLI。'
      : !project ? '请从左侧选择或导入项目。' : '直接使用本机 Claude Code 的登录和配置。'}</p>}
    <div className="claude-code-terminal-host" ref={host} hidden={!session} />
    {session && session.exitCode !== null && <p role="status">Claude Code 已退出（{session.exitCode}）</p>}
  </section>;
}

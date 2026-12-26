import React, { lazy, Suspense, useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, GitBranch, Maximize2, Minimize2, TerminalSquare, X } from 'lucide-react';
import { api } from '../client/api';
import { Approval, TraceViewContext } from '../components/RunBlocks';

const TerminalPanel = lazy(() => import('../components/TerminalPanel'));
const TRACE_CONTEXT = { engine: 'codex', defaultExpanded: false } as const;

export function CodexView({ job, blocks = [], children, perform, view = {}, change }) {
  const [drawerCollapsed, setDrawerCollapsed] = useState(false);
  const [drawerExpanded, setDrawerExpanded] = useState(false);
  const terminalOpen = Boolean(job && view.terminalTab);

  useEffect(() => {
    if (terminalOpen) setDrawerCollapsed(false);
  }, [terminalOpen]);

  return (
    <TraceViewContext.Provider value={TRACE_CONTEXT}>
      <div className={'engine-thread codex-thread' + (terminalOpen ? ' has-terminal-dock' : '')}>
        {job && (
          <div className="codex-tabs" role="toolbar" aria-label="Codex 视图切换">
            <div className="codex-tab-group">
              <button
                type="button"
                aria-pressed={!terminalOpen}
                onClick={() => change({ terminalTab: false })}
              >
                会话
              </button>
              <button
                type="button"
                aria-pressed={terminalOpen}
                title="打开或关闭底部 PowerShell 分屏终端"
                onClick={() => change({ terminalTab: !terminalOpen })}
              >
                <TerminalSquare size={13} aria-hidden="true" />
                终端
              </button>
            </div>
            <span className="codex-tabs-meta">
              {terminalOpen ? '分屏终端已打开' : '分屏终端'}
              {job.isolated && <b>worktree</b>}
            </span>
          </div>
        )}
        <div className="codex-stream">
          {children}
          <Approval job={job} blocks={blocks} perform={perform} engine="codex" />
        </div>
        {terminalOpen && (
          <section
            className={'codex-dock-drawer' + (drawerCollapsed ? ' is-collapsed' : '') + (drawerExpanded ? ' is-expanded' : '')}
            aria-label="终端 · PowerShell"
          >
            <div className="codex-dock-header">
              <button
                type="button"
                className="codex-dock-title"
                aria-expanded={!drawerCollapsed}
                onClick={() => setDrawerCollapsed(value => !value)}
              >
                {drawerCollapsed ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
                <TerminalSquare size={13} aria-hidden="true" />
                <span>终端 · PowerShell</span>
                {job.isolated && <b className="codex-dock-chip">worktree</b>}
              </button>
              <div className="codex-dock-actions">
                {!drawerCollapsed && (
                  <button
                    type="button"
                    className="codex-dock-btn"
                    aria-label={drawerExpanded ? '还原终端高度' : '展开终端高度'}
                    title={drawerExpanded ? '还原终端高度' : '展开终端高度'}
                    onClick={() => setDrawerExpanded(value => !value)}
                  >
                    {drawerExpanded ? <Minimize2 size={13} aria-hidden="true" /> : <Maximize2 size={13} aria-hidden="true" />}
                  </button>
                )}
                <button
                  type="button"
                  className="codex-dock-btn"
                  aria-label="关闭分屏终端"
                  title="关闭分屏终端"
                  onClick={() => change({ terminalTab: false })}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
            </div>
            {!drawerCollapsed && (
              <div className="codex-dock-body">
                <Suspense fallback={<div className="codex-dock-loading">正在打开终端…</div>}>
                  <TerminalPanel {...{ job, blocks, perform }} />
                </Suspense>
              </div>
            )}
          </section>
        )}
      </div>
    </TraceViewContext.Provider>
  );
}

export function GitStatus({ workspaceId, job }) {
  const [state, set] = useState<any>(null);
  useEffect(() => {
    let active = true;
    set(null);
    if (workspaceId) {
      api.gitState(workspaceId, job?.id).then(v => { if (active) set(v); }).catch(() => {});
    }
    return () => { active = false; };
  }, [workspaceId, job?.id, job?.cwd, job?.state]);
  if (!workspaceId) return null;
  const hasGit = Boolean(state?.branch || state?.commit);
  const branch = state?.branch || state?.commit?.slice(0, 8) || '';
  return (
    <div className="git-state">
      {hasGit ? (
        <span className="git-chip" title={branch}>
          <GitBranch size={12} aria-hidden="true" />
          <span>{branch}</span>
        </span>
      ) : (
        <span className="git-plain">本地目录</span>
      )}
      {state?.commit && !state.branch && <span className="git-badge">detached HEAD</span>}
      {job?.isolated && <b className="git-worktree">worktree</b>}
    </div>
  );
}

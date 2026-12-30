import React, { useEffect, useState } from 'react';
import { GitBranch } from 'lucide-react';
import { api } from '../client/api';
import { Approval, TraceViewContext } from '../components/RunBlocks';

const TRACE_CONTEXT = { engine: 'codex', defaultExpanded: false } as const;

export function CodexView({ job, blocks = [], children, perform }) {
  return (
    <TraceViewContext.Provider value={TRACE_CONTEXT}>
      <div className="engine-thread codex-thread">
        <div className="codex-stream">
          {children}
          <Approval job={job} blocks={blocks} perform={perform} engine="codex" />
        </div>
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
  if (!hasGit && !job?.isolated) return null;
  const branch = state?.branch || state?.commit?.slice(0, 8) || '';
  return (
    <div className="git-state">
      {hasGit && (
        <span className="git-chip" title={branch}>
          <GitBranch size={12} aria-hidden="true" />
          <span>{branch}</span>
        </span>
      )}
      {state?.commit && !state.branch && <span className="git-badge">detached HEAD</span>}
      {job?.isolated && <b className="git-worktree">worktree</b>}
    </div>
  );
}

import React from 'react';
import { Approval, TraceViewContext } from '../components/RunBlocks';

const TRACE_CONTEXT = { engine: 'antigravity', defaultExpanded: true } as const;

export function AntigravityView({ job, blocks = [], children, perform }) {
  return (
    <TraceViewContext.Provider value={TRACE_CONTEXT}>
      <div className="engine-thread agy-thread">
        {children}
        <Approval job={job} blocks={blocks} perform={perform} engine="antigravity" />
      </div>
    </TraceViewContext.Provider>
  );
}

import React from 'react';
import { Approval, TraceViewContext } from '../components/RunBlocks';

const TRACE_CONTEXT = { engine: 'codebuddy', defaultExpanded: false } as const;

export function CodeBuddyView({ job, blocks = [], children, perform }) {
  return (
    <TraceViewContext.Provider value={TRACE_CONTEXT}>
      <div className="engine-thread codebuddy-thread">
        {children}
        <Approval job={job} blocks={blocks} perform={perform} engine="codebuddy" />
      </div>
    </TraceViewContext.Provider>
  );
}

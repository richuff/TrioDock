import React from 'react';
import { Approval, TraceViewContext } from '../components/RunBlocks';

const TRACE_CONTEXT = { engine: 'deepseek', defaultExpanded: false } as const;

export function DeepSeekView({ job, blocks = [], children, perform }) {
  return (
    <TraceViewContext.Provider value={TRACE_CONTEXT}>
      <div className="engine-thread deepseek-thread">
        {children}
        <Approval job={job} blocks={blocks} perform={perform} engine="deepseek" />
      </div>
    </TraceViewContext.Provider>
  );
}

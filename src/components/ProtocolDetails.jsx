import React, { useState } from 'react';

import { useTimeline } from './useTimeline';
const labels = { message:'消息', summary:'推理摘要', tool:'工具', terminal:'终端', diff:'文件变更', artifact:'产物', approval:'审批', handoff:'接力', notice:'记录' };

function textFor(block) {
  if (block.kind === 'tool') return [JSON.stringify(block.input, null, 2), block.output?.text].filter(Boolean).join('\n');
  if (block.kind === 'diff') return block.patch?.text || [block.before, block.after].filter(value => value !== undefined).join('\n→\n') || block.path;
  if (block.kind === 'approval') return JSON.stringify(block.action, null, 2);
  if (block.kind === 'handoff') return block.engine + ' · ' + block.state;
  return block.content?.text || '';
}

function Replay({ sessionId, turnId }) {
  const {blocks,error}=useTimeline(sessionId,turnId);
  return <>{error && <p role="alert">{error}</p>}
    {blocks.map(block => <details className="detail-block" key={block.id}>
      <summary>{labels[block.kind]} · {block.name || block.path || block.format || block.state || (block.role === 'user' ? '用户' : block.role === 'assistant' ? '助手' : block.kind)}</summary>
      <pre>{textFor(block)}</pre></details>)}
    {!error && !blocks.length && <p className="muted">此任务尚无结构化记录。</p>}</>;
}

export function ProtocolDetails({ job }) {
  const [open, setOpen] = useState(false);
  return <details className="detail-block" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>工具、补丁与产物</summary>
    {open && <Replay sessionId={job.conversationId || job.id} turnId={job.id} />}
  </details>;
}

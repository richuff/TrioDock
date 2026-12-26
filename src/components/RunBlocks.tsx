import React, { createContext, lazy, Suspense, useContext } from 'react';
import {
  ArrowUpRight,
  Brain,
  Check,
  ChevronRight,
  FileDiff,
  ShieldAlert,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import { api } from '../client/api';
import { recalled, remember } from '../state/workbench';

const DiffViewer = lazy(() => import('./DiffViewer').then(m => ({ default: m.DiffViewer })));

export const TraceViewContext = createContext<{ engine?: string; defaultExpanded?: boolean }>({});

const isStep = (block: any) =>
  ['summary', 'tool', 'diff', 'terminal'].includes(block.kind) && block.stream !== 'pty' && !block.aggregate;

type StepMeta = {
  icon: React.ComponentType<{ size?: number; className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
  pill: string;
  tone: 'thinking' | 'created' | 'edited' | 'deleted' | 'ran' | 'tool';
  countKey: 'thinking' | 'created' | 'edited' | 'deleted' | 'ran' | 'tool';
};

function classifyStep(block: any): StepMeta {
  if (block.kind === 'summary') {
    return { icon: Brain, pill: 'Thinking', tone: 'thinking', countKey: 'thinking' };
  }
  if (block.kind === 'diff') {
    if (block.change === 'created') return { icon: FileDiff, pill: 'Created', tone: 'created', countKey: 'created' };
    if (block.change === 'removed') return { icon: FileDiff, pill: 'Deleted', tone: 'deleted', countKey: 'deleted' };
    if (block.change === 'renamed') return { icon: FileDiff, pill: 'Renamed', tone: 'edited', countKey: 'edited' };
    return { icon: FileDiff, pill: 'Edited', tone: 'edited', countKey: 'edited' };
  }
  if (block.kind === 'terminal' || block.name === 'commandExecution' || block.name === 'run_command') {
    return { icon: Terminal, pill: 'Ran', tone: 'ran', countKey: 'ran' };
  }
  return { icon: Wrench, pill: block.name || 'Tool', tone: 'tool', countKey: 'tool' };
}

function stepTarget(block: any): string {
  if (block.path) return String(block.path);
  if (block.input?.command) return String(block.input.command);
  if (block.input?.CommandLine) return String(block.input.CommandLine);
  if (block.input?.path) return String(block.input.path);
  if (block.kind === 'summary' && block.content?.text) {
    return String(block.content.text).trim().split(/\r?\n/)[0].slice(0, 96);
  }
  if (block.callId) return String(block.callId);
  return '';
}

const SUMMARY_PILLS: Array<{ key: StepMeta['countKey']; label: string }> = [
  { key: 'thinking', label: 'Thinking' },
  { key: 'created', label: 'Created' },
  { key: 'edited', label: 'Edited' },
  { key: 'deleted', label: 'Deleted' },
  { key: 'ran', label: 'Ran' },
  { key: 'tool', label: 'Tool' },
];

export function ExecutionTrace({
  blocks,
  started,
  finished,
  running,
  engine,
  defaultExpanded,
}: {
  blocks: any[];
  started?: string;
  finished?: string;
  running?: boolean;
  engine?: string;
  defaultExpanded?: boolean;
}) {
  const ctx = useContext(TraceViewContext);
  const resolvedEngine = engine ?? ctx.engine;
  const steps = blocks.filter(isStep);
  if (!steps.length) return null;

  const counts: Record<StepMeta['countKey'], number> = {
    thinking: 0,
    created: 0,
    edited: 0,
    deleted: 0,
    ran: 0,
    tool: 0,
  };
  for (const step of steps) {
    counts[classifyStep(step).countKey] += 1;
  }

  const seconds = !running && started && finished ? Math.floor((Date.parse(finished) - Date.parse(started)) / 1000) : 0;
  const duration = seconds > 0 ? `${Math.floor(seconds / 60) ? Math.floor(seconds / 60) + ' 分钟 ' : ''}${seconds % 60} 秒` : '';
  const traceKey = 'trace/' + (steps[0]?.turnId || steps[0]?.id || 'default');
  const saved = recalled(traceKey).open;
  const shouldAutoOpen = Boolean(defaultExpanded ?? (resolvedEngine === 'antigravity' && (running || ctx.defaultExpanded)));
  const isOpen = saved !== undefined ? Boolean(saved) : shouldAutoOpen;
  const activePills = SUMMARY_PILLS.filter(item => counts[item.key] > 0);
  const titleLabel = running
    ? '执行中'
    : resolvedEngine === 'antigravity'
      ? 'Agent 步骤'
      : '执行记录';

  return (
    <details
      className={'chat-execution' + (resolvedEngine ? ` trace-${resolvedEngine}` : '') + (running ? ' is-running' : '')}
      open={isOpen}
      onToggle={event => {
        const nextOpen = event.currentTarget.open;
        if (recalled(traceKey).open !== nextOpen) {
          remember(traceKey, { open: nextOpen });
        }
      }}
    >
      <summary>
        <span className="trace-summary-lead">
          {running && <i className="trace-live-dot" aria-hidden="true" />}
          <span className="trace-summary-title">{titleLabel}</span>
        </span>
        {activePills.length > 0 && (
          <span className="trace-summary-pills" aria-hidden="true">
            {activePills.map(item => (
              <span key={item.key} className={`trace-pill tone-${item.key}`}>
                {item.label} <b>{counts[item.key]}</b>
              </span>
            ))}
          </span>
        )}
        <span className="trace-summary-meta">{duration ? '用时 ' + duration : steps.length + ' 项'}</span>
        <ChevronRight size={14} className="trace-chevron" aria-hidden="true" />
      </summary>
      <RunBlocks blocks={steps} onArtifact={null} engine={resolvedEngine} />
    </details>
  );
}

export function RunBlocks({
  blocks,
  onArtifact,
  engine,
}: {
  blocks: any[];
  onArtifact?: ((id: string) => void) | null;
  engine?: string;
}) {
  const ctx = useContext(TraceViewContext);
  const resolvedEngine = engine ?? ctx.engine;
  const visible = blocks.filter(block => isStep(block) || (block.kind === 'artifact' && onArtifact));
  if (!visible.length) return null;

  return (
    <div className={'run-blocks' + (resolvedEngine ? ` engine-${resolvedEngine}` : '')}>
      {visible.map(block => {
        if (block.kind === 'artifact' && onArtifact) {
          return (
            <button type="button" className="artifact-link" key={block.id} onClick={() => onArtifact(block.id)}>
              <span>打开 {block.format.toUpperCase()} 产物</span>
              <span className="artifact-link-meta">v{block.version} <ArrowUpRight size={13} aria-hidden="true" /></span>
            </button>
          );
        }

        const meta = classifyStep(block);
        const Icon = meta.icon;
        const target = stepTarget(block);
        const bodyText = block.kind === 'tool'
          ? [block.input ? JSON.stringify(block.input, null, 2) : '', block.output?.text].filter(Boolean).join('\n')
          : block.content?.text;

        return (
          <details
            key={block.id}
            className={`run-block ${block.kind} tone-${meta.tone}`}
            open={Boolean(recalled('fold/' + block.id).open)}
            onToggle={event => remember('fold/' + block.id, { open: event.currentTarget.open })}
          >
            <summary>
              <span className={`run-block-icon tone-${meta.tone}`} aria-hidden="true">
                <Icon size={13} />
              </span>
              <strong className={`run-block-pill tone-${meta.tone}`}>{meta.pill}</strong>
              {target && <span className="run-block-target" title={target}>{target}</span>}
              <ChevronRight size={13} className="run-block-chevron" aria-hidden="true" />
            </summary>
            <div className="run-block-body">
              {block.kind === 'diff' ? (
                <Suspense fallback={<pre>{block.patch?.text}</pre>}>
                  <DiffViewer block={block} />
                </Suspense>
              ) : (
                <pre>{bodyText}</pre>
              )}
            </div>
          </details>
        );
      })}
    </div>
  );
}

export function Approval({
  job,
  perform,
  blocks = [],
  engine,
}: {
  job: any;
  perform: any;
  blocks?: any[];
  engine?: string;
}) {
  const ctx = useContext(TraceViewContext);
  const resolvedEngine = engine ?? ctx.engine;
  const a = job?.approval;
  if (!a) return null;

  const isFileChange = Boolean(a.method?.includes('fileChange'));
  const diff = blocks.filter(b => b.kind === 'diff' && a.itemId && b.id.includes('/' + a.itemId + ':'));
  const detail = a.command || a.reason || a.grantRoot || a.cwd;

  return (
    <section
      className={'inline-approval' + (resolvedEngine ? ` approval-${resolvedEngine}` : '')}
      role="region"
      aria-label={isFileChange ? '审批文件变更' : '审批工具操作'}
    >
      <header className="approval-header">
        <span className="approval-icon" aria-hidden="true">
          {isFileChange ? <FileDiff size={15} /> : <ShieldAlert size={15} />}
        </span>
        <div className="approval-heading">
          <strong>{isFileChange ? '审批文件变更' : '审批工具操作'}</strong>
          <small>{resolvedEngine === 'antigravity' ? 'Antigravity Review · 等待你的确认' : '执行操作需要你确认'}</small>
        </div>
      </header>
      {detail && <pre className="approval-command">{detail}</pre>}
      {diff.length > 0 && <RunBlocks blocks={diff} onArtifact={null} engine={resolvedEngine} />}
      <div className="approval-actions">
        <button
          type="button"
          className="approval-btn secondary"
          onClick={() => perform(() => api.approve(job.id, false, a.requestId))}
        >
          <X size={13} aria-hidden="true" />
          拒绝
        </button>
        <button
          type="button"
          className="approval-btn primary"
          onClick={() => perform(() => api.approve(job.id, true, a.requestId))}
        >
          <Check size={13} aria-hidden="true" />
          仅允许本次
        </button>
      </div>
    </section>
  );
}

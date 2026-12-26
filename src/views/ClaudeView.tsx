import React, { useCallback, useEffect, useRef } from 'react';
import { ArtifactPanel } from '../components/ArtifactPanel';
import { Approval, TraceViewContext } from '../components/RunBlocks';

const DEFAULT_PANEL_WIDTH = 440;
const MIN_PANEL_WIDTH = 320;
const MAX_PANEL_RATIO = 0.58;

export function ClaudeView({ job, blocks = [], perform, artifactBlocks = [], view = {}, change, defaultPanelWidth, onCommitPanelWidth, children }) {
  const splitRef = useRef<HTMLDivElement>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { dragCleanupRef.current?.(); }, []);
  const artifacts = artifactBlocks.filter(b => b.kind === 'artifact');
  const selected = artifacts.find(b => b.id === view.artifact);
  const rawWidth = view.panelWidth || defaultPanelWidth || DEFAULT_PANEL_WIDTH;

  const handleDividerPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragCleanupRef.current?.();
    const container = splitRef.current;
    const startX = event.clientX;
    const containerWidth = container?.getBoundingClientRect().width || window.innerWidth;
    const maxWidth = Math.max(MIN_PANEL_WIDTH, Math.floor(containerWidth * MAX_PANEL_RATIO));
    const startWidth = Math.min(maxWidth, Math.max(MIN_PANEL_WIDTH, rawWidth));
    let latestWidth = startWidth;
    document.body.classList.add('resizing');

    const onMove = (moveEvent: PointerEvent) => {
      const next = Math.round(Math.min(maxWidth, Math.max(MIN_PANEL_WIDTH, startWidth + (startX - moveEvent.clientX))));
      latestWidth = next;
      change({ panelWidth: next });
    };

    const cleanup = () => {
      document.body.classList.remove('resizing');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      dragCleanupRef.current = null;
    };

    const onUp = () => {
      cleanup();
      onCommitPanelWidth?.(latestWidth);
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, [change, onCommitPanelWidth, rawWidth]);

  return (
    <TraceViewContext.Provider value={{ engine: 'claude', defaultExpanded: false }}>
      <div
        ref={splitRef}
        className={'engine-split claude-split' + (selected ? ' with-panel' : '')}
        style={selected ? ({ '--artifact-width': `${Math.max(MIN_PANEL_WIDTH, rawWidth)}px` } as React.CSSProperties) : undefined}
      >
        <div className="engine-thread claude-thread">
          {children}
          <Approval job={job} blocks={blocks} perform={perform} engine="claude" />
        </div>
        {selected && (
          <div className="claude-artifact-slot">
            <div
              className="claude-artifact-resizer"
              onPointerDown={handleDividerPointerDown}
              role="separator"
              aria-orientation="vertical"
              aria-label="调整产物面板宽度"
              title="拖拽调整产物面板宽度"
            />
            <ArtifactPanel
              items={artifacts}
              selected={selected.id}
              select={artifact => change({ artifact })}
              close={() => change({ artifact: null })}
              width={Math.max(MIN_PANEL_WIDTH, rawWidth)}
              setWidth={panelWidth => change({ panelWidth: Math.max(MIN_PANEL_WIDTH, panelWidth) })}
            />
          </div>
        )}
      </div>
    </TraceViewContext.Provider>
  );
}

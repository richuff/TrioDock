import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const MODAL_SELECTOR = 'dialog[open], .quick-switcher-backdrop, .dsh-modal-backdrop, .pt-modal-backdrop';
const EXCLUDED_SELECTOR = 'input, textarea, select, [contenteditable="true"], .chat-message-actions, .selection-toolbar, .transcript-find-bar';

function getElementNode(node) {
  if (!node) return null;
  return node.nodeType === 1 ? node : node.parentElement;
}

function getValidSelection(root) {
  if (!root || typeof window === 'undefined') return null;
  if (document.querySelector(MODAL_SELECTOR)) return null;
  const active = document.activeElement;
  if (active && active.matches?.('input, textarea, [contenteditable="true"]')) return null;

  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const text = sel.toString().trim();
  if (!text) return null;

  const range = sel.getRangeAt(0);
  const startEl = getElementNode(range.startContainer);
  const endEl = getElementNode(range.endContainer);
  if (!startEl || !endEl) return null;
  if (!root.contains(startEl) || !root.contains(endEl)) return null;
  if (startEl.closest?.(EXCLUDED_SELECTOR) || endEl.closest?.(EXCLUDED_SELECTOR)) return null;
  if (!startEl.closest?.('.chat-message') && !endEl.closest?.('.chat-message')) return null;

  const rootRect = root.getBoundingClientRect();
  const rawRects = Array.from(range.getClientRects()).filter(r => r.width > 0.5 && r.height > 0.5);
  const fallback = range.getBoundingClientRect();
  const rects = rawRects.length ? rawRects : (fallback.width > 0.5 || fallback.height > 0.5 ? [fallback] : []);
  if (!rects.length) return null;

  let minTop = Infinity;
  let maxBottom = -Infinity;
  for (const r of rects) {
    if (r.top < minTop) minTop = r.top;
    if (r.bottom > maxBottom) maxBottom = r.bottom;
  }

  // Hide when the selected text has scrolled completely outside the chat viewport
  if (maxBottom < rootRect.top + 4 || minTop > rootRect.bottom - 4) return null;

  const bottomLineRects = rects.filter(r => Math.abs(r.bottom - maxBottom) <= 6);
  let lineLeft = Infinity;
  let lineRight = -Infinity;
  for (const r of (bottomLineRects.length ? bottomLineRects : rects)) {
    if (r.left < lineLeft) lineLeft = r.left;
    if (r.right > lineRight) lineRight = r.right;
  }

  return {
    text,
    anchorX: (lineLeft + lineRight) / 2,
    minTop: Math.max(minTop, rootRect.top),
    maxBottom: Math.min(maxBottom, rootRect.bottom),
    rootLeft: Math.max(12, rootRect.left),
    rootRight: Math.min(window.innerWidth - 12, rootRect.right),
  };
}

function clampPosition(info, width = 246, height = 38) {
  const isTouch = typeof window !== 'undefined'
    && (window.matchMedia?.('(pointer: coarse)')?.matches || window.innerWidth <= 768);
  const half = Math.ceil(width / 2);
  const minX = info.rootLeft + half;
  const maxX = info.rootRight - half;
  const left = minX <= maxX
    ? Math.min(Math.max(info.anchorX, minX), maxX)
    : Math.min(Math.max(info.anchorX, half + 8), Math.max(half + 8, window.innerWidth - half - 8));

  const bottomSafe = isTouch ? 72 : 10;
  const gap = isTouch ? 18 : 8;
  const belowTop = info.maxBottom + gap;
  const aboveTop = info.minTop - height - gap;
  const fitsBelow = belowTop + height <= window.innerHeight - bottomSafe;
  if (isTouch) {
    // Keep clear of Android/iOS native copy toolbar that appears above selected text.
    const top = fitsBelow
      ? belowTop
      : Math.max(12, Math.min(window.innerHeight - bottomSafe - height, info.maxBottom + 12));
    return { left: Math.round(left), top: Math.round(top), placement: 'bottom' };
  }
  const top = fitsBelow ? belowTop : Math.max(8, aboveTop);
  const placement = fitsBelow ? 'bottom' : 'top';
  return { left: Math.round(left), top: Math.round(top), placement };
}

export function SelectionToolbar({ containerRef, onQuote, onSideQuestion, disabled = false }) {
  const [state, setState] = useState(null);
  const toolbarRef = useRef(null);
  const draggingRef = useRef(false);
  const rafRef = useRef(0);
  const callbacksRef = useRef({ onQuote, onSideQuestion, disabled });
  callbacksRef.current = { onQuote, onSideQuestion, disabled };

  const hide = useCallback(() => setState(prev => (prev ? null : prev)), []);

  const sync = useCallback(() => {
    rafRef.current = 0;
    if (callbacksRef.current.disabled) {
      hide();
      return;
    }
    const info = getValidSelection(containerRef.current);
    if (!info) {
      hide();
      return;
    }
    const width = toolbarRef.current?.offsetWidth || 246;
    const height = toolbarRef.current?.offsetHeight || 38;
    const pos = clampPosition(info, width, height);
    setState(prev => {
      if (
        prev
        && prev.text === info.text
        && prev.left === pos.left
        && prev.top === pos.top
        && prev.placement === pos.placement
      ) {
        return prev;
      }
      return { text: info.text, ...pos, info };
    });
  }, [containerRef, hide]);

  const scheduleSync = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(sync);
  }, [sync]);

  useLayoutEffect(() => {
    if (!state || !toolbarRef.current || !state.info) return;
    const width = toolbarRef.current.offsetWidth;
    const height = toolbarRef.current.offsetHeight;
    if (!width || !height) return;
    const pos = clampPosition(state.info, width, height);
    if (pos.left !== state.left || pos.top !== state.top || pos.placement !== state.placement) {
      setState(prev => (prev ? { ...prev, ...pos } : prev));
    }
  }, [state?.text, state?.info]);

  const runAction = useCallback((kind, explicitText) => {
    const text = explicitText || state?.text || '';
    if (!text) return;
    try { window.getSelection()?.removeAllRanges(); } catch {}
    hide();
    if (kind === 'quote') callbacksRef.current.onQuote?.(text);
    else if (kind === 'side') callbacksRef.current.onSideQuestion?.(text);
  }, [state?.text, hide]);

  useEffect(() => {
    const onMouseDown = event => {
      if (event.target?.closest?.('.selection-toolbar')) return;
      draggingRef.current = true;
      hide();
    };
    const onMouseUp = () => {
      draggingRef.current = false;
      scheduleSync();
    };
    const onSelectionChange = () => {
      if (!draggingRef.current) scheduleSync();
    };
    const onKeyUp = () => {
      if (!draggingRef.current) scheduleSync();
    };
    const onScroll = () => {
      if (!draggingRef.current) scheduleSync();
    };
    const onResize = () => scheduleSync();
    const onKeyDown = event => {
      if (event.isComposing || callbacksRef.current.disabled) return;
      if (event.key === 'Escape') {
        hide();
        return;
      }
      const mod = event.ctrlKey || event.metaKey;
      if (!mod || event.altKey || event.shiftKey) return;
      const lower = event.key.toLowerCase();
      if (lower !== 'l' && lower !== 'e') return;
      const info = getValidSelection(containerRef.current);
      if (!info) return;
      event.preventDefault();
      event.stopPropagation();
      try { window.getSelection()?.removeAllRanges(); } catch {}
      hide();
      if (lower === 'l') callbacksRef.current.onQuote?.(info.text);
      else callbacksRef.current.onSideQuestion?.(info.text);
    };

    document.addEventListener('mousedown', onMouseDown, true);
    document.addEventListener('mouseup', onMouseUp, true);
    document.addEventListener('touchend', onMouseUp, { capture: true, passive: true });
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('keyup', onKeyUp, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      document.removeEventListener('mousedown', onMouseDown, true);
      document.removeEventListener('mouseup', onMouseUp, true);
      document.removeEventListener('touchend', onMouseUp, true);
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('keyup', onKeyUp, true);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [containerRef, hide, scheduleSync]);

  if (!state || disabled) return null;
  const portalHost = typeof document !== 'undefined'
    ? (document.querySelector('.app-shell') || document.body)
    : null;
  if (!portalHost) return null;

  return createPortal(
    <div
      ref={toolbarRef}
      className={`selection-toolbar is-${state.placement}`}
      role="toolbar"
      aria-label="选中文本操作"
      style={{ left: `${state.left}px`, top: `${state.top}px` }}
      onMouseDown={e => e.preventDefault()}
      onPointerDown={e => e.preventDefault()}
    >
      <button
        type="button"
        className="selection-toolbar-btn"
        title="引用选中内容到当前输入框 (Ctrl+L)"
        onClick={() => runAction('quote')}
      >
        <span>引用</span>
        <kbd>Ctrl+L</kbd>
      </button>
      <span className="selection-toolbar-sep" aria-hidden="true" />
      <button
        type="button"
        className="selection-toolbar-btn"
        title="用选中内容新建同引擎侧问对话 (Ctrl+E)"
        onClick={() => runAction('side')}
      >
        <span>侧问</span>
        <kbd>Ctrl+E</kbd>
      </button>
    </div>,
    portalHost,
  );
}

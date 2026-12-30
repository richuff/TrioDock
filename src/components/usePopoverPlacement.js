import { useLayoutEffect, useState } from 'react';

const MARGIN = 12;
const GAP = 8;
const CSS_MIN_WIDTH = 210;

export function isTouchViewport() {
  if (typeof window === 'undefined') return false;
  if (window.innerWidth <= 768) return true;
  try {
    return Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
  } catch {
    return false;
  }
}

export function measureClipBounds(anchor, { margin = MARGIN, inset = 8 } = {}) {
  const vw = document.documentElement.clientWidth || window.innerWidth || 0;
  const vh = document.documentElement.clientHeight || window.innerHeight || 0;
  let bounds = { left: margin, right: vw - margin, top: margin, bottom: vh - margin };
  if (!anchor || typeof window.getComputedStyle !== 'function') return bounds;
  let node = anchor.parentElement;
  while (node && node !== document.body && node !== document.documentElement) {
    const s = getComputedStyle(node);
    const clipsX = s.overflowX !== 'visible';
    const clipsY = s.overflowY !== 'visible';
    if (clipsX || clipsY) {
      const r = node.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        if (clipsX) {
          bounds.left = Math.max(bounds.left, r.left + inset);
          bounds.right = Math.min(bounds.right, r.right - inset);
        }
        if (clipsY) {
          bounds.top = Math.max(bounds.top, r.top + inset);
          bounds.bottom = Math.min(bounds.bottom, r.bottom - inset);
        }
      }
    }
    node = node.parentElement;
  }
  return bounds;
}

/**
 * Dynamically positions a composer popover relative to its anchor wrapper:
 * flips between top/bottom based on available space, clamps maxHeight without
 * overflowing the clipping container, and shifts horizontally via a CSS variable
 * (`--popover-shift-x`) so entry animations and the final offset compose cleanly.
 */
export function usePopoverPlacement(anchorRef, popoverRef, { align = 'left', maxHeightCap = 380, maxWidthCap = 360 } = {}) {
  const [style, setStyle] = useState(null);
  const [placement, setPlacement] = useState('top');

  useLayoutEffect(() => {
    const compute = () => {
      const pop = popoverRef.current;
      const anchor = anchorRef?.current || pop?.parentElement;
      if (!anchor || !pop) return;
      const r = anchor.getBoundingClientRect();
      const b = measureClipBounds(anchor);
      const availBelow = Math.max(0, b.bottom - r.bottom - GAP);
      const availAbove = Math.max(0, r.top - b.top - GAP);
      // Prefer opening downward when below has >= 220px or more room than above.
      const placeBottom = availBelow >= 220 || availBelow >= availAbove;
      const rawMaxH = placeBottom ? availBelow : availAbove;
      const minUsableH = Math.min(maxHeightCap, 140);
      const maxHeight = Math.max(minUsableH, Math.round(Math.min(maxHeightCap, rawMaxH)));
      const availW = Math.max(0, b.right - b.left);
      const maxWidth = Math.max(0, Math.round(Math.min(maxWidthCap, availW)));
      // Temporarily apply the new maxWidth so widening the viewport isn't clamped by the stale inline style.
      const prevMaxW = pop.style.maxWidth;
      pop.style.maxWidth = `${maxWidth}px`;
      const measuredWidth = pop.offsetWidth;
      pop.style.maxWidth = prevMaxW;
      const width = Math.min(maxWidth, measuredWidth || maxWidth);

      const naturalLeft = align === 'right' ? r.right - width : r.left;
      const maxLeft = Math.max(b.left, b.right - width);
      const clampedLeft = Math.min(Math.max(naturalLeft, b.left), maxLeft);
      const shiftX = Math.round(clampedLeft - naturalLeft);

      const nextPlacement = placeBottom ? 'bottom' : 'top';
      const nextStyle = {
        maxHeight: `${maxHeight}px`,
        maxWidth: `${maxWidth}px`,
        minWidth: `${Math.min(CSS_MIN_WIDTH, maxWidth)}px`,
        transformOrigin: `${placeBottom ? 'top' : 'bottom'} ${align === 'right' ? 'right' : 'left'}`,
        '--popover-shift-x': `${shiftX}px`,
      };
      setPlacement(nextPlacement);
      setStyle(prev => (prev && JSON.stringify(prev) === JSON.stringify(nextStyle) ? prev : nextStyle));
    };

    compute();
    window.addEventListener('resize', compute);
    window.addEventListener('scroll', compute, true);
    let ro;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(compute);
      const anchor = anchorRef?.current || popoverRef.current?.parentElement;
      if (anchor) ro.observe(anchor);
      if (popoverRef.current) ro.observe(popoverRef.current);
      const body = anchor?.closest?.('.agent-workspace-body, .conversation-content');
      if (body) ro.observe(body);
    }
    return () => {
      window.removeEventListener('resize', compute);
      window.removeEventListener('scroll', compute, true);
      ro?.disconnect();
    };
  }, [anchorRef, popoverRef, align, maxHeightCap, maxWidthCap]);

  return { style, placement };
}

import { useLayoutEffect, useState } from 'react';

const MARGIN = 12;
const GAP = 8;
const MIN_HEIGHT = 140;

function measureClipBounds(anchor) {
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = document.documentElement.clientHeight || window.innerHeight;
  let bounds = { left: MARGIN, right: vw - MARGIN, top: MARGIN, bottom: vh - MARGIN };
  let node = anchor?.parentElement;
  while (node && node !== document.body && node !== document.documentElement) {
    const s = getComputedStyle(node);
    const clipsX = s.overflowX !== 'visible';
    const clipsY = s.overflowY !== 'visible';
    if (clipsX || clipsY) {
      const r = node.getBoundingClientRect();
      if (clipsX) {
        bounds.left = Math.max(bounds.left, r.left + 8);
        bounds.right = Math.min(bounds.right, r.right - 8);
      }
      if (clipsY) {
        bounds.top = Math.max(bounds.top, r.top + 8);
        bounds.bottom = Math.min(bounds.bottom, r.bottom - 8);
      }
    }
    node = node.parentElement;
  }
  return bounds;
}

/**
 * Dynamically positions a composer popover relative to its anchor wrapper:
 * flips between top/bottom based on available space, clamps maxHeight (min 140px),
 * and shifts horizontally when near viewport/container edges.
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
      const maxHeight = Math.round(Math.min(maxHeightCap, Math.max(MIN_HEIGHT, rawMaxH)));
      const availW = Math.max(0, b.right - b.left);
      const width = Math.round(Math.min(maxWidthCap, availW));

      let shiftX = 0;
      if (align === 'right') {
        const expectedLeft = r.right - width;
        if (expectedLeft < b.left) shiftX = Math.round(b.left - expectedLeft);
      } else {
        const expectedRight = r.left + width;
        if (expectedRight > b.right) shiftX = Math.round(b.right - expectedRight);
      }

      setPlacement(placeBottom ? 'bottom' : 'top');
      setStyle({
        maxHeight: `${maxHeight}px`,
        maxWidth: `${width}px`,
        transform: shiftX ? `translateX(${shiftX}px)` : undefined,
      });
    };

    compute();
    window.addEventListener('resize', compute);
    window.addEventListener('scroll', compute, true);
    let ro;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(compute);
      const anchor = anchorRef?.current || popoverRef.current?.parentElement;
      if (anchor) ro.observe(anchor);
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

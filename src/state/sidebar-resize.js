export const LEFT_SIDEBAR_BOUNDS = {
  defaultWidth: 248,
  minWidth: 184,
  collapseThreshold: 128,
  maxWidth: 460,
};

export const RIGHT_SIDEBAR_BOUNDS = {
  defaultWidth: 380,
  minWidth: 260,
  collapseThreshold: 170,
  maxWidth: 1000,
};

export function clampSidebarWidth(value, bounds, viewportMax = bounds.maxWidth) {
  const num = Number(value);
  if (!Number.isFinite(num)) return bounds.defaultWidth;
  const upper = Math.max(bounds.minWidth, Math.min(bounds.maxWidth, viewportMax));
  return Math.round(Math.max(bounds.minWidth, Math.min(upper, num)));
}

/**
 * Resolves live width and collapse intent during a horizontal drag gesture.
 * - >= minWidth: normal resize clamped to [minWidth, upper]
 * - (collapseThreshold, minWidth): pre-collapse visual shrink zone (collapsing=true, shouldCollapse=false)
 * - <= collapseThreshold: crosses threshold and triggers auto-collapse (shouldCollapse=true)
 */
export function resolveSidebarDrag(rawWidth, bounds, viewportMax = bounds.maxWidth) {
  const upper = Math.max(bounds.minWidth, Math.min(bounds.maxWidth, viewportMax));
  if (rawWidth <= bounds.collapseThreshold) {
    return {
      width: bounds.collapseThreshold,
      collapsing: true,
      shouldCollapse: true,
    };
  }
  if (rawWidth < bounds.minWidth) {
    return {
      width: Math.round(rawWidth),
      collapsing: true,
      shouldCollapse: false,
    };
  }
  return {
    width: Math.round(Math.min(upper, rawWidth)),
    collapsing: false,
    shouldCollapse: false,
  };
}

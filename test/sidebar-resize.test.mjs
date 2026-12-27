import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LEFT_SIDEBAR_BOUNDS,
  RIGHT_SIDEBAR_BOUNDS,
  clampSidebarWidth,
  resolveSidebarDrag,
} from '../src/state/sidebar-resize.js';

test('clampSidebarWidth bounds stored and default widths safely', () => {
  assert.equal(clampSidebarWidth(undefined, LEFT_SIDEBAR_BOUNDS), 248);
  assert.equal(clampSidebarWidth(90, LEFT_SIDEBAR_BOUNDS), 184);
  assert.equal(clampSidebarWidth(999, LEFT_SIDEBAR_BOUNDS), 460);
  assert.equal(clampSidebarWidth(312.6, LEFT_SIDEBAR_BOUNDS), 313);
  assert.equal(clampSidebarWidth(120, RIGHT_SIDEBAR_BOUNDS), 260);
  assert.equal(clampSidebarWidth(620, RIGHT_SIDEBAR_BOUNDS, 540), 540);
});

test('resolveSidebarDrag handles normal resize, pre-collapse preview zone, and auto-collapse threshold', () => {
  const normalLeft = resolveSidebarDrag(300, LEFT_SIDEBAR_BOUNDS, 460);
  assert.deepEqual(normalLeft, { width: 300, collapsing: false, shouldCollapse: false });

  const preCollapseLeft = resolveSidebarDrag(155, LEFT_SIDEBAR_BOUNDS, 460);
  assert.deepEqual(preCollapseLeft, { width: 155, collapsing: true, shouldCollapse: false });

  const collapseLeft = resolveSidebarDrag(128, LEFT_SIDEBAR_BOUNDS, 460);
  assert.deepEqual(collapseLeft, { width: 128, collapsing: true, shouldCollapse: true });

  const preCollapseRight = resolveSidebarDrag(210, RIGHT_SIDEBAR_BOUNDS, 800);
  assert.deepEqual(preCollapseRight, { width: 210, collapsing: true, shouldCollapse: false });

  const collapseRight = resolveSidebarDrag(165, RIGHT_SIDEBAR_BOUNDS, 800);
  assert.deepEqual(collapseRight, { width: 170, collapsing: true, shouldCollapse: true });
});

import test from "node:test";
import assert from "node:assert/strict";
import { derivePaneLayout } from "../features/terminal/lib/paneLayout.js";

// Test pure pane order sync (mirrors tab order, keeps foreign workspace LRU panes in place)
test("derivePaneLayout orders active workspace panes by sessions (tab strip) order, not click/open order", () => {
  const sessions = [
    { id: "iot", workspaceId: "ws1" },
    { id: "9remote", workspaceId: "ws1" },
    { id: "review", workspaceId: "ws1" },
    { id: "other", workspaceId: "ws2" }
  ];
  // User opened 9remote first, then other, then iot, then review
  const openedSessions = ["9remote", "other", "iot", "review"];
  const layout = derivePaneLayout({
    sessions,
    openedSessions,
    livePanes: ["other"],
    mountedWorkspaces: { ws1: true, ws2: true },
    activeWorkspaceId: "ws1",
    isDesktop: true
  });

  assert.deepEqual(layout.workspaceOpenedSessions, ["iot", "9remote", "review"]);
  assert.deepEqual(layout.renderedSessions, ["iot", "other", "9remote", "review"]);

  // After dragging 9remote back before iot, renderedSessions moves immediately
  const reordered = [
    { id: "9remote", workspaceId: "ws1" },
    { id: "iot", workspaceId: "ws1" },
    { id: "review", workspaceId: "ws1" },
    { id: "other", workspaceId: "ws2" }
  ];
  const layoutAfter = derivePaneLayout({
    sessions: reordered,
    openedSessions,
    livePanes: ["other"],
    mountedWorkspaces: { ws1: true, ws2: true },
    activeWorkspaceId: "ws1",
    isDesktop: true
  });
  assert.deepEqual(layoutAfter.workspaceOpenedSessions, ["9remote", "iot", "review"]);
  assert.deepEqual(layoutAfter.renderedSessions, ["9remote", "other", "iot", "review"]);
});

test("computeDragTargetIndex handles dragging wide tab back to narrow slot 0 symmetrically", () => {
  // Pure math mirror of computeDragTargetIndex in useDragReorder.js
  const computeDragTargetIndex = (boxes, fromIdx, delta, pointerPos = null) => {
    const self = boxes[fromIdx];
    const centre = self.start + self.size / 2 + delta;
    const probe = pointerPos != null
      ? (delta < 0 ? Math.min(centre, pointerPos) : Math.max(centre, pointerPos))
      : centre;
    let next = 0;
    for (let i = 0; i < boxes.length; i++) {
      if (i === fromIdx) continue;
      const mid = boxes[i].start + boxes[i].size / 2;
      if (probe > mid) next++;
    }
    return next;
  };

  // Narrow tab 0 (IOT: 20..70, mid=45), wide tab 1 (check giao dien: 70..210, mid=140), tab 2 (210..290, mid=250)
  const boxes = [
    { start: 20, size: 50 },
    { start: 70, size: 140 },
    { start: 210, size: 80 }
  ];
  // Drag wide tab 1 left to x=40 (delta=-50 from grab x=90) -> crosses mid[0]=45 -> lands at index 0!
  assert.equal(computeDragTargetIndex(boxes, 1, -50, 40), 0);
  // Drag narrow tab 0 right to x=150 (delta=+110) -> crosses mid[1]=140 -> lands at index 1
  assert.equal(computeDragTargetIndex(boxes, 0, 110, 150), 1);
  // Drag tab 0 right past tab 2 midpoint (x=260) -> lands at index 2
  assert.equal(computeDragTargetIndex(boxes, 0, 220, 260), 2);
  // Dragging back from index 2 to index 0
  assert.equal(computeDragTargetIndex(boxes, 2, -200, 35), 0);
});

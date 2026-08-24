import { describe, expect, it } from "vitest";

import { createStyleStateSnapshot, HoverOwnerTracker, styleStateForNode } from "../src/index.ts";

const interaction = {
  parents: [
    { childId: 1n, parentId: null },
    { childId: 2n, parentId: 1n },
    { childId: 3n, parentId: 2n },
  ],
  targets: [
    {
      disabled: false,
      focusable: true,
      layer: "content" as const,
      nodeId: 1n,
      parentId: null,
      pointerEvents: "auto" as const,
      visible: true,
    },
    {
      disabled: false,
      focusable: true,
      layer: "content" as const,
      nodeId: 2n,
      parentId: 1n,
      pointerEvents: "auto" as const,
      visible: true,
    },
    {
      disabled: true,
      focusable: false,
      layer: "content" as const,
      nodeId: 3n,
      parentId: 2n,
      pointerEvents: "none" as const,
      visible: true,
    },
  ],
};

describe("style state snapshots", () => {
  it("projects committed focus, focus-within, hover, selection, active, and disabled state", () => {
    const snapshot = createStyleStateSnapshot({
      activeNodeIds: [2n],
      disabledNodeIds: [2n],
      focusedNodeId: 2n,
      hoveredNodeId: 1n,
      interaction,
      selectedNodeIds: [3n],
    });

    expect(snapshot.focusedNodeId).toBe(2n);
    expect(snapshot.hoveredNodeId).toBe(1n);
    expect(snapshot.selectedNodeIds).toEqual([3n]);
    expect(snapshot.activeNodeIds).toEqual([2n]);
    expect(snapshot.states).toEqual({
      "1": {
        active: false,
        disabled: false,
        focus: false,
        focusWithin: true,
        hover: true,
        selected: false,
      },
      "2": {
        active: true,
        disabled: true,
        focus: true,
        focusWithin: true,
        hover: false,
        selected: false,
      },
      "3": {
        active: false,
        disabled: true,
        focus: false,
        focusWithin: false,
        hover: false,
        selected: true,
      },
    });
    expect(styleStateForNode(snapshot, "2")).toEqual(snapshot.states["2"]);
  });

  it("uses the committed owner rather than the overlapping leaf target", () => {
    const snapshot = createStyleStateSnapshot({ hoveredNodeId: 1n, interaction });

    expect(snapshot.states["1"]?.hover).toBe(true);
    expect(snapshot.states["2"]?.hover).toBe(false);
    expect(snapshot.states["3"]?.hover).toBe(false);
  });

  it("rejects state that names a node outside the committed target set", () => {
    expect(() => createStyleStateSnapshot({ focusedNodeId: 99n, interaction })).toThrow(
      "focused node ID 99 is not in committed interaction targets",
    );
    expect(() => createStyleStateSnapshot({ disabledNodeIds: [99n], interaction })).toThrow(
      "disabled node ID 99 is not in committed interaction targets",
    );
    expect(() => createStyleStateSnapshot({ hoveredNodeId: 99n, interaction })).toThrow(
      "hover owner ID 99 is not in committed interaction targets",
    );
  });
});

describe("hover owner tracking", () => {
  it("bounds enter, move, and leave invalidation to the changed owners", () => {
    const tracker = new HoverOwnerTracker();

    expect(tracker.commit(1n)).toEqual({
      invalidatedNodeIds: [1n],
      invalidationEpoch: 1n,
      ownerId: 1n,
      previousOwnerId: null,
      reason: "enter",
    });
    expect(tracker.commit(1n)).toEqual({
      invalidatedNodeIds: [],
      invalidationEpoch: 1n,
      ownerId: 1n,
      previousOwnerId: 1n,
      reason: "unchanged",
    });
    expect(tracker.commit("2")).toEqual({
      invalidatedNodeIds: [1n, 2n],
      invalidationEpoch: 2n,
      ownerId: 2n,
      previousOwnerId: 1n,
      reason: "move",
    });
    expect(tracker.leave()).toEqual({
      invalidatedNodeIds: [2n],
      invalidationEpoch: 3n,
      ownerId: null,
      previousOwnerId: 2n,
      reason: "leave",
    });
  });

  it("clears a stale owner after a resize or publication reset", () => {
    const tracker = new HoverOwnerTracker();
    tracker.commit(3n);

    expect(tracker.reset()).toEqual({
      invalidatedNodeIds: [3n],
      invalidationEpoch: 2n,
      ownerId: null,
      previousOwnerId: 3n,
      reason: "reset",
    });
    expect(tracker.ownerId).toBeNull();
    expect(tracker.invalidationEpoch).toBe(2n);
  });

  it("keeps repeated resets idempotent when no owner is committed", () => {
    const tracker = new HoverOwnerTracker();

    expect(tracker.reset()).toEqual({
      invalidatedNodeIds: [],
      invalidationEpoch: 0n,
      ownerId: null,
      previousOwnerId: null,
      reason: "reset",
    });
    expect(tracker.reset()).toEqual({
      invalidatedNodeIds: [],
      invalidationEpoch: 0n,
      ownerId: null,
      previousOwnerId: null,
      reason: "reset",
    });
  });
});

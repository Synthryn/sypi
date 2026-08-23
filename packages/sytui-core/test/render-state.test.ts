import { describe, expect, it } from "vitest";

import { createStyleStateSnapshot, styleStateForNode } from "../src/index.ts";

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
  it("projects committed focus, focus-within, selection, active, and disabled state", () => {
    const snapshot = createStyleStateSnapshot({
      activeNodeIds: [2n],
      disabledNodeIds: [2n],
      focusedNodeId: 2n,
      interaction,
      selectedNodeIds: [3n],
    });

    expect(snapshot.focusedNodeId).toBe(2n);
    expect(snapshot.selectedNodeIds).toEqual([3n]);
    expect(snapshot.activeNodeIds).toEqual([2n]);
    expect(snapshot.states).toEqual({
      "1": { active: false, disabled: false, focus: false, focusWithin: true, selected: false },
      "2": { active: true, disabled: true, focus: true, focusWithin: true, selected: false },
      "3": { active: false, disabled: true, focus: false, focusWithin: false, selected: true },
    });
    expect(styleStateForNode(snapshot, "2")).toEqual(snapshot.states["2"]);
  });

  it("rejects state that names a node outside the committed target set", () => {
    expect(() => createStyleStateSnapshot({ focusedNodeId: 99n, interaction })).toThrow(
      "focused node ID 99 is not in committed interaction targets",
    );
    expect(() => createStyleStateSnapshot({ disabledNodeIds: [99n], interaction })).toThrow(
      "disabled node ID 99 is not in committed interaction targets",
    );
  });
});

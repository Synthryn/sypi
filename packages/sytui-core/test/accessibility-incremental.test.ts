import { describe, expect, it } from "vitest";

import {
  createAccessibilitySnapshot,
  type AccessibilityProjectionInput,
} from "../src/accessibility.ts";
import type { ContractResult } from "@sytui/spec";

const state = Object.freeze({ checked: null, disabled: false, expanded: null, selected: false });

function requireValue<Value>(result: ContractResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function projection(
  overrides: Readonly<Partial<AccessibilityProjectionInput>> = {},
): AccessibilityProjectionInput {
  return {
    focusedNodeId: 2n,
    nodes: [
      {
        id: 1n,
        name: "workspace",
        parentId: null,
        role: "application",
        state,
        text: "workspace",
      },
      {
        actions: ["focus"],
        id: 2n,
        live: "polite",
        name: "status",
        parentId: 1n,
        role: "status",
        state,
        text: "ready",
      },
    ],
    revision: 1n,
    sessionGeneration: 1n,
    ...overrides,
  };
}

describe("incremental accessibility projection", () => {
  it("coalesces unchanged live regions without forcing a full resync", () => {
    const initial = requireValue(createAccessibilitySnapshot(projection()));
    const unchanged = requireValue(
      createAccessibilitySnapshot(
        projection({ previousSnapshot: initial, fullResync: false, revision: 2n }),
      ),
    );
    const repeated = requireValue(
      createAccessibilitySnapshot(
        projection({ previousSnapshot: unchanged, fullResync: false, revision: 3n }),
      ),
    );

    expect(initial.fullResync).toBe(true);
    expect(initial.liveUpdates).toEqual([{ nodeId: "2", politeness: "polite", text: "ready" }]);
    expect(unchanged.fullResync).toBe(false);
    expect(unchanged.liveUpdates).toEqual([]);
    expect(repeated.fullResync).toBe(false);
    expect(repeated.liveUpdates).toEqual([]);
    expect(repeated.textualProjection).toEqual(unchanged.textualProjection);
  });

  it("announces only a changed live-region value in an incremental projection", () => {
    const initial = requireValue(createAccessibilitySnapshot(projection()));
    const source = projection();
    const nodes = [source.nodes[0], { ...source.nodes[1], text: "saved" }];
    const updated = requireValue(
      createAccessibilitySnapshot(
        projection({
          fullResync: false,
          nodes,
          previousSnapshot: initial,
          revision: 2n,
        }),
      ),
    );

    expect(updated.fullResync).toBe(false);
    expect(updated.liveUpdates).toEqual([{ nodeId: "2", politeness: "polite", text: "saved" }]);
  });

  it("forces a complete projection at generation and recovery boundaries", () => {
    const initial = requireValue(createAccessibilitySnapshot(projection()));
    const generationReset = requireValue(
      createAccessibilitySnapshot(
        projection({
          fullResync: false,
          previousSnapshot: initial,
          revision: 2n,
          sessionGeneration: 2n,
        }),
      ),
    );
    const recovery = requireValue(
      createAccessibilitySnapshot(
        projection({
          fullResync: false,
          previousSnapshot: generationReset,
          recovery: true,
          revision: 3n,
          sessionGeneration: 2n,
        }),
      ),
    );

    expect(generationReset.fullResync).toBe(true);
    expect(generationReset.liveUpdates).toEqual([
      { nodeId: "2", politeness: "polite", text: "ready" },
    ]);
    expect(recovery.fullResync).toBe(true);
    expect(recovery.liveUpdates).toEqual([{ nodeId: "2", politeness: "polite", text: "ready" }]);
  });
});

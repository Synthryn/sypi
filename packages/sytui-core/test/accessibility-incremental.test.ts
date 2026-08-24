import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";

import {
  createAccessibilitySnapshot,
  openAccessibilityView,
  type AccessibilityProjectionInput,
  type AccessibilitySourceNode,
} from "../src/accessibility.ts";
import type { ContractResult } from "@sytui/spec";

const state = Object.freeze({ checked: null, disabled: false, expanded: null, selected: false });

function requireValue<Value>(result: ContractResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireCrossReferenceFailure<Value>(result: ContractResult<Value>): void {
  if (result.ok) throw new Error("expected a cross-reference failure");
  expect(result.error.code).toBe("SYTUI_CROSS_REFERENCE_INVALID");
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

function withChild(
  source: AccessibilityProjectionInput,
  update: (node: AccessibilitySourceNode) => AccessibilitySourceNode,
): AccessibilityProjectionInput {
  const child = source.nodes[1];
  if (child === undefined) throw new Error("missing accessibility child fixture");
  return {
    ...source,
    nodes: [source.nodes[0], update(child)],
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

  it("rejects dangling focus, parent, and relationship references", () => {
    const source = projection();
    const danglingFocus = createAccessibilitySnapshot(projection({ focusedNodeId: 99n }));
    requireCrossReferenceFailure(danglingFocus);
    expect(danglingFocus).toMatchObject({ ok: false });
    requireCrossReferenceFailure(
      createAccessibilitySnapshot(withChild(source, (node) => ({ ...node, parentId: 99n }))),
    );
    requireCrossReferenceFailure(
      createAccessibilitySnapshot(withChild(source, (node) => ({ ...node, relationships: [99n] }))),
    );
  });

  it("rejects dangling references in incremental frames without changing the prior snapshot", () => {
    const initial = requireValue(createAccessibilitySnapshot(projection()));
    const candidate = withChild(
      projection({
        previousSnapshot: initial,
        fullResync: false,
        revision: 2n,
      }),
      (node) => ({ ...node, relationships: [99n] }),
    );

    requireCrossReferenceFailure(createAccessibilitySnapshot(candidate));
    expect(initial.nodes[1]?.relationships).toEqual([]);
  });

  it("keeps maximum-size live comparison and view opening within a bounded latency budget", () => {
    const maximumState = Object.freeze({
      checked: null,
      disabled: false,
      expanded: null,
      selected: false,
    });
    const root: AccessibilitySourceNode = {
      id: 0n,
      parentId: null,
      role: "application",
      name: "node-0",
      description: "description-0",
      state: maximumState,
      text: "node-0",
      live: "polite",
    };
    const children = Array.from({ length: 4095 }, (_, offset): AccessibilitySourceNode => {
      const index = offset + 1;
      return {
        id: BigInt(index),
        parentId: 0n,
        role: "status",
        name: `node-${index}`,
        description: `description-${index}`,
        state: maximumState,
        text: `node-${index}`,
        live: "polite",
      };
    });
    const nodes: readonly AccessibilitySourceNode[] = [root, ...children];
    const first = requireValue(
      createAccessibilitySnapshot({
        sessionGeneration: 1n,
        revision: 1n,
        focusedNodeId: 1n,
        nodes,
      }),
    );
    const incremental: AccessibilityProjectionInput = {
      sessionGeneration: 1n,
      revision: 2n,
      focusedNodeId: 1n,
      nodes,
      fullResync: false,
      previousSnapshot: first,
    };
    const samples: number[] = [];

    for (let sample = 0; sample < 3; sample += 1) {
      const started = performance.now();
      const next = requireValue(createAccessibilitySnapshot(incremental));
      const view = requireValue(openAccessibilityView(next));
      samples.push(performance.now() - started);
      expect(next.liveUpdates).toHaveLength(0);
      expect(view.records).toHaveLength(nodes.length);
      expect(view.lines).toHaveLength(nodes.length);
    }

    const median = samples.toSorted((left, right) => left - right)[1];
    expect(median).toBeDefined();
    // Vitest package lanes share a bounded worker pool; keep this regression
    // below the test timeout without treating host scheduling as product latency.
    expect(median).toBeLessThan(5_000);
  }, 30_000);
});

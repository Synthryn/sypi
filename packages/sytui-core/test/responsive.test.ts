import { describe, expect, it } from "vitest";

import {
  accessibility,
  createAccessibilitySnapshot,
  fixed,
  solveLayout,
  type AccessibilityProjectionInput,
} from "../src/index.ts";
import type { ContractResult } from "@sytui/spec";

function requireValue<T>(result: ContractResult<T>): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

const state = Object.freeze({ checked: null, disabled: false, expanded: null, selected: false });

function projection(): AccessibilityProjectionInput {
  return {
    sessionGeneration: 4n,
    revision: 9n,
    focusedNodeId: 2n,
    nodes: [
      {
        id: 1n,
        parentId: null,
        role: "region",
        name: "workspace",
        description: "main work area",
        state,
        text: "workspace",
      },
      {
        id: 2n,
        parentId: 1n,
        role: "button",
        name: "save",
        value: "ready",
        state: Object.freeze({ ...state, selected: true }),
        actions: ["focus", "activate"],
        live: "polite",
      },
    ],
  };
}

function blankNameProjection(): AccessibilityProjectionInput {
  const source = projection();
  return {
    ...source,
    nodes: source.nodes.map((node) => (node.id === 2n ? { ...node, name: "   " } : node)),
  };
}

function multilineNode(
  node: AccessibilityProjectionInput["nodes"][number],
): AccessibilityProjectionInput["nodes"][number] {
  if (node.id !== 2n) return node;
  return { ...node, text: "ready\r\nwaiting\nagain" };
}

describe("SyTUI responsive and accessibility core", () => {
  it("creates a validated sibling accessibility snapshot and opens a text view", () => {
    const snapshot = requireValue(createAccessibilitySnapshot(projection()));
    const view = requireValue(accessibility.openView(snapshot));

    expect(snapshot.revision).toBe("9");
    expect(snapshot.focusedNodeId).toBe("2");
    expect(snapshot.nodes[1]?.value).toBe("ready");
    expect(view.lines).toEqual(["  workspace — main work area", "> save: ready"]);
    expect(view.semanticHash).toHaveLength(64);
  });

  it("keeps multiline semantic text bounded and readable without colour", () => {
    const source = projection();
    const snapshot = requireValue(
      createAccessibilitySnapshot({
        ...source,
        nodes: source.nodes.map(multilineNode),
      }),
    );
    const view = requireValue(accessibility.openView(snapshot, { maxLines: 3 }));

    expect(view.lines).toEqual(["  workspace — main work area", "> ready", "  waiting"]);
    expect(view.lines.join("\n")).not.toContain(String.fromCharCode(27));
    expect(view.records[1]?.text).toBe("ready\r\nwaiting\nagain");
  });

  it("redacts sensitive values without changing the semantic revision", () => {
    const snapshot = requireValue(
      createAccessibilitySnapshot({
        ...projection(),
        nodes: [
          {
            ...projection().nodes[0],
          },
          {
            ...projection().nodes[1],
            value: "secret",
            sensitive: true,
          },
        ],
      }),
    );

    expect(snapshot.revision).toBe("9");
    expect(snapshot.nodes[1]?.value).toBeNull();
    expect(snapshot.nodes[1]?.redacted).toBe(true);
    expect(snapshot.textualProjection[1]?.text).toBe("save");
  });

  it("keeps a useful 20-column layout inside the terminal viewport", () => {
    const result = requireValue(
      solveLayout({
        viewport: { columns: 20, rows: 8 },
        root: {
          id: "shell",
          direction: "column",
          width: fixed(20),
          height: fixed(8),
          children: [
            { id: "navbar", width: fixed(20), height: fixed(1) },
            { id: "workflow", width: fixed(20), height: fixed(7) },
          ],
        },
      }),
    );

    expect(result.viewport).toEqual({ columns: 20, rows: 8 });
    expect(result.placements.find((placement) => placement.id === "navbar")?.rect.width).toBe(20);
    expect(result.placements.find((placement) => placement.id === "workflow")?.rect.height).toBe(7);
  });

  it("rejects duplicate accessibility IDs as a typed boundary failure", () => {
    const source = projection();
    const first = source.nodes.slice(0, 1);
    const result = createAccessibilitySnapshot({
      ...source,
      nodes: first.concat(first),
    });

    expect(result).toMatchObject({ ok: false, error: { code: "SYTUI_SCHEMA_VALIDATION_FAILED" } });
  });

  it("rejects blank accessibility names instead of emitting an unusable node", () => {
    const result = createAccessibilitySnapshot(blankNameProjection());

    expect(result).toMatchObject({ ok: false, error: { code: "SYTUI_SCHEMA_VALIDATION_FAILED" } });
  });
});

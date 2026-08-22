import { describe, expect, it } from "vitest";

import { validateContractValue } from "../src/index.ts";

function sceneWithTextProps(props: Readonly<Record<string, unknown>>): unknown {
  return {
    spec: { contractId: "sytui.core", revision: "0.2" },
    sessionGeneration: "1",
    baseRevision: null,
    revision: "1",
    surfaces: [{ id: "1", kind: "fullscreen", columns: 4, rows: 1, ownership: "entire-viewport" }],
    roots: [{ surfaceId: "1", nodeId: "1" }],
    nodes: [
      {
        id: "1",
        kind: "Text",
        children: [],
        props,
        style: {
          layout: {
            direction: "column",
            width: { kind: "auto" },
            height: { kind: "auto" },
            gap: 0,
            padding: 0,
            overflow: "visible",
          },
          paint: { foreground: "default", background: "default", emphasis: [] },
          interaction: { disabled: false, focusable: false, pointerEvents: "auto" },
        },
        semantics: null,
        bindings: [],
        portalTarget: null,
      },
    ],
  };
}

describe("scene semantic glyph contract", () => {
  it("accepts a named glyph identity without requiring it on authored text", () => {
    const result = validateContractValue(
      "SceneSnapshot",
      sceneWithTextProps({ kind: "text", text: "────", selectable: false, glyph: "horizontal" }),
    );

    expect(result.ok).toBe(true);
  });

  it("rejects unbounded or non-identifier glyph names", () => {
    const result = validateContractValue(
      "SceneSnapshot",
      sceneWithTextProps({
        kind: "text",
        text: "────",
        selectable: false,
        glyph: "horizontal glyph",
      }),
    );

    expect(result.ok).toBe(false);
  });
});

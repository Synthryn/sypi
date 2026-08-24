import { describe, expect, it } from "vitest";

import { validateContractValue } from "../src/index.ts";

function sceneWithTextProps(
  props: Readonly<Record<string, unknown>>,
  foreground = "default",
): unknown {
  return {
    spec: { contractId: "sytui.core", revision: "0.7" },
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
          paint: { foreground, background: "default", emphasis: [] },
          interaction: { disabled: false, focusable: false, pointerEvents: "auto" },
        },
        semantics: null,
        bindings: [],
        portalTarget: null,
      },
    ],
  };
}

function cellFrameWithColor(color: string): unknown {
  return {
    spec: { contractId: "CellFrame", revision: "0.2" },
    frameId: "1",
    sceneRevision: "1",
    columns: 1,
    rows: 1,
    unicodeProfileHash: "a".repeat(64),
    themeProfileHash: "b".repeat(64),
    cursor: null,
    styles: [{ id: "0", foreground: color, background: "default", attributes: [] }],
    links: [],
    spans: [],
    cells: [{ kind: "empty", styleId: "0", linkId: null }],
    frameHash: "c".repeat(64),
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

  it("refuses hex scene and CellFrame colors at immutable 0.3/0.2 boundaries", () => {
    expect(
      validateContractValue(
        "SceneSnapshot",
        sceneWithTextProps(
          {
            kind: "text",
            text: "text",
            selectable: false,
            glyph: "horizontal",
          },
          "#123456",
        ),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: "SYTUI_SCHEMA_VALIDATION_FAILED" },
    });
    expect(validateContractValue("CellFrame", cellFrameWithColor("#123456"))).toMatchObject({
      ok: false,
      error: { code: "SYTUI_SCHEMA_VALIDATION_FAILED" },
    });
  });
});

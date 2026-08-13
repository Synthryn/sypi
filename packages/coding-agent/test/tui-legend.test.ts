/**
 * The legend is generated from the binding table, advertises both devices,
 * and stays legible at 20 columns — the width the interface law fixes as the
 * floor, and the one a framed carded surface makes hardest.
 */
import { visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import {
  type Binding,
  KEY_ENTER,
  PIN_BINDING,
  STANDARD_BINDINGS,
} from "../src/core/tui/list-surface-event.ts";
import { legendCells, legendText } from "../src/core/tui/list-surface-legend.ts";

describe("legendCells", () => {
  it("reads the surface's own table, keys and pointer forms together", () => {
    expect(legendCells(STANDARD_BINDINGS)).toEqual([
      { keyHint: "↑↓", pointerHint: "wheel", action: "move" },
      { keyHint: "pgup/pgdn", pointerHint: "", action: "page" },
      { keyHint: "enter", pointerHint: "click", action: "open" },
      { keyHint: "q/esc", pointerHint: "click outside", action: "close" },
    ]);
  });

  it("grows when the surface registers another binding", () => {
    expect(legendCells([...STANDARD_BINDINGS, PIN_BINDING])).toHaveLength(5);
  });

  it("skips a binding with nothing to advertise", () => {
    const silent: Binding = {
      kind: "activate",
      capability: "commit",
      keys: [[KEY_ENTER, 0]],
      keyHint: "",
      pointers: [],
      pointerHint: "",
      action: "open",
    };
    expect(legendCells([silent])).toEqual([]);
  });
});

describe("legendText", () => {
  it("advertises both devices when there is room", () => {
    const text = legendText(STANDARD_BINDINGS, 120);
    expect(text).toBe(
      "↑↓/wheel move · pgup/pgdn page · enter/click open · q/esc/click outside close",
    );
  });

  it("keeps mouse and keyboard affordances together as the legend narrows", () => {
    const text = legendText(STANDARD_BINDINGS, 55);
    expect(text).toBe("↑↓/wheel · enter/click · q/esc");
  });

  it("keeps a way out and stays inside 20 columns", () => {
    const text = legendText(STANDARD_BINDINGS, 20);
    expect(visibleWidth(text)).toBeLessThanOrEqual(20);
    expect(text).toContain("esc");
    expect(text).toContain("click");
  });

  it("never overflows at any width from 1 to 120", () => {
    for (let width = 1; width <= 120; width++) {
      expect(visibleWidth(legendText(STANDARD_BINDINGS, width))).toBeLessThanOrEqual(width);
    }
  });

  it("returns nothing for an empty table or a zero width", () => {
    expect(legendText([], 80)).toBe("");
    expect(legendText(STANDARD_BINDINGS, 0)).toBe("");
    expect(legendText(STANDARD_BINDINGS, -5)).toBe("");
  });
});

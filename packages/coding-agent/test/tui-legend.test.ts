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
import { legend, legendComponent, legendLine } from "../src/core/tui/legend.ts";

const ANSI_DIM = (text: string): string => `\x1b[2m${text}\x1b[22m`;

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

describe("core/tui legend", () => {
  it("renders the widest complete binding-derived legend that fits", () => {
    expect(legendLine(STANDARD_BINDINGS, 120)).toBe(
      "↑↓/wheel move · pgup/pgdn page · enter/click open · q/esc/click outside close",
    );
    expect(legendLine(STANDARD_BINDINGS, 60)).toBe("↑↓/wheel · enter/click · q/esc");
    expect(legendLine(STANDARD_BINDINGS, 20)).toBe("q/esc/click outside");
  });

  it("keeps dismissal visible through tiny layouts and never exceeds live width", () => {
    for (const width of [1, 20, 60, 80, 120]) {
      expect(visibleWidth(legendLine(STANDARD_BINDINGS, width))).toBeLessThanOrEqual(width);
    }
    expect(legendLine(STANDARD_BINDINGS, 1)).toBe("q");
    expect(legendLine(STANDARD_BINDINGS, 3)).toBe("esc");
    expect(legendLine(STANDARD_BINDINGS, 20)).toContain("q/esc");
    expect(legendLine(STANDARD_BINDINGS, 20)).toContain("click outside");
  });

  it("derives pointer affordances only from the supplied bindings", () => {
    const keyboardOnly = STANDARD_BINDINGS.map((binding) => ({
      ...binding,
      pointers: [],
      pointerHint: "",
    }));

    expect(legendLine(STANDARD_BINDINGS, 120)).toContain("enter/click open");
    expect(legendLine(keyboardOnly, 120)).toBe(
      "↑↓ move · pgup/pgdn page · enter open · q/esc close",
    );
    expect(legendLine(keyboardOnly, 120)).not.toMatch(/wheel|click/);
  });

  it("returns no row for an empty binding table", () => {
    expect(legendLine([], 80)).toBe("");
    expect(legend({ bindings: [] })(80)).toEqual([]);
    expect(legendComponent({ bindings: [] }).render(80)).toEqual([]);
  });

  it("keeps ANSI-styled builders and components width-safe", () => {
    const build = legend({ bindings: STANDARD_BINDINGS, style: ANSI_DIM });
    const component = legendComponent({ bindings: STANDARD_BINDINGS, style: ANSI_DIM });

    for (const width of [1, 20, 60, 80, 120]) {
      const built = build(width);
      const rendered = component.render(width);
      expect(built).toHaveLength(1);
      expect(rendered).toHaveLength(1);
      expect(built[0]).toContain("\x1b[2m");
      expect(visibleWidth(built[0] ?? "")).toBeLessThanOrEqual(width);
      expect(visibleWidth(rendered[0] ?? "")).toBeLessThanOrEqual(width);
    }
  });
});

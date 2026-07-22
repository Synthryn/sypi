import { describe, expect, it } from "vitest";
import type { Fg } from "../../core/card.ts";
import { Collapsible, FocusRing, focusRingComponent } from "../../core/tui/collapsible.ts";
import { visibleWidth } from "../../core/width.ts";

/** Identity colouring — geometry and content are what these tests assert. */
const fg: Fg = (_color, text) => text;

/** Colouring that records the role so focus (caret colour) is observable. */
const markFg: Fg = (color, text) => `<${color}>${text}`;

const KEY_ENTER = "\r";
const KEY_TAB = "\t";
const KEY_CTRL_O = "\u000f";

function section(header: string, detail: string, summary?: readonly string[]): Collapsible {
  return summary === undefined
    ? new Collapsible({ header, detail: () => [detail], fg })
    : new Collapsible({ header, summary, detail: () => [detail], fg });
}

describe("core/tui/collapsible Collapsible", () => {
  it("shows the summary while collapsed, never the detail", () => {
    const lines = section("H", "DETAIL", ["sum"]).render(40, false);
    expect(lines.some((l) => l.includes("H"))).toBe(true);
    expect(lines.some((l) => l.includes("sum"))).toBe(true);
    expect(lines.some((l) => l.includes("DETAIL"))).toBe(false);
  });

  it("shows the detail while expanded, never the summary", () => {
    const c = section("H", "DETAIL", ["sum"]);
    c.toggle();
    const lines = c.render(40, false);
    expect(lines.some((l) => l.includes("DETAIL"))).toBe(true);
    expect(lines.some((l) => l.includes("sum"))).toBe(false);
  });

  it("colours the caret bright when focused, dim when not", () => {
    const c = new Collapsible({ header: "H", detail: () => [], fg: markFg });
    expect((c.render(40, true)[0] ?? "").startsWith("<accent>")).toBe(true);
    expect((c.render(40, false)[0] ?? "").startsWith("<dim>")).toBe(true);
  });

  it("fits every line to the render width", () => {
    const c = new Collapsible({ header: "H".repeat(80), detail: () => ["d".repeat(80)], fg });
    c.toggle();
    for (const line of c.render(20, false)) expect(visibleWidth(line)).toBeLessThanOrEqual(20);
  });
});

describe("core/tui/collapsible FocusRing", () => {
  it("toggles only the focused item, not the whole surface", () => {
    const a = section("A", "da");
    const b = section("B", "db");
    const ring = new FocusRing([a, b], { fg });
    expect(ring.focusedIndex).toBe(0);
    ring.handleInput(KEY_ENTER);
    expect(a.expanded).toBe(true);
    expect(b.expanded).toBe(false);
  });

  it("cycles focus with j/k and toggles the newly focused item", () => {
    const a = section("A", "da");
    const b = section("B", "db");
    const ring = new FocusRing([a, b], { fg });
    ring.handleInput("j");
    expect(ring.focusedIndex).toBe(1);
    ring.handleInput("o");
    expect(b.expanded).toBe(true);
    ring.handleInput("k");
    expect(ring.focusedIndex).toBe(0);
  });

  it("wraps focus with tab", () => {
    const ring = new FocusRing([section("A", "da"), section("B", "db")], { fg });
    ring.handleInput(KEY_TAB);
    expect(ring.focusedIndex).toBe(1);
    ring.handleInput(KEY_TAB);
    expect(ring.focusedIndex).toBe(0);
  });

  it("ctrl+O expands all, then collapses all — the global fallback", () => {
    const a = section("A", "da");
    const b = section("B", "db");
    const ring = new FocusRing([a, b], { fg });
    ring.handleInput(KEY_CTRL_O);
    expect(a.expanded && b.expanded).toBe(true);
    ring.handleInput(KEY_CTRL_O);
    expect(a.expanded || b.expanded).toBe(false);
  });

  it("`a` expands all then collapses all — the single-key mobile alternative", () => {
    const a = section("A", "da");
    const b = section("B", "db");
    const ring = new FocusRing([a, b], { fg });
    expect(ring.handleInput("a")).toBe(true);
    expect(a.expanded && b.expanded).toBe(true);
    ring.handleInput("a");
    expect(a.expanded || b.expanded).toBe(false);
  });

  it("`a` and ctrl+O drive the identical expand-all action", () => {
    const single = new FocusRing([section("A", "da"), section("B", "db")], { fg });
    const chord = new FocusRing([section("A", "da"), section("B", "db")], { fg });
    single.handleInput("a");
    chord.handleInput(KEY_CTRL_O);
    expect(single.stateHash()).toBe(chord.stateHash());
  });

  it("advertises the single-key `a` expand-all in its legend", () => {
    const lines = new FocusRing([section("A", "da")], { fg }).render(60);
    expect(lines.some((l) => l.includes("a all"))).toBe(true);
  });

  it("setAllExpanded drives every item (host global-signal path)", () => {
    const a = section("A", "da");
    const b = section("B", "db");
    const ring = new FocusRing([a, b], { fg });
    ring.setAllExpanded(true);
    expect(a.expanded && b.expanded).toBe(true);
  });

  it("reports an unhandled key so a host can fall through", () => {
    const ring = new FocusRing([section("A", "da")], { fg });
    expect(ring.handleInput("z")).toBe(false);
    expect(ring.handleInput(KEY_ENTER)).toBe(true);
  });

  it("changes its state hash on focus move and on toggle", () => {
    const ring = new FocusRing([section("A", "da"), section("B", "db")], { fg });
    const initial = ring.stateHash();
    ring.handleInput("j");
    const afterMove = ring.stateHash();
    expect(afterMove).not.toBe(initial);
    ring.handleInput(KEY_ENTER);
    expect(ring.stateHash()).not.toBe(afterMove);
  });

  it("renders a plain-language legend beneath its items", () => {
    const lines = new FocusRing([section("A", "da")], { fg }).render(60);
    expect(lines.some((l) => l.includes("j/k"))).toBe(true);
  });

  it("is inert and legend-free when empty", () => {
    const empty = new FocusRing([], { fg });
    expect(empty.focusedIndex).toBe(-1);
    expect(empty.focused).toBeUndefined();
    expect(empty.render(40)).toEqual([]);
    expect(empty.handleInput(KEY_ENTER)).toBe(true);
  });
});

describe("core/tui/collapsible focusRingComponent", () => {
  it("drives state through the tuiComponent handleInput seam and rebuilds", () => {
    const a = section("A", "da");
    const b = section("B", "db");
    const comp = focusRingComponent(new FocusRing([a, b], { fg }));
    const before = comp.render(50);
    comp.handleInput?.(KEY_ENTER);
    const after = comp.render(50);
    expect(after).not.toEqual(before);
    expect(a.expanded).toBe(true);
  });
});

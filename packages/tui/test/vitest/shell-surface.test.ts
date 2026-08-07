/**
 * The shared surface: one table, two decoders, and a hit test that reads the
 * row map the renderer actually produced rather than re-deriving geometry.
 */
import { describe, expect, it } from "vitest";
import type { Fg } from "../../../coding-agent/src/core/card.ts";
import {
  KEY_DOWN,
  KEY_ENTER,
  KEY_ESC,
  PIN_BINDING,
  STANDARD_BINDINGS,
} from "../../../coding-agent/src/core/tui/list-surface-event.ts";
import { ListSurface, type SurfaceItem } from "../../../coding-agent/src/core/tui/list-surface.ts";
import type { SgrMouseEvent } from "../../../coding-agent/src/core/tui/list-surface-event.ts";
import { visibleWidth } from "../../../coding-agent/src/core/tui/width.ts";

const fg: Fg = (_role, text) => text;

const CLICK: SgrMouseEvent = {
  release: false,
  wheel: null,
  motion: false,
  leftClick: true,
};

const WHEEL_DOWN: SgrMouseEvent = { ...CLICK, wheel: 1, leftClick: false };
const HOVER: SgrMouseEvent = { ...CLICK, motion: true, leftClick: false };

function items(count: number, detail = "payload"): SurfaceItem[] {
  return Array.from({ length: count }, (_, i) => ({
    header: `item ${i}`,
    summary: [`sum ${i}`],
    detail: () => [`${detail} ${i}`],
  }));
}

function surface(overrides: Partial<Parameters<typeof makeSurface>[0]> = {}): ListSurface {
  return makeSurface(overrides);
}

function makeSurface(overrides: Record<string, unknown>): ListSurface {
  const s = new ListSurface({
    id: "board",
    pointer: "full",
    fg,
    emptyState: "board: nothing here yet - q/esc close",
    density: "dense",
    budget: 20,
    ...overrides,
  });
  return s;
}

describe("core/tui/shell surface parity", () => {
  it("leaves no capability reachable by one device only", () => {
    expect(surface().gaps()).toEqual([]);
    expect(surface({ bindings: [...STANDARD_BINDINGS, PIN_BINDING] }).gaps()).toEqual([]);
  });

  it("lands both devices on the same item and expands it the same way", () => {
    const byKey = surface();
    byKey.setItems(items(5));
    byKey.render(60);
    byKey.apply(byKey.table.key(KEY_DOWN));
    byKey.apply(byKey.table.key(KEY_DOWN));

    const byPointer = surface();
    byPointer.setItems(items(5));
    const rows = byPointer.render(60);
    const hit = byPointer.hitTest(rows.findIndex((line) => line.includes("item 2")));
    byPointer.apply(byPointer.table.pointer(HOVER, hit) ?? byPointer.table.key(""));

    expect(byPointer.cursor.index).toBe(byKey.cursor.index);
    expect(byPointer.cursor.isExpanded(2)).toBe(byKey.cursor.isExpanded(2));
  });

  it("scrolls by wheel the way it steps by arrow", () => {
    const s = surface();
    s.setItems(items(5));
    s.render(60);
    const intent = s.table.pointer(WHEEL_DOWN, s.hitTest(0));
    expect(intent?.kind).toBe("move");
    s.apply(intent ?? s.table.key(""));
    expect(s.cursor.index).toBe(1);
  });
});

describe("core/tui/shell surface hit test", () => {
  it("places a click on the entry the renderer actually drew, not a guessed row", () => {
    const s = surface({ density: "carded" });
    s.setItems(items(3));
    const lines = s.render(60);
    // Carded draws a frame per entry, so entry 1 does not start on row 1.
    const rowOfSecond = lines.findIndex((line) => line.includes("item 1"));
    expect(rowOfSecond).toBeGreaterThan(1);
    expect(s.hitTest(rowOfSecond).index).toBe(1);
  });

  it("treats a row inside the surface that owns no entry as nothing, never as a dismiss", () => {
    const s = surface({ density: "carded" });
    s.setItems(items(2));
    const lines = s.render(60);
    const blank = lines.findIndex((line) => line === "");
    expect(blank).toBeGreaterThanOrEqual(0);
    expect(s.hitTest(blank)).toEqual({ index: undefined, zone: "item" });
  });

  it("reports a click past the surface as outside, which is what dismisses it", () => {
    const s = surface();
    s.setItems(items(2));
    s.render(60);
    expect(s.hitTest(999)).toEqual({ index: undefined, zone: "outside" });
    expect(s.hitTest(-1).zone).toBe("outside");
  });

  it("only names a chrome zone when the table has a pointer form for one", () => {
    const plain = surface();
    plain.setItems(items(2));
    plain.render(60);
    expect(plain.hitTest(0).zone).toBe("item");

    const pinnable = surface({
      density: "carded",
      bindings: [...STANDARD_BINDINGS, PIN_BINDING],
    });
    pinnable.setItems(items(2));
    pinnable.render(60);
    expect(pinnable.hitTest(0).zone).toBe("chrome");
  });
});

describe("core/tui/shell surface click-to-open", () => {
  it("opens the entry a click named, without the cursor having been there", () => {
    const opened: number[] = [];
    const s = surface({ onActivate: (i: number) => opened.push(i) });
    s.setItems(items(4));
    const rows = s.render(60);
    const intent = s.table.pointer(
      CLICK,
      s.hitTest(rows.findIndex((line) => line.includes("item 3"))),
    );
    expect(intent?.kind).toBe("activate");
    s.apply(intent ?? s.table.key(""));
    expect(opened).toEqual([3]);
    expect(s.cursor.index).toBe(3);
  });

  it("pins a framed entry open when its header is clicked, and closes it again", () => {
    const s = surface({ density: "carded", bindings: [...STANDARD_BINDINGS, PIN_BINDING] });
    s.setItems(items(3));
    s.render(60);
    const header = s.hitTest(0);
    expect(header.zone).toBe("chrome");
    s.apply(s.table.pointer(CLICK, header) ?? s.table.key(""));
    s.cursor.move(1, "key");
    expect(s.cursor.isExpanded(0)).toBe(true);
    s.render(60);
    s.apply(s.table.pointer(CLICK, s.hitTest(0)) ?? s.table.key(""));
    expect(s.cursor.isExpanded(0)).toBe(false);
  });
});

describe("core/tui/shell surface legend", () => {
  it("advertises pointer affordances on a surface that will deliver them", () => {
    expect(surface().legend(80)).toContain("click");
  });

  it("never advertises a pointer form its layer drops", () => {
    expect(surface({ pointer: "none" }).legend(80)).not.toContain("click");
    expect(surface({ pointer: "none" }).legend(80)).toContain("↑↓");
    expect(surface({ pointer: "click" }).legend(80)).not.toContain("wheel");
    expect(surface({ pointer: "click" }).legend(80)).toContain("click");
  });

  it("keeps the way out at the narrowest width", () => {
    const legend = surface().legend(20);
    expect(legend).not.toBe("");
    expect(visibleWidth(legend)).toBeLessThanOrEqual(20);
  });
});

describe("core/tui/shell surface empty state and cancel", () => {
  it("says what an empty surface is and how to leave it", () => {
    const s = surface();
    const lines = s.render(60);
    expect(lines.some((l) => l.includes("nothing here yet"))).toBe(true);
    expect(lines.some((l) => l.includes("q/esc"))).toBe(true);
  });

  it("hit-tests an empty surface as outside rather than throwing", () => {
    const s = surface();
    s.render(60);
    expect(() => s.hitTest(0)).not.toThrow();
    expect(s.hitTest(0).zone).toBe("outside");
  });

  it("cancels with no side effect on the entries or the cursor", () => {
    let cancelled = 0;
    const s = surface({ onCancel: () => (cancelled += 1), onActivate: () => expect.unreachable() });
    s.setItems(items(3));
    s.render(60);
    s.apply(s.table.key(KEY_DOWN));
    const before = s.cursor.index;
    s.apply(s.table.key(KEY_ESC));
    expect(cancelled).toBe(1);
    expect(s.cursor.index).toBe(before);
    expect(s.count).toBe(3);
  });
});

describe("core/tui/shell surface at the boundary", () => {
  it("stays inside 20 columns and never throws, at every density", () => {
    for (const density of ["carded", "compact", "dense"] as const) {
      const s = surface({ density });
      s.setItems(items(6, "a payload far wider than twenty columns of terminal"));
      s.apply(s.table.key(KEY_ENTER));
      for (const width of [1, 2, 5, 20, 31, 32]) {
        const lines = s.render(width);
        for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });

  it("drops the frame below the frame floor instead of truncating one", () => {
    const s = surface({ density: "carded" });
    s.setItems(items(2));
    const wide = s.render(60).join("\n");
    const narrow = s.render(20).join("\n");
    expect(wide).toContain("╭"); // the card's top-left corner
    expect(narrow).not.toContain("╭");
    expect(narrow).toContain("item 0");
  });

  it("keeps the focused entry inside the window as the cursor walks past it", () => {
    const s = surface({ budget: 6 });
    s.setItems(items(40));
    for (let i = 0; i < 30; i++) s.apply(s.table.key(KEY_DOWN));
    const lines = s.render(60);
    expect(lines.some((line) => line.includes(`item ${s.cursor.index}`))).toBe(true);
    expect(lines.length).toBeLessThanOrEqual(6);
  });
});

/**
 * The transcript, and the decision it encodes: the inline log never receives
 * pointer input, and the same entries over the same cursor are reachable as an
 * overlay that does. Click-to-open lives there, so both rules hold at once.
 */
import { describe, expect, it } from "vitest";
import type { Fg } from "../../core/card.ts";
import { KEY_DOWN, KEY_ESC } from "../../core/tui/event.ts";
import { FocusStack } from "../../core/tui/focus.ts";
import type { SgrMouseEvent } from "../../core/tui/mouse.ts";
import {
  Transcript,
  type TranscriptEntry,
  type TranscriptRole,
} from "../../core/tui/shell/transcript.ts";
import { visibleWidth } from "../../core/width.ts";

const fg: Fg = (_role, text) => text;

const CLICK: SgrMouseEvent = {
  button: 0,
  col: 0,
  row: 0,
  release: false,
  wheel: null,
  motion: false,
  leftClick: true,
};

const WHEEL_DOWN: SgrMouseEvent = { ...CLICK, button: 65, wheel: 1, leftClick: false };

function entry(id: string, role: TranscriptRole = "assistant"): TranscriptEntry {
  return {
    id,
    role,
    title: `turn ${id}`,
    summary: [`summary ${id}`],
    detail: () => [`detail ${id}`, "a second line of payload"],
  };
}

function transcript(count: number, options: Record<string, unknown> = {}): Transcript {
  const t = new Transcript({ fg, now: () => 0, ...options });
  for (let i = 0; i < count; i++) t.append(entry(String(i)));
  return t;
}

describe("core/tui/shell transcript pointer policy", () => {
  it("keeps the inline log off the mouse path while keys still reach it", () => {
    const t = transcript(4);
    const inline = t.inline();
    const stack = new FocusStack(inline.layer);

    const pointer = inline.table.pointer(WHEEL_DOWN, { index: 1, zone: "item" });
    expect(pointer).toBeDefined();
    const dropped = stack.route(pointer ?? inline.table.key(""));
    expect(dropped.to).toBe("dropped");
    expect(dropped.reason).toContain("no pointer input");

    const key = stack.route(inline.table.key(KEY_DOWN));
    expect(key.to).toBe("layer");
  });

  it("delivers the pointer once the same entries are open as an overlay", () => {
    const t = transcript(4);
    const overlay = t.overlay();
    const stack = new FocusStack();
    stack.push(overlay.layer);
    const intent = overlay.table.pointer(CLICK, { index: 1, zone: "item" });
    expect(stack.route(intent ?? overlay.table.key("")).to).toBe("layer");
  });

  it("advertises no pointer affordance on the inline log, and does on the overlay", () => {
    const t = transcript(2);
    expect(t.inline().legend(120)).not.toContain("wheel");
    expect(t.overlay().legend(120)).toContain("wheel");
  });
});

describe("core/tui/shell transcript shared cursor", () => {
  it("opens the overlay on the entry the keyboard was already on", () => {
    const t = transcript(6);
    const inline = t.inline();
    inline.render(60);
    inline.apply(inline.table.key(KEY_DOWN));
    inline.apply(inline.table.key(KEY_DOWN));
    const at = t.cursor.index;

    const overlay = t.overlay();
    overlay.render(60);
    expect(overlay.cursor.index).toBe(at);
  });

  it("leaves focus where the pointer put it after the overlay closes", () => {
    const t = transcript(6);
    const inline = t.inline();
    const overlay = t.overlay();
    const rows = overlay.render(60);
    // An entry's body opens it; its header rule pins it, as the legend says.
    const row = rows.findIndex((line) => line.includes("summary 4"));
    overlay.apply(overlay.table.pointer(CLICK, overlay.hitTest(row)) ?? overlay.table.key(""));
    expect(t.cursor.index).toBe(4);
    inline.render(60);
    expect(inline.cursor.index).toBe(4);
  });

  it("opens the entry a click named, which is what click-to-open means here", () => {
    const t = transcript(5);
    const opened: string[] = [];
    const overlay = t.overlay({ onOpen: (e) => opened.push(e.id) });
    const rows = overlay.render(60);
    const row = rows.findIndex((line) => line.includes("summary 3"));
    overlay.apply(overlay.table.pointer(CLICK, overlay.hitTest(row)) ?? overlay.table.key(""));
    expect(opened).toEqual(["3"]);
  });

  it("closes on esc with no side effect on the entries", () => {
    const t = transcript(3);
    let closed = 0;
    const overlay = t.overlay({ onClose: () => (closed += 1) });
    overlay.render(60);
    overlay.apply(overlay.table.key(KEY_ESC));
    expect(closed).toBe(1);
    expect(t.count).toBe(3);
  });
});

describe("core/tui/shell transcript growth", () => {
  it("follows the newest entry as it is written to", () => {
    const t = transcript(3);
    expect(t.cursor.index).toBe(2);
    t.append(entry("3"));
    expect(t.cursor.index).toBe(3);
    expect(t.focused()?.id).toBe("3");
  });

  it("pushes new entries into a surface handed out earlier", () => {
    const t = transcript(2);
    const inline = t.inline();
    expect(inline.count).toBe(2);
    t.append(entry("2"));
    expect(inline.count).toBe(3);
    expect(inline.render(60).join("\n")).toContain("turn 2");
  });

  it("bounds retained entries without folding the ones it keeps", () => {
    const t = transcript(0, { maxEntries: 3 });
    for (let i = 0; i < 10; i++) t.append(entry(String(i)));
    expect(t.count).toBe(3);
    expect(t.all().map((e) => e.id)).toEqual(["7", "8", "9"]);
    // The survivors keep full chrome — the bound is memory, not a visual fold.
    expect(t.inline().render(60).join("\n")).toContain("summary 7");
  });

  it("prices its own scrollback so a caller sizes a window by arithmetic", () => {
    const t = transcript(10);
    expect(t.rowCost("carded", 1)).toBeGreaterThan(t.rowCost("dense", 1));
    expect(t.rowCost("dense", 1)).toBe(20);
  });

  it("clears to its empty state rather than to a blank surface", () => {
    const t = transcript(3);
    const inline = t.inline();
    t.clear();
    expect(inline.render(60).join("\n")).toContain("no messages yet");
  });
});

describe("core/tui/shell transcript at the boundary", () => {
  it("stays inside 20 columns at carded density and never throws", () => {
    const t = transcript(0, { density: "carded", budget: 12 });
    for (let i = 0; i < 8; i++) t.append(entry(String(i)));
    for (const surface of [t.inline(), t.overlay()]) {
      for (const width of [1, 5, 20, 32, 80]) {
        for (const line of surface.render(width)) {
          expect(visibleWidth(line)).toBeLessThanOrEqual(width);
        }
      }
    }
  });

  it("says what an empty transcript is and how to start", () => {
    const lines = new Transcript({ fg }).inline().render(60);
    expect(lines.some((l) => l.includes("no messages yet"))).toBe(true);
    expect(lines.some((l) => l.includes("type to start"))).toBe(true);
  });
});

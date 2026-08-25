import { describe, expect, it } from "vitest";
import type { Binding } from "../src/core/tui/list-surface-event.ts";
import { adaptLegacySurfaceItem, ListSurface } from "../src/core/tui/list-surface.ts";

const fg = (role: string, text: string): string => `<${role}>${text}</${role}>`;

describe("package list-surface renderer", () => {
  it("renders root-shaped spans through the package renderer", () => {
    const item = adaptLegacySurfaceItem({
      header: { role: "accent", content: ["network"] },
      summary: [{ bg: "selectedBg", content: ["capturing"] }],
      hint: "enter open",
    });
    const surface = new ListSurface({
      id: "network",
      pointer: "full",
      fg,
      emptyState: "nothing to capture",
      density: "carded",
      showLegend: false,
    });
    surface.setItems([item]);

    expect(surface.render(40).join("\n")).toContain("<accent>\u{f0d7} network");
    expect(item.summary).toEqual([{ background: "selectedBg", content: ["capturing"] }]);
  });

  it("changes its memo key when the entries are replaced by as many others", () => {
    const surface = new ListSurface({
      id: "picker",
      pointer: "full",
      fg,
      emptyState: "empty",
      showLegend: false,
    });
    surface.setItems([{ header: "first" }, { header: "second" }]);
    const before = surface.stateHash();
    surface.setItems([{ header: "third" }, { header: "fourth" }]);

    // Same count, same cursor, same offset: a hash that only counted entries
    // would match and the render memo would serve the old rows.
    expect(surface.stateHash()).not.toBe(before);
  });

  it("reuses immutable legend work at the same width", () => {
    let hintReads = 0;
    const binding: Binding = {
      kind: "activate",
      capability: "commit",
      keys: [["\r", 0]],
      get keyHint() {
        hintReads += 1;
        return "enter";
      },
      pointers: ["click"],
      pointerHint: "click",
      action: "open",
    };
    const surface = new ListSurface({
      id: "picker",
      pointer: "full",
      fg,
      emptyState: "empty",
      bindings: [binding],
    });

    surface.render(40);
    const firstRenderReads = hintReads;
    surface.render(40);
    expect(hintReads).toBe(firstRenderReads);

    surface.render(20);
    expect(hintReads).toBeGreaterThan(firstRenderReads);
  });

  it("uses the rendered row map for framed pointer hits", () => {
    const surface = new ListSurface({
      id: "picker",
      pointer: "full",
      fg,
      emptyState: "empty",
      density: "carded",
      showLegend: false,
    });
    surface.setItems([
      { header: "first", summary: ["one"] },
      { header: "second", summary: ["two"] },
    ]);
    surface.render(40);

    expect(surface.hitTest(0)).toEqual({ index: 0, zone: "item" });
    expect(surface.hitTest(4)).toEqual({ index: 1, zone: "item" });
    expect(surface.hitTest(99)).toEqual({ index: undefined, zone: "outside" });
  });
});

import { describe, expect, it } from "vitest";
import {
  adaptLegacySurfaceItem,
  ListSurface,
} from "../src/core/tui/list-surface.ts";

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

    expect(surface.render(40).join("\n")).toContain("<accent>\u{f0d7} network</accent>");
    expect(surface.render(40).join("\n")).toContain("[selectedBg]capturing[/selectedBg]");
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

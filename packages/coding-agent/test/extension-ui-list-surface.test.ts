import { describe, expect, it } from "vitest";
import {
  ListSurface,
  span,
  surfaceComponent,
  type Fg,
} from "../src/extension-ui.ts";

const fg: Fg = (role, text) => `<${role}>${text}</${role}>`;

describe("extension UI list surface", () => {
  it("renders themed rows and accepts keyboard and mouse through its public contract", () => {
    const surface = new ListSurface({
      id: "budget",
      pointer: "full",
      fg,
      density: "dense",
      emptyState: span("dim", "budget: empty"),
      showLegend: false,
    });
    surface.setItems([
      { header: span("accent", "prefix") },
      { header: "cache" },
    ]);
    const component = surfaceComponent(surface);

    expect(component.render(40).join("\n")).toContain("<accent>");
    surface.apply(surface.table.key("\x1b[B"));
    expect(surface.cursor.index).toBe(1);
    surface.render(40);
    const hover = surface.table.pointer(
      { release: false, wheel: null, motion: true, leftClick: false },
      surface.hitTest(0),
    );
    if (hover === undefined) throw new Error("public surface must decode hover");
    surface.apply(hover);
    expect(surface.cursor.index).toBe(0);
  });
});

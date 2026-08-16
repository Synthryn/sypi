import { TUI, type RenderContext, type RenderedRegion } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import { ListSurface, span, surfaceComponent, type Fg } from "../src/extension-ui.ts";
import { RecordingTerminal } from "../../tui/test/recording-terminal.ts";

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
    surface.setItems([{ header: span("accent", "prefix") }, { header: "cache" }]);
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

  it("publishes rows and forwards the shared input authority", () => {
    let activated = -1;
    const surface = new ListSurface({
      id: "budget",
      pointer: "full",
      fg,
      density: "dense",
      emptyState: span("dim", "budget: empty"),
      showLegend: false,
      onActivate: (index) => {
        activated = index;
      },
    });
    surface.setItems([{ header: "prefix" }, { header: "cache" }]);
    const component = surfaceComponent(surface);
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region): void => {
        regions.push(region);
      },
      offset: () => context,
    };

    component.render(40, context);
    regions[0]?.handlePointer({ kind: "activate", column: 0, row: 0 });
    component.inputLayer.handleInput({ type: "key", data: "\x1b[B" });

    expect(activated).toBe(0);
    expect(surface.cursor.index).toBe(1);
  });

  it("routes click-only rows through the shared TUI on matching release", async () => {
    let activated = -1;
    const surface = new ListSurface({
      id: "budget",
      pointer: "click",
      fg,
      density: "dense",
      emptyState: span("dim", "budget: empty"),
      showLegend: false,
      onActivate: (index) => {
        activated = index;
      },
    });
    surface.setItems([{ header: "prefix" }, { header: "cache" }]);
    const component = surfaceComponent(surface);
    const terminal = new RecordingTerminal(40, 8);
    const tui = new TUI(terminal);
    tui.addChild(component);
    tui.setFocus(component);
    tui.start();
    await tui.waitForRenderForTest();

    terminal.sendInput("\x1b[<0;1;2M");
    expect(activated).toBe(-1);
    terminal.sendInput("\x1b[<0;1;2m");
    expect(activated).toBe(1);
    tui.stop();
  });
});

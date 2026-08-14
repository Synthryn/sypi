import {
  type PointerIntent,
  type RenderContext,
  type RenderedRegion,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { PendingQueueHintsComponent } from "../../../src/modes/interactive/components/pending-queue-hints.ts";
import { initTheme } from "../../../src/modes/interactive/theme/theme.ts";

const ESC = String.fromCharCode(27);
const ANSI_SGR = new RegExp(`${ESC}\\[[0-9;]*m`, "g");

function plain(lines: readonly string[]): string {
  return lines.join("\n").replace(ANSI_SGR, "");
}

function expectWidthBound(lines: readonly string[], width: number): void {
  for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
}

describe("pending queue hints", () => {
  beforeEach(() => {
    initTheme("dark");
  });

  it("routes visible queue hints through equivalent pointer regions", () => {
    const actions: string[] = [];
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    const hints = new PendingQueueHintsComponent({
      editLabel: "[Ctrl+E]/click edit newest",
      removeLabel: "[Ctrl+K]/click remove newest",
      onEdit: () => actions.push("edit"),
      onRemove: () => actions.push("remove"),
    });

    const output = plain(hints.render(80, context));
    expect(output).toContain("[Ctrl+E]/click edit newest · [Ctrl+K]/click remove newest");
    expect(regions.map((region) => region.id)).toEqual(["queue-hint-edit", "queue-hint-remove"]);
    expect(regions.every((region) => region.clickOnly)).toBe(true);
    const activate: PointerIntent = { kind: "activate", column: 0, row: 0 };
    for (const region of regions) region.handlePointer(activate);
    expect(actions).toEqual(["edit", "remove"]);
  });

  it("stays width-bound at 20 columns and hides an off-screen remove region", () => {
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    const hints = new PendingQueueHintsComponent({
      editLabel: "[Ctrl+E]/click edit newest",
      removeLabel: "[Ctrl+K]/click remove newest",
      onEdit: () => {},
      onRemove: () => {},
    });

    const lines = hints.render(20, context);
    expectWidthBound(lines, 20);
    expect(regions.map((region) => region.id)).toEqual(["queue-hint-edit"]);
    const editRegion = regions[0];
    expect(editRegion).toBeDefined();
    expect(editRegion?.column + editRegion.width).toBeLessThanOrEqual(20);
  });
});

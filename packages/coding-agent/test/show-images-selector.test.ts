import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ShowImagesSelectorComponent } from "../src/modes/interactive/components/show-images-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

function context(regions: RenderedRegion[], row = 0, column = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: row + region.row, column: column + region.column });
    },
    offset: (rows, columns = 0): RenderContext => context(regions, row + rows, column + columns),
  };
}

describe("show images selector", () => {
  beforeEach(() => initTheme("dark"));

  it("preserves the current choice and keyboard cancellation", () => {
    const selected = vi.fn<(show: boolean) => void>();
    const cancelled = vi.fn<() => void>();
    const selector = new ShowImagesSelectorComponent(false, selected, cancelled);

    selector.handleInput("\r");
    expect(selected).toHaveBeenCalledExactlyOnceWith(false);

    const closing = new ShowImagesSelectorComponent(true, selected, cancelled);
    closing.handleInput("\u001b");
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it("keeps pointer selection and responsive modal output in parity", () => {
    const selected = vi.fn<(show: boolean) => void>();
    const selector = new ShowImagesSelectorComponent(false, selected, () => {});
    const regions: RenderedRegion[] = [];

    for (const width of [20, 40, 80]) {
      const lines = selector.render(width, context(regions));
      expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
      expect(lines.join("\n")).toContain("image display");
    }

    const yes = regions.find((region) => region.id === "select-item-0");
    expect(yes).toBeDefined();
    yes?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(selected).toHaveBeenCalledExactlyOnceWith(true);
  });
});

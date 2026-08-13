import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import {
  ComposerQuickPalette,
  type ComposerQuickPaletteItem,
} from "../src/modes/interactive/components/composer-quick-palette.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function pointerContext(regions: RenderedRegion[], row = 0, column = 0): RenderContext {
  return {
    publish: (region) =>
      regions.push({ ...region, row: region.row + row, column: region.column + column }),
    offset: (rows, columns = 0) => pointerContext(regions, row + rows, column + columns),
  };
}

describe("composer quick palette", () => {
  it("fuzzy-filters and selects with the keyboard", () => {
    initTheme("dark");
    const onSelect = vi.fn<(item: ComposerQuickPaletteItem) => void>();
    const palette = new ComposerQuickPalette({
      items: [
        { value: "model", label: "model", description: "choose a model" },
        { value: "usage", label: "usage", description: "provider limits" },
      ],
      prompt: "search controls",
      emptyLabel: "no controls match",
      onSelect,
      onClose: vi.fn<() => void>(),
    });

    palette.handleInput("s");
    palette.handleInput("g");
    palette.handleInput("\n");

    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ value: "usage", label: "usage" }),
    );
  });

  it("publishes equivalent click targets and stays useful at 20 columns", () => {
    initTheme("dark");
    const onSelect = vi.fn<(item: ComposerQuickPaletteItem) => void>();
    const palette = new ComposerQuickPalette({
      items: [
        { value: "model", label: "model", description: "choose a model" },
        { value: "usage", label: "usage", description: "provider limits" },
      ],
      prompt: "search controls",
      emptyLabel: "no controls match",
      onSelect,
      onClose: vi.fn<() => void>(),
    });
    const regions: RenderedRegion[] = [];
    const lines = palette.renderViewport(20, 6, pointerContext(regions));

    expect(lines.length).toBeLessThanOrEqual(6);
    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
    expect(stripAnsi(lines.join("\n"))).toContain("search controls");
    const usage = regions.find((region) => region.id === "composer-quick-palette-1");
    usage?.handlePointer({ kind: "activate", column: 0, row: usage.row });
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: "usage" }));
  });

  it("renders an actionable empty state", () => {
    initTheme("dark");
    const palette = new ComposerQuickPalette({
      items: [],
      prompt: "search history",
      emptyLabel: "composer history is empty",
      onSelect: vi.fn<(item: ComposerQuickPaletteItem) => void>(),
      onClose: vi.fn<() => void>(),
    });

    const text = stripAnsi(palette.renderViewport(40, 6).join("\n"));
    expect(text).toContain("composer history is empty");
    expect(text).toContain("esc close");
  });

  it("preserves escape cancellation through the shared picker", () => {
    initTheme("dark");
    const onClose = vi.fn<() => void>();
    const palette = new ComposerQuickPalette({
      items: [{ value: "model", label: "model", description: "choose a model" }],
      prompt: "search controls",
      emptyLabel: "no controls match",
      onSelect: vi.fn<(item: ComposerQuickPaletteItem) => void>(),
      onClose,
    });

    palette.handleInput("\u001b");

    expect(onClose).toHaveBeenCalledOnce();
  });
});

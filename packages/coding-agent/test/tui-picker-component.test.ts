import {
  type RenderContext,
  type RenderedRegion,
  type SelectListTheme,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import { Picker, type PickerItem, type PickerSelection } from "../src/core/tui/picker.ts";

const identityTheme: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

function regionsInto(regions: RenderedRegion[], rows = 0, columns = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: region.row + rows, column: region.column + columns });
    },
    offset: (moreRows: number, moreColumns = 0): RenderContext =>
      regionsInto(regions, rows + moreRows, columns + moreColumns),
  };
}

const items: readonly PickerItem<number>[] = [
  { value: 10, label: "ten" },
  { value: 20, label: "twenty" },
  { value: 30, label: "thirty" },
];

describe("core/tui Picker", () => {
  it("selects typed values through the SelectList keyboard input layer", () => {
    const onSelect = vi.fn<(selection: PickerSelection<number>) => void>();
    const picker = new Picker({
      items,
      selectedIndex: 0,
      theme: identityTheme,
      onSelect,
      onCancel: vi.fn<() => void>(),
    });

    picker.inputLayer.handleInput({ type: "key", data: "\x1b[B" });
    picker.inputLayer.handleInput({ type: "key", data: "\r" });

    expect(onSelect).toHaveBeenCalledWith({ value: 20, item: items[1], index: 1 });
  });

  it("forwards keyboard and semantic cancellation", () => {
    const onCancel = vi.fn<() => void>();
    const picker = new Picker({
      items,
      theme: identityTheme,
      onSelect: vi.fn<(selection: PickerSelection<number>) => void>(),
      onCancel,
    });

    expect(picker.cancelClaim.isActive()).toBe(true);
    picker.handleInput("q");
    picker.cancelClaim.settle({ kind: "keyboard", data: "\x1b" });

    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("forwards full pointer policy and pointer selection", () => {
    const onSelect = vi.fn<(selection: PickerSelection<number>) => void>();
    const picker = new Picker({
      items,
      theme: identityTheme,
      onSelect,
      onCancel: vi.fn<() => void>(),
    });
    const regions: RenderedRegion[] = [];

    expect(picker.pointerPolicy).toBe("full");
    expect(picker.inputLayer.pointerPolicy).toBe("full");
    picker.renderViewport(40, 4, regionsInto(regions));
    regions
      .find((region) => region.id === "picker-item-2")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });

    expect(onSelect).toHaveBeenCalledWith({ value: 30, item: items[2], index: 2 });
  });

  it("renders a useful empty state without completing a selection", () => {
    const onSelect = vi.fn<(selection: PickerSelection<number>) => void>();
    const picker = new Picker<number>({
      items: [],
      emptyState: "no environments configured",
      theme: identityTheme,
      onSelect,
      onCancel: vi.fn<() => void>(),
    });

    const lines = picker.renderViewport(20, 2);
    picker.handleInput("\r");

    expect(lines[0]).toContain("no environments con");
    expect(lines[0]).toContain("…");
    expect(lines.join("\n")).toContain("q/esc cancel");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("preserves selection while resizing through short viewports", () => {
    const manyItems = Array.from({ length: 20 }, (_, index) => ({
      value: `value-${index}`,
      label: `environment ${index}`,
      description: `description ${index}`,
    }));
    const picker = new Picker({
      items: manyItems,
      selectedValue: "value-15",
      title: "environments",
      theme: identityTheme,
      onSelect: vi.fn<(selection: PickerSelection<string>) => void>(),
      onCancel: vi.fn<() => void>(),
    });

    expect(picker.renderViewport(80, 8)).toHaveLength(8);
    expect(picker.renderViewport(20, 3)).toHaveLength(3);
    expect(picker.renderViewport(20, 1)).toHaveLength(1);
    expect(picker.getSelection()).toEqual({
      value: "value-15",
      item: manyItems[15],
      index: 15,
    });
  });

  it("keeps title, choices, empty text, and legends width-safe", () => {
    const picker = new Picker({
      items: [
        {
          value: "long",
          label: "a choice whose label is much wider than a narrow terminal",
          description: "a description that also needs truncation",
        },
      ],
      title: "a picker title that is wider than the terminal",
      theme: identityTheme,
      onSelect: vi.fn<(selection: PickerSelection<string>) => void>(),
      onCancel: vi.fn<() => void>(),
    });

    for (const width of [20, 7, 1, Number.NaN]) {
      const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
      const lines = picker.renderViewport(width, 4);
      expect(lines.every((line) => visibleWidth(line) <= columns)).toBe(true);
    }
    expect(picker.renderViewport(20, 3).at(-1)).toContain("wheel");
    expect(picker.renderViewport(20, 3).at(-1)).toContain("click");
    expect(picker.renderViewport(20, 3).at(-1)).toContain("esc");
  });
});

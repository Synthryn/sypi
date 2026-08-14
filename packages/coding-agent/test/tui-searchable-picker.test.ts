import { Input, type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Picker, type PickerItem, type PickerSelection } from "../src/core/tui/picker.ts";
import { SearchablePicker, type SearchablePickerTheme } from "../src/core/tui/searchable-picker.ts";

const identityTheme: SearchablePickerTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
  match: (text) => `[[${text}]]`,
};

const items = [
  { value: "alpha", label: "Alpha", description: "first choice" },
  { value: "beta", label: "Beta", description: "second choice" },
  { value: "gamma", label: "Gamma", description: "third choice" },
] as const;

function ansi(code: number): (text: string) => string {
  return (text): string => `\x1b[${code}m${text}\x1b[0m`;
}

function regionsInto(regions: RenderedRegion[], rows = 0, columns = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: region.row + rows, column: region.column + columns });
    },
    offset: (moreRows, moreColumns = 0): RenderContext =>
      regionsInto(regions, rows + moreRows, columns + moreColumns),
  };
}

function createPicker(
  overrides: Partial<ConstructorParameters<typeof SearchablePicker<string>>[0]> = {},
): SearchablePicker<string> {
  return new SearchablePicker<string>({
    items,
    theme: identityTheme,
    onSelect: vi.fn<(selection: PickerSelection<string>) => void>(),
    onCancel: vi.fn<() => void>(),
    ...overrides,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("core/tui SearchablePicker", () => {
  it("filters live through Input and highlights a matching label", () => {
    const picker = createPicker();

    picker.inputLayer.handleInput({ type: "key", data: "p" });
    picker.inputLayer.handleInput({ type: "key", data: "h" });
    const rendered = picker.renderViewport(40, 5).join("\n");

    expect(picker.getQuery()).toBe("ph");
    expect(rendered).toContain("Al[[ph]]a");
    expect(rendered).not.toContain("Beta");
    expect(rendered).not.toContain("Gamma");
  });

  it("supports caller-defined query matching with source indexes", () => {
    const onSelect = vi.fn<(selection: PickerSelection<string>) => void>();
    const matchesQuery = vi.fn<
      (item: PickerItem<string>, query: string, sourceIndex: number) => boolean
    >((item: PickerItem<string>, query: string, sourceIndex: number): boolean => {
      const searchable = `${item.label} ${item.description ?? ""} ${sourceIndex}`.toLowerCase();
      return query
        .trim()
        .toLowerCase()
        .split(/\s+/u)
        .filter(Boolean)
        .every((token) => searchable.includes(token));
    });
    const picker = createPicker({ matchesQuery, onSelect });

    picker.setQuery("beta second 1");
    const regions: RenderedRegion[] = [];
    const lines = picker.renderViewport(17, 5, regionsInto(regions));

    expect(lines.join("\n")).toContain("Beta");
    expect(lines.join("\n")).not.toContain("Alpha");
    expect(matchesQuery).toHaveBeenCalledWith(items[1], "beta second 1", 1);
    expect(lines.every((line) => visibleWidth(line) <= 17)).toBe(true);
    regions
      .find((region) => region.id === "picker-item-0")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(onSelect).toHaveBeenCalledWith({ value: "beta", item: items[1], index: 1 });
  });

  it("preserves the selected source value while filtering and reports its original index", () => {
    const onSelect = vi.fn<(selection: PickerSelection<string>) => void>();
    const picker = createPicker({ selectedValue: "beta", onSelect });

    picker.handleInput("a");
    expect(picker.getSelection()).toEqual({ value: "beta", item: items[1], index: 1 });
    picker.inputLayer.handleInput({ type: "key", data: "\x1b[B" });
    picker.inputLayer.handleInput({ type: "key", data: "\r" });

    expect(onSelect).toHaveBeenCalledWith({ value: "gamma", item: items[2], index: 2 });
  });

  it("shows distinct no-match and empty-source states", () => {
    const noMatch = createPicker({ noMatches: "nothing matches this query" });
    noMatch.setQuery("zzz");

    expect(noMatch.renderViewport(30, 4).join("\n")).toContain("nothing matches this query");
    expect(noMatch.getSelection()).toBeUndefined();

    const empty = new SearchablePicker<string>({
      items: [],
      emptyState: "no environments configured",
      theme: identityTheme,
      onSelect: vi.fn<(selection: PickerSelection<string>) => void>(),
      onCancel: vi.fn<() => void>(),
    });
    expect(empty.renderViewport(30, 4).join("\n")).toContain("no environments configured");
  });

  it("keeps q searchable and forwards escape plus semantic cancellation", () => {
    const onCancel = vi.fn<() => void>();
    const picker = createPicker({ onCancel });

    picker.handleInput("q");
    expect(picker.getQuery()).toBe("q");
    expect(onCancel).not.toHaveBeenCalled();
    picker.inputLayer.handleInput({ type: "key", data: "\x1b" });
    picker.cancelClaim.settle({ kind: "keyboard", data: "\x1b" });

    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("forwards pointer policy and selects the filtered row by pointer", () => {
    const onSelect = vi.fn<(selection: PickerSelection<string>) => void>();
    const picker = createPicker({ onSelect });
    const regions: RenderedRegion[] = [];
    picker.setQuery("a");

    expect(picker.pointerPolicy).toBe("full");
    expect(picker.inputLayer.pointerPolicy).toBe("full");
    picker.renderViewport(40, 6, regionsInto(regions));
    const beta = regions.find((region) => region.id === "picker-item-1");
    expect(beta?.row).toBe(2);
    beta?.handlePointer({ kind: "activate", column: 0, row: 0 });

    expect(onSelect).toHaveBeenCalledWith({ value: "beta", item: items[1], index: 1 });
  });

  it("ignores pointer callbacks published by a replaced picker", () => {
    const onSelect = vi.fn<(selection: PickerSelection<string>) => void>();
    const picker = createPicker({ onSelect });
    const staleRegions: RenderedRegion[] = [];
    picker.renderViewport(40, 6, regionsInto(staleRegions));
    const staleAlpha = staleRegions.find((region) => region.id === "picker-item-0");

    picker.setQuery("beta");
    staleAlpha?.handlePointer({ kind: "activate", column: 0, row: 0 });

    expect(onSelect).not.toHaveBeenCalled();
    const currentRegions: RenderedRegion[] = [];
    picker.renderViewport(40, 6, regionsInto(currentRegions));
    currentRegions
      .find((region) => region.id === "picker-item-0")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(onSelect).toHaveBeenCalledWith({ value: "beta", item: items[1], index: 1 });
  });

  it("preserves selection and compact interaction hints across resize", () => {
    const manyItems = Array.from({ length: 20 }, (_, index) => ({
      value: `value-${index}`,
      label: `environment ${index}`,
      description: `description ${index}`,
    }));
    const picker = new SearchablePicker({
      items: manyItems,
      selectedValue: "value-15",
      theme: identityTheme,
      onSelect: vi.fn<(selection: PickerSelection<string>) => void>(),
      onCancel: vi.fn<() => void>(),
    });

    expect(picker.renderViewport(80, 8)).toHaveLength(8);
    const narrow = picker.renderViewport(20, 3);
    expect(narrow).toHaveLength(3);
    expect(narrow.at(-1)).toContain("whl");
    expect(narrow.at(-1)).toContain("clk");
    expect(narrow.at(-1)).toContain("esc");
    expect(picker.renderViewport(20, 1)).toHaveLength(1);
    expect(picker.getSelection()?.value).toBe("value-15");
  });

  it("keeps ANSI-styled queries, matches, rows, and legends width-safe", () => {
    const theme: SearchablePickerTheme = {
      selectedPrefix: ansi(36),
      selectedText: ansi(36),
      description: ansi(2),
      scrollInfo: ansi(2),
      noMatch: ansi(2),
      match: ansi(33),
    };
    const picker = new SearchablePicker({
      items: [
        {
          value: "long",
          label: ansi(35)("a searchable choice much wider than the terminal"),
          description: ansi(34)("a description that also needs truncation"),
        },
      ],
      initialQuery: "search",
      theme,
      onSelect: vi.fn<(selection: PickerSelection<string>) => void>(),
      onCancel: vi.fn<() => void>(),
    });

    for (const width of [20, 7, 1, Number.NaN]) {
      const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
      expect(picker.renderViewport(width, 4).every((line) => visibleWidth(line) <= columns)).toBe(
        true,
      );
    }
  });

  it("invalidates both owned children and disposes replaced and active children once", () => {
    const inputInvalidate = vi.spyOn(Input.prototype, "invalidate");
    const pickerInvalidate = vi.spyOn(Picker.prototype, "invalidate");
    const inputDispose = vi.fn<() => void>();
    const pickerDispose = vi.fn<() => void>();
    const inputDisposeDescriptor = Object.getOwnPropertyDescriptor(Input.prototype, "dispose");
    const pickerDisposeDescriptor = Object.getOwnPropertyDescriptor(Picker.prototype, "dispose");
    Object.defineProperty(Input.prototype, "dispose", {
      configurable: true,
      value: inputDispose,
    });
    Object.defineProperty(Picker.prototype, "dispose", {
      configurable: true,
      value: pickerDispose,
    });

    try {
      const picker = createPicker();
      picker.invalidate();
      expect(inputInvalidate).toHaveBeenCalledOnce();
      expect(pickerInvalidate).toHaveBeenCalledOnce();
      picker.setQuery("a");
      expect(inputDispose).toHaveBeenCalledOnce();
      expect(pickerDispose).toHaveBeenCalledOnce();
      picker.dispose();
      picker.dispose();
      expect(inputDispose).toHaveBeenCalledTimes(2);
      expect(pickerDispose).toHaveBeenCalledTimes(2);
      picker.handleInput("z");
      expect(picker.getQuery()).toBe("a");
    } finally {
      if (inputDisposeDescriptor === undefined) Reflect.deleteProperty(Input.prototype, "dispose");
      else Object.defineProperty(Input.prototype, "dispose", inputDisposeDescriptor);
      if (pickerDisposeDescriptor === undefined)
        Reflect.deleteProperty(Picker.prototype, "dispose");
      else Object.defineProperty(Picker.prototype, "dispose", pickerDisposeDescriptor);
    }
  });
});

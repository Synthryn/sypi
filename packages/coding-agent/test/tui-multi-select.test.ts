import {
  type RenderContext,
  type RenderedRegion,
  type SelectListTheme,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import {
  MultiSelect,
  type MultiSelectSelection,
  type MultiSelectSubmission,
} from "../src/core/tui/multi-select.ts";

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

describe("core/tui MultiSelect", () => {
  it("toggles typed values and submits them in source order", () => {
    const onSubmit = vi.fn<(submission: MultiSelectSubmission<number>) => void>();
    const multi = new MultiSelect({
      items: [
        { value: 10, label: "ten" },
        { value: 20, label: "twenty" },
      ],
      initialSelectedValues: [20],
      theme: identityTheme,
      allowEmptySubmit: true,
      onSubmit,
      onCancel: vi.fn<() => void>(),
    });

    multi.handleInput(" ");
    multi.handleInput("\r");

    expect(multi.getSelectedValues()).toEqual([10, 20]);
    expect(onSubmit.mock.calls[0]?.[0].values).toEqual([10, 20]);
    expect(onSubmit.mock.calls[0]?.[0].highlighted?.value).toBe(10);
  });

  it("selects and clears every enabled row with the bulk key", () => {
    const multi = new MultiSelect({
      items: [
        { value: "read", label: "read" },
        { value: "blocked", label: "blocked", disabled: true },
        { value: "edit", label: "edit" },
      ],
      theme: identityTheme,
      selectAllAction: { label: "[ all ]", regionId: "select-all" },
      onSubmit: vi.fn<(submission: MultiSelectSubmission<string>) => void>(),
      onCancel: vi.fn<() => void>(),
    });
    const regions: RenderedRegion[] = [];

    multi.render(40, regionsInto(regions));
    regions
      .find((region) => region.id === "select-all")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(multi.getSelectedValues()).toEqual(["read", "edit"]);
    multi.handleInput("a");
    expect(multi.getSelectedValues()).toEqual([]);
  });

  it("keeps row and submit pointer regions aligned with keyboard actions", () => {
    const onSubmit = vi.fn<(submission: MultiSelectSubmission<number>) => void>();
    const multi = new MultiSelect({
      items: [
        { value: 10, label: "ten" },
        { value: 20, label: "twenty" },
      ],
      title: "numbers",
      theme: identityTheme,
      legend: ["space toggle", "enter save"],
      rowActivation: "toggle",
      submitAction: { label: "[ save ]", regionId: "numbers-save" },
      onSubmit,
      onCancel: vi.fn<() => void>(),
    });
    const regions: RenderedRegion[] = [];

    multi.render(60, regionsInto(regions));
    expect(regions.map((region) => region.id)).toEqual([
      "select-item-0",
      "select-item-1",
      "numbers-save",
    ]);
    regions
      .find((region) => region.id === "select-item-1")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    regions
      .find((region) => region.id === "numbers-save")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });

    expect(onSubmit.mock.calls[0]?.[0].values).toEqual([20]);
  });

  it("drills into detail on empty activation and submits once selected", () => {
    const onSubmit = vi.fn<(submission: MultiSelectSubmission<string>) => void>();
    const multi = new MultiSelect({
      items: [
        {
          value: "finding",
          label: "finding.ts:4",
          description: "high · repeated copy",
          detail: (selection, width): readonly string[] => [
            `detail ${selection.value}`,
            `width ${width}`,
          ],
        },
      ],
      theme: identityTheme,
      rowActivation: "submit",
      detailRegionId: "finding-detail",
      onSubmit,
      onCancel: vi.fn<() => void>(),
    });

    multi.handleInput("\r");
    expect(multi.pointerPolicy).toBe("click-only");
    const regions: RenderedRegion[] = [];
    expect(multi.render(40, regionsInto(regions))).toEqual(["detail finding", "width 40"]);
    regions
      .find((region) => region.id === "finding-detail")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(multi.pointerPolicy).toBe("full");

    multi.handleInput(" ");
    multi.handleInput("\r");
    expect(onSubmit.mock.calls[0]?.[0].values).toEqual(["finding"]);
  });

  it("uses semantic cancellation to back out of detail before closing", () => {
    const onCancel = vi.fn<() => void>();
    const multi = new MultiSelect({
      items: [{ value: 1, label: "one", detail: () => ["detail"] }],
      theme: identityTheme,
      rowActivation: "submit",
      onSubmit: vi.fn<(submission: MultiSelectSubmission<number>) => void>(),
      onCancel,
    });

    multi.handleInput("\r");
    multi.cancelClaim.settle({ kind: "keyboard", data: "\x1b" });
    expect(onCancel).not.toHaveBeenCalled();
    multi.cancelClaim.settle({ kind: "keyboard", data: "\x1b" });
    multi.handleInput("q");
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("publishes selection changes after navigation and toggles", () => {
    const onSelectionChange =
      vi.fn<
        (state: {
          readonly highlighted: MultiSelectSelection<string> | undefined;
          readonly selected: readonly MultiSelectSelection<string>[];
        }) => void
      >();
    const multi = new MultiSelect({
      items: [
        { value: "a", label: "a" },
        { value: "b", label: "b" },
      ],
      theme: identityTheme,
      onSubmit: vi.fn<(submission: MultiSelectSubmission<string>) => void>(),
      onCancel: vi.fn<() => void>(),
      onSelectionChange,
    });

    multi.handleInput("\x1b[B");
    multi.handleInput(" ");

    expect(onSelectionChange.mock.calls[0]?.[0].highlighted?.value).toBe("b");
    expect(onSelectionChange.mock.calls.at(-1)?.[0].selected.map((entry) => entry.value)).toEqual([
      "b",
    ]);
  });

  it("renders an actionable empty state without submitting", () => {
    const onSubmit = vi.fn<(submission: MultiSelectSubmission<string>) => void>();
    const multi = new MultiSelect<string>({
      items: [],
      emptyState: "no tools available",
      theme: identityTheme,
      onSubmit,
      onCancel: vi.fn<() => void>(),
    });

    expect(multi.render(20).join("\n")).toContain("no tools available");
    expect(multi.render(20).join("\n")).toContain("q/esc cancel");
    multi.handleInput("\r");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("clamps titles, descriptions, details, legends, and actions at narrow widths", () => {
    const multi = new MultiSelect({
      items: [
        {
          value: "long",
          label: "a very long selectable finding label",
          description: "a description that cannot fit a narrow terminal",
          detail: () => ["a detail row that also cannot fit"],
        },
      ],
      title: "a long multi-select title",
      theme: identityTheme,
      submitAction: { label: "[ submit everything ]", regionId: "submit" },
      onSubmit: vi.fn<(submission: MultiSelectSubmission<string>) => void>(),
      onCancel: vi.fn<() => void>(),
    });

    for (const width of [20, 7, 1, Number.NaN]) {
      const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
      expect(multi.render(width).every((line) => visibleWidth(line) <= columns)).toBe(true);
    }
    multi.handleInput("\r");
    expect(multi.render(7).every((line) => visibleWidth(line) <= 7)).toBe(true);
  });
});

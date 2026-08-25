import {
  type PointerIntent,
  type RenderContext,
  type RenderedRegion,
  type SelectListTheme,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import {
  LIST_DETAIL_BREAKPOINT,
  ListDetail,
  type ListDetailRenderContext,
  type ListDetailSelection,
} from "../src/core/tui/list-detail.ts";
import { ScrollFrame } from "../src/core/tui/scroll-frame.ts";
import { TUI } from "../../tui/src/tui.ts";
import { RecordingTerminal } from "../../tui/test/recording-terminal.ts";

const identityTheme: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

function renderContext(regions: RenderedRegion[], rowOffset = 0, columnOffset = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({
        ...region,
        row: region.row + rowOffset,
        column: region.column + columnOffset,
      });
    },
    offset: (rows, columns = 0): RenderContext =>
      renderContext(regions, rowOffset + rows, columnOffset + columns),
  };
}

function scroll(delta: -1 | 1): PointerIntent {
  return { kind: "scroll", column: 0, row: 0, delta };
}

const items = [
  { value: "alpha", label: "Alpha" },
  { value: "beta", label: "Beta", description: "second item" },
] as const;

describe("ListDetail", () => {
  it("keeps selection typed and renders details for keyboard and activation changes", () => {
    const onSelect = vi.fn<(selection: ListDetailSelection<string>) => void>();
    const onSelectionChange = vi.fn<(selection: ListDetailSelection<string>) => void>();
    const renderDetail = vi.fn<
      (selection: ListDetailSelection<string>, context: ListDetailRenderContext) => string[]
    >((selection: ListDetailSelection<string>, context: ListDetailRenderContext) => [
      `${selection.value} at ${context.columns}`,
      context.focused ? "focused" : "not focused",
    ]);
    const inspector = new ListDetail({
      items,
      listTheme: identityTheme,
      renderDetail,
      onSelect,
      onSelectionChange,
      onCancel: vi.fn<() => void>(),
    });

    expect(inspector.getSelection()).toEqual({ value: "alpha", item: items[0], index: 0 });
    inspector.inputLayer.handleInput({ type: "key", data: "\x1b[B" });
    inspector.inputLayer.handleInput({ type: "key", data: "\r" });

    expect(inspector.getSelection()).toEqual({ value: "beta", item: items[1], index: 1 });
    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({
      value: "beta",
      item: items[1],
      index: 1,
    });
    expect(onSelect).toHaveBeenCalledExactlyOnceWith({ value: "beta", item: items[1], index: 1 });
    expect(inspector.renderViewport(100, 6).join("\n")).toContain("beta at");
    inspector.handleInput("\t");
    const focused = inspector.renderViewport(100, 6).join("\n");
    expect(focused).toContain("focused");
    expect(focused).not.toContain("not focused");

    const initiallySelected = new ListDetail({
      items,
      selectedValue: "beta",
      listTheme: identityTheme,
      renderDetail: (selection) => [selection.value],
      onCancel: vi.fn<() => void>(),
    });
    expect(initiallySelected.getSelection()?.value).toBe("beta");
  });

  it("splits at the semantic breakpoint and bounds stack, active, and wide viewports", () => {
    const inspector = new ListDetail({
      items,
      listTheme: identityTheme,
      renderDetail: (selection) => [`detail for ${selection.value}`],
      onCancel: vi.fn<() => void>(),
    });

    expect(inspector.layoutMode(LIST_DETAIL_BREAKPOINT - 1, 10)).toBe("stack");
    expect(inspector.layoutMode(LIST_DETAIL_BREAKPOINT, 10)).toBe("split");
    expect(inspector.layoutMode(20, 1)).toBe("active");
    for (const width of [20, 79, 80, 120, 200]) {
      const lines = inspector.renderViewport(width, 9);
      expect(lines.length).toBeLessThanOrEqual(9);
      expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
    }
    expect(inspector.renderViewport(20, 8).join("\n")).toContain("detail for alpha");

    const active = new ListDetail({
      items,
      activePane: "detail",
      narrowMode: "active",
      listTheme: identityTheme,
      renderDetail: (selection) => [`only ${selection.value} detail`],
      onCancel: vi.fn<() => void>(),
    });
    expect(active.layoutMode(20, 8)).toBe("active");
    expect(active.renderViewport(20, 8).join("\n")).toContain("only alpha detail");
    expect(active.renderViewport(20, 8).join("\n")).not.toContain("Alpha");
  });

  it("tabs into detail scrolling and preserves safe cancellation on either pane", () => {
    const onCancel = vi.fn<() => void>();
    const inspector = new ListDetail({
      items,
      listTheme: identityTheme,
      renderDetail: (selection) =>
        Array.from({ length: 12 }, (_, index) => `${selection.value} row ${index}`),
      onCancel,
    });
    inspector.renderViewport(100, 4);

    inspector.inputLayer.handleInput({ type: "key", data: "\t" });
    expect(inspector.activePane).toBe("detail");
    inspector.inputLayer.handleInput({ type: "key", data: "\x1b[B" });
    inspector.inputLayer.handleInput({ type: "key", data: "\x1b[B" });
    expect(inspector.detailScrollOffset).toBe(2);
    inspector.inputLayer.handleInput({ type: "key", data: "q" });
    inspector.cancelClaim.settle({ kind: "keyboard", data: "\x1b" });
    expect(onCancel).toHaveBeenCalledTimes(2);

    inspector.inputLayer.handleInput({ type: "key", data: "\x1b[Z" });
    expect(inspector.activePane).toBe("list");
    inspector.cancelClaim.settle({ kind: "keyboard", data: "\x1b" });
    expect(onCancel).toHaveBeenCalledTimes(3);
  });

  it("publishes offset pointer regions for hover, click, wheel, and pane focus", () => {
    const onSelect = vi.fn<(selection: ListDetailSelection<string>) => void>();
    const regions: RenderedRegion[] = [];
    const inspector = new ListDetail({
      id: "packages",
      items,
      listTheme: identityTheme,
      renderDetail: (selection) =>
        Array.from({ length: 10 }, (_, index) => `${selection.value} detail ${index}`),
      onSelect,
      onCancel: vi.fn<() => void>(),
    });

    inspector.renderViewport(100, 4, renderContext(regions, 3, 5));
    const second = regions.find((region) => region.id === "packages-item-1");
    const detail = regions.find((region) => region.id === "packages-detail");
    expect(second).toEqual(expect.objectContaining({ row: 4, column: 5 }));
    expect(detail).toEqual(
      expect.objectContaining({ row: 3, column: 46, height: 4, activateOnRelease: true }),
    );

    second?.handlePointer({ kind: "hover", column: 0, row: 0 });
    expect(inspector.getSelection()?.value).toBe("beta");
    second?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(onSelect).toHaveBeenCalledExactlyOnceWith({ value: "beta", item: items[1], index: 1 });
    detail?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(inspector.activePane).toBe("detail");
    detail?.handlePointer(scroll(1));
    expect(inspector.detailScrollOffset).toBe(1);
    second?.handlePointer({ kind: "hover", column: 0, row: 0 });
    expect(inspector.activePane).toBe("list");
  });

  it("focuses the detail pane only when a left click releases inside its body", async () => {
    const terminal = new RecordingTerminal(100, 6);
    const tui = new TUI(terminal);
    const inspector = new ListDetail({
      items,
      listTheme: identityTheme,
      renderDetail: (selection) => [`detail for ${selection.value}`],
      onCancel: vi.fn<() => void>(),
    });
    tui.addChild(inspector);
    tui.setFocus(inspector);
    tui.start();
    await tui.waitForRenderForTest();

    expect(inspector.activePane).toBe("list");
    terminal.sendInput("\x1b[<0;60;2M");
    expect(inspector.activePane).toBe("list");
    terminal.sendInput("\x1b[<0;60;2m");
    expect(inspector.activePane).toBe("detail");

    tui.stop();
  });

  it("renders both empty states and lets the empty detail pane cancel", () => {
    const onCancel = vi.fn<() => void>();
    const inspector = new ListDetail<string>({
      items: [],
      listEmptyState: "no targets configured",
      detailEmptyState: "nothing selected",
      listTheme: identityTheme,
      renderDetail: () => ["unused"],
      onCancel,
    });

    const lines = inspector.renderViewport(20, 7);
    expect(lines.join("\n")).toContain("no targets configur");
    expect(lines.join("\n")).toContain("nothing selected");
    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
    inspector.setActivePane("detail");
    inspector.inputLayer.handleInput({ type: "key", data: "\x1b" });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("resets detail scroll when selection changes", () => {
    const inspector = new ListDetail({
      items,
      listTheme: identityTheme,
      renderDetail: (selection) =>
        Array.from({ length: 12 }, (_, index) => `${selection.value} row ${index}`),
      onCancel: vi.fn<() => void>(),
    });
    inspector.renderViewport(100, 4);
    inspector.handleInput("\t");
    inspector.handleInput("\x1b[F");
    expect(inspector.detailScrollOffset).toBe(inspector.detailMaxScrollOffset);
    expect(inspector.detailScrollOffset).toBeGreaterThan(0);

    inspector.handleInput("\x1b[Z");
    inspector.handleInput("\x1b[B");
    expect(inspector.getSelection()?.value).toBe("beta");
    expect(inspector.detailScrollOffset).toBe(0);
  });

  it("replaces items without rebuilding focus, detail state, or pointer behavior", () => {
    const onSelect = vi.fn<(selection: ListDetailSelection<string>) => void>();
    const inspector = new ListDetail({
      id: "catalog",
      items,
      selectedValue: "beta",
      listTheme: identityTheme,
      renderDetail: (selection) =>
        Array.from({ length: 12 }, (_, index) => `${selection.item.label} detail ${index}`),
      onSelect,
      onCancel: vi.fn<() => void>(),
    });
    inspector.renderViewport(100, 4);
    inspector.handleInput("\t");
    inspector.handleInput("\x1b[F");
    const detailScroll = inspector.detailScrollOffset;
    const staleRegions: RenderedRegion[] = [];
    inspector.renderViewport(100, 4, renderContext(staleRegions));
    const staleBeta = staleRegions.find((region) => region.id === "catalog-item-1");
    const updatedBeta = { value: "beta", label: "Beta updated", description: "current" };

    inspector.setItems([
      { value: "gamma", label: "Gamma" },
      updatedBeta,
      { value: "alpha", label: "Alpha" },
    ]);

    staleBeta?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(onSelect).not.toHaveBeenCalled();
    inspector.setActivePane("detail");

    expect(inspector.getSelection()).toEqual({ value: "beta", item: updatedBeta, index: 1 });
    expect(inspector.activePane).toBe("detail");
    expect(inspector.detailScrollOffset).toBe(detailScroll);
    expect(inspector.renderViewport(100, 4).join("\n")).toContain("Beta updated");

    const regions: RenderedRegion[] = [];
    inspector.renderViewport(100, 4, renderContext(regions));
    regions
      .find((region) => region.id === "catalog-item-0")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: "gamma", index: 0 }));
    inspector.handleInput("\x1b[B");
    inspector.handleInput("\r");
    expect(onSelect).toHaveBeenLastCalledWith({ value: "beta", item: updatedBeta, index: 1 });

    inspector.setItems([]);
    inspector.setItems([updatedBeta, { value: "alpha", label: "Alpha" }]);
    expect(inspector.getSelection()?.value).toBe("beta");
    inspector.updateItems((current) =>
      current.map((item) => ({ ...item, label: `${item.label} refreshed` })),
    );
    expect(inspector.getSelection()?.item.label).toBe("Beta updated refreshed");
    for (const width of [1, 20, 80]) {
      expect(inspector.renderViewport(width, 4).every((line) => visibleWidth(line) <= width)).toBe(
        true,
      );
    }

    const retainedItems = inspector.getItems();
    inspector.dispose();
    inspector.setItems([{ value: "late", label: "Late" }]);
    expect(inspector.getItems()).toBe(retainedItems);
  });

  it("invalidates detail rendering and disposes owned scrolling exactly once", () => {
    const dispose = vi.spyOn(ScrollFrame.prototype, "dispose");
    const renderDetail = vi.fn<(selection: ListDetailSelection<string>) => string[]>(
      (selection) => [selection.value],
    );
    const inspector = new ListDetail({
      items,
      listTheme: identityTheme,
      renderDetail,
      onCancel: vi.fn<() => void>(),
    });

    inspector.renderViewport(100, 4);
    inspector.renderViewport(100, 4);
    expect(renderDetail).toHaveBeenCalledTimes(1);
    inspector.invalidate();
    inspector.renderViewport(100, 4);
    expect(renderDetail).toHaveBeenCalledTimes(2);
    inspector.dispose();
    inspector.dispose();
    expect(dispose).toHaveBeenCalledOnce();
    expect(inspector.cancelClaim.isActive()).toBe(false);
    dispose.mockRestore();
  });
});

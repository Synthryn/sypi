import {
  type CancelClaim,
  type Component,
  type PointerIntent,
  type PointerPolicy,
  type RenderContext,
  type RenderedRegion,
  type TuiInputLayer,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import { ScrollFrame } from "../src/core/tui/scroll-frame.ts";
import { TUI } from "../../tui/src/tui.ts";
import { RecordingTerminal } from "../../tui/test/recording-terminal.ts";

type PublishedRegion = RenderedRegion & { readonly column: number; readonly row: number };

function renderContext(regions: PublishedRegion[], rowOffset = 0, columnOffset = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({
        ...region,
        column: columnOffset + region.column,
        row: rowOffset + region.row,
      });
    },
    offset: (rows, columns = 0): RenderContext =>
      renderContext(regions, rowOffset + rows, columnOffset + columns),
  };
}

function pointer(kind: "activate" | "scroll", row: number, delta: -1 | 1 = 1): PointerIntent {
  return kind === "scroll" ? { kind, column: 0, row, delta } : { kind, column: 0, row };
}

describe("ScrollFrame", () => {
  it("routes scrollbar clicks and drags through click-level pointer ownership", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const frame = new ScrollFrame({
      columns: 20,
      rows: 4,
      id: "history",
      lines: Array.from({ length: 12 }, (_, index) => `row ${index}`),
    });
    tui.addChild(frame);
    tui.setFocus(frame);
    tui.start();
    await tui.waitForRenderForTest();

    terminal.sendInput("\x1b[<65;1;4M");
    expect(frame.scrollOffset).toBe(1);
    frame.setScrollOffset(0);
    terminal.sendInput("\x1b[<0;20;8M");
    expect(frame.scrollOffset).toBeGreaterThan(0);
    terminal.sendInput("\x1b[<32;20;1M");
    terminal.sendInput("\x1b[<0;20;1m");
    expect(frame.scrollOffset).toBe(0);

    tui.stop();
  });

  it("keeps the scrollbar grab aligned when its thumb shrinks across resize", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const frame = new ScrollFrame({
      columns: 20,
      rows: 8,
      id: "history",
      lines: Array.from({ length: 12 }, (_, index) => `row ${index}`),
    });
    tui.addChild(frame);
    tui.setFocus(frame);
    tui.start();
    await tui.waitForRenderForTest();

    terminal.sendInput("\x1b[<0;20;5M");
    expect(frame.scrollOffset).toBe(0);
    terminal.resize(20, 4);
    await tui.waitForRenderForTest();
    terminal.sendInput("\x1b[<32;20;4M");

    expect(frame.scrollOffset).toBe(frame.maxScrollOffset);
    terminal.sendInput("\x1b[<0;20;4m");
    tui.stop();
  });

  it("owns standard keyboard navigation and clamps every boundary", () => {
    const frame = new ScrollFrame({
      columns: 20,
      rows: 4,
      lines: Array.from({ length: 10 }, (_, index) => `row ${index}`),
      scrollbar: "never",
    });

    expect(frame.render(20)).toEqual(["row 0", "row 1", "row 2", "row 3"]);
    expect(frame.handleKey("\x1b[A")).toBe(true);
    expect(frame.scrollOffset).toBe(0);
    expect(frame.handleKey("\x1b[B")).toBe(true);
    expect(frame.scrollOffset).toBe(1);
    expect(frame.handleKey("\x1b[6~")).toBe(true);
    expect(frame.scrollOffset).toBe(4);
    expect(frame.handleKey("\x1b[F")).toBe(true);
    expect(frame.scrollOffset).toBe(6);
    expect(frame.handleKey("\x1b[5~")).toBe(true);
    expect(frame.scrollOffset).toBe(3);
    expect(frame.handleKey("\x1b[H")).toBe(true);
    expect(frame.scrollOffset).toBe(0);
    expect(frame.handleKey("x")).toBe(false);

    frame.setScrollOffset(100);
    expect(frame.scrollOffset).toBe(6);
    frame.setScrollOffset(-100);
    expect(frame.scrollOffset).toBe(0);
  });

  it("scrolls by wheel across the viewport and supports pointer scrollbar jumps", () => {
    const regions: PublishedRegion[] = [];
    const frame = new ScrollFrame({
      columns: 20,
      rows: 4,
      id: "history",
      lines: Array.from({ length: 12 }, (_, index) => `row ${index}`),
    });

    frame.render(20, renderContext(regions, 5, 3));
    const viewport = regions.find((region) => region.id === "history-viewport");
    const scrollbar = regions.find((region) => region.id === "history-scrollbar");
    expect(viewport).toEqual(expect.objectContaining({ row: 5, column: 3, width: 20, height: 4 }));
    expect(scrollbar).toEqual(expect.objectContaining({ row: 5, column: 22, width: 1, height: 4 }));

    viewport?.handlePointer(pointer("scroll", 1));
    expect(frame.scrollOffset).toBe(1);
    scrollbar?.handlePointer(pointer("activate", 3));
    expect(frame.scrollOffset).toBe(frame.maxScrollOffset);
    scrollbar?.handlePointer({ kind: "drag", phase: "move", column: 0, row: 0 });
    expect(frame.scrollOffset).toBe(0);
  });

  it("reconciles stale offsets when rows and content size change", () => {
    const rows = Array.from({ length: 10 }, (_, index) => `row ${index}`);
    const provider = {
      get length(): number {
        return rows.length;
      },
      lineAt: (index: number): string | undefined => rows[index],
    };
    const frame = new ScrollFrame({ columns: 20, rows: 4, lines: provider });

    frame.scrollToEnd();
    expect(frame.scrollOffset).toBe(6);
    frame.renderViewport(20, 8);
    expect(frame.scrollOffset).toBe(2);
    frame.renderViewport(20, 2);
    expect(frame.scrollOffset).toBe(2);
    rows.splice(3);
    expect(frame.renderViewport(20, 6)).toEqual(["row 0", "row 1", "row 2", "", "", ""]);
    expect(frame.scrollOffset).toBe(0);
    expect(frame.maxScrollOffset).toBe(0);
  });

  it("uses child viewport rendering and translates clipped pointer rows", () => {
    const regions: PublishedRegion[] = [];
    const receivedPointers: PointerIntent[] = [];
    const renderViewport = vi.fn<
      (width: number, rows: number, context?: RenderContext) => string[]
    >((width, rows, context): string[] => {
      context?.publish({
        id: "child-action",
        column: 1,
        row: 4,
        width: 2,
        height: 1,
        handlePointer: (intent): void => {
          receivedPointers.push(intent);
        },
      });
      return Array.from({ length: rows }, (_, index) => `child ${index} width ${width}`);
    });
    const child: Component = {
      render: () => ["full render should not be used"],
      renderViewport,
      getContentRows: () => 10,
      invalidate: () => {},
    };
    const frame = new ScrollFrame({
      columns: 20,
      rows: 4,
      child,
      childOwnership: "borrowed",
    });
    frame.setScrollOffset(3);

    const lines = frame.renderViewport(20, 4, renderContext(regions, 7, 2));
    expect(renderViewport).toHaveBeenCalledWith(19, 7, expect.any(Object));
    expect(lines[0]).toContain("child 3 width 19");
    const action = regions.find((region) => region.id === "child-action");
    expect(action).toEqual(expect.objectContaining({ row: 8, column: 3, width: 2, height: 1 }));
    action?.handlePointer(pointer("activate", 0));
    expect(receivedPointers).toEqual([expect.objectContaining({ kind: "activate", row: 0 })]);
  });

  it("clips child regions that cross the viewport start without changing content coordinates", () => {
    const regions: PublishedRegion[] = [];
    const received: PointerIntent[] = [];
    const child: Component = {
      render: () => [],
      renderViewport: (_width, rows, context): string[] => {
        context?.publish({
          id: "crossing",
          column: 0,
          row: 1,
          width: 3,
          height: 4,
          handlePointer: (intent): void => {
            received.push(intent);
          },
        });
        return Array.from({ length: rows }, (_, index) => `${index}`);
      },
      getContentRows: () => 8,
      invalidate: () => {},
    };
    const frame = new ScrollFrame({
      columns: 20,
      rows: 3,
      child,
      childOwnership: "borrowed",
      scrollbar: "never",
    });
    frame.setScrollOffset(3);
    frame.renderViewport(20, 3, renderContext(regions));

    const crossing = regions.find((region) => region.id === "crossing");
    expect(crossing).toEqual(expect.objectContaining({ row: 0, height: 2 }));
    crossing?.handlePointer(pointer("activate", 0));
    expect(received).toEqual([expect.objectContaining({ row: 2 })]);
  });

  it("autoscrolls a clipped child drag beyond either viewport edge", () => {
    const regions: PublishedRegion[] = [];
    const received: PointerIntent[] = [];
    const child: Component = {
      render: () => [],
      renderViewport: (_width, rows, context): string[] => {
        context?.publish({
          id: "drag-selection",
          captureKey: "drag-selection",
          column: 0,
          row: 0,
          width: 10,
          height: rows,
          supportsDrag: true,
          handlePointer: (intent): void => {
            received.push(intent);
          },
        });
        return Array.from({ length: rows }, (_, index) => `${index}`);
      },
      getContentRows: () => 10,
      invalidate: () => {},
    };
    const frame = new ScrollFrame({
      columns: 10,
      rows: 3,
      child,
      childOwnership: "borrowed",
      scrollbar: "never",
    });
    frame.setScrollOffset(3);
    frame.renderViewport(10, 3, renderContext(regions));
    const selection = regions.find((region) => region.id === "drag-selection");

    selection?.handlePointer({ kind: "drag", phase: "move", column: 0, row: -1 });
    expect(frame.scrollOffset).toBe(2);
    selection?.handlePointer({ kind: "drag", phase: "move", column: 0, row: 3 });
    expect(frame.scrollOffset).toBe(3);
    expect(received).toEqual([
      expect.objectContaining({ kind: "drag", row: 2 }),
      expect.objectContaining({ kind: "drag", row: 6 }),
    ]);
  });

  it("keeps ANSI content, hints, and scrollbars safe at narrow widths and short rows", () => {
    const frame = new ScrollFrame({
      columns: 20,
      rows: 3,
      lines: ["\x1b[31malphabet界界界\x1b[0m", "second", "third", "fourth"],
      overflowHint: (state) => `${state.offset + 1}/${state.maxOffset + 1} more content`,
    });

    for (const width of [20, 3, 1, 0]) {
      const lines = frame.renderViewport(width, 3);
      expect(lines).toHaveLength(3);
      for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    }
    expect(frame.renderViewport(20, 1)).toHaveLength(1);
    expect(frame.renderViewport(20, 0)).toEqual([]);
  });

  it("forwards live interaction contracts and owned lifecycle exactly once", () => {
    const legacyInput = vi.fn<(data: string) => void>();
    const typedInput = vi.fn<TuiInputLayer["handleInput"]>();
    const invalidate = vi.fn<() => void>();
    const dispose = vi.fn<() => void>();
    const claim: CancelClaim = {
      rung: "focused-layer",
      isActive: () => true,
      settle: () => {},
    };
    let pointerPolicy: PointerPolicy = "none";
    let wantsKeyRelease = false;
    const layer: TuiInputLayer = {
      get pointerPolicy(): PointerPolicy {
        return pointerPolicy;
      },
      directPointer: true,
      handleInput: typedInput,
    };
    const child: Component = {
      render: () => ["child"],
      handleInput: legacyInput,
      cancelClaim: claim,
      inputLayer: layer,
      get wantsKeyRelease(): boolean {
        return wantsKeyRelease;
      },
      invalidate,
      dispose,
    };
    const frame = new ScrollFrame({
      columns: 20,
      rows: 2,
      child,
      childOwnership: "owned",
    });

    expect(frame.cancelClaim).toBe(claim);
    expect(frame.pointerPolicy).toBe("click-only");
    pointerPolicy = "full";
    wantsKeyRelease = true;
    expect(frame.inputLayer.pointerPolicy).toBe("full");
    expect(frame.wantsKeyRelease).toBe(true);
    frame.handleInput("x");
    frame.inputLayer.handleInput({ type: "key", data: "y" });
    frame.inputLayer.handleInput({
      type: "pointer",
      action: "press",
      button: 0,
      column: 0,
      row: 0,
      rawButton: 0,
      data: "pointer",
    });
    expect(legacyInput).toHaveBeenCalledWith("x");
    expect(typedInput).toHaveBeenCalledTimes(2);
    frame.invalidate();
    frame.dispose();
    frame.dispose();
    expect(invalidate).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("keeps borrowed disposal with the caller and renders an explicit empty state", () => {
    const dispose = vi.fn<() => void>();
    const child: Component = { render: () => [], invalidate: () => {}, dispose };
    const borrowed = new ScrollFrame({
      columns: 20,
      rows: 2,
      child,
      childOwnership: "borrowed",
      emptyState: "nothing here",
    });
    const empty = new ScrollFrame({
      columns: 20,
      rows: 3,
      lines: [],
      emptyState: "nothing here",
    });

    borrowed.dispose();
    expect(dispose).not.toHaveBeenCalled();
    expect(empty.render(20)).toEqual(["nothing here", "", ""]);
    expect(empty.scrollOffset).toBe(0);
    expect(empty.maxScrollOffset).toBe(0);
    empty.inputLayer.handleInput({
      type: "pointer",
      action: "wheel",
      delta: 1,
      column: 0,
      row: 0,
      rawButton: 65,
      data: "wheel",
    });
    expect(empty.scrollOffset).toBe(0);
  });
});

import {
  visibleWidth,
  type CancelClaim,
  type Component,
  type PointerPolicy,
  type RenderContext,
  type RenderedRegion,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import {
  splitPane,
  type SplitPaneChild,
  type SplitPaneChildren,
} from "../src/core/tui/split-pane.ts";

interface RecordedComponent extends Component {
  readonly widths: number[];
  readonly viewports: { width: number; rows: number }[];
}

function recorded(
  label: string,
  options: Partial<Component> = {},
  lines: readonly string[] = [label],
): RecordedComponent {
  const widths: number[] = [];
  const viewports: { width: number; rows: number }[] = [];
  return {
    ...options,
    widths,
    viewports,
    render: (width, context): string[] => {
      widths.push(width);
      context?.publish({
        id: label,
        column: 0,
        row: 0,
        width,
        height: 1,
        handlePointer: () => {},
      });
      return lines.map((line) => `${line}:${width}`);
    },
    renderViewport: (width, rows, context): string[] => {
      widths.push(width);
      viewports.push({ width, rows });
      context?.publish({
        id: label,
        column: 0,
        row: 0,
        width,
        height: 1,
        handlePointer: () => {},
      });
      return Array.from({ length: rows }, (_, index) => `${label}${index}:${width}`);
    },
    invalidate: options.invalidate ?? (() => {}),
  };
}

function regionsAt(
  regions: RenderedRegion[],
  row = 0,
  column = 0,
  bounds: { width: number; height: number }[] = [],
): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: row + region.row, column: column + region.column });
    },
    offset: (moreRows, moreColumns = 0): RenderContext =>
      regionsAt(regions, row + moreRows, column + moreColumns, bounds),
    setBounds: (next): void => {
      bounds.push(next);
    },
  };
}

function children(...panes: SplitPaneChild[]): SplitPaneChildren {
  const [first, second, ...rest] = panes;
  if (first === undefined || second === undefined) throw new Error("two panes are required");
  return [first, second, ...rest];
}

describe("responsive split pane geometry", () => {
  it("stacks below 60 columns and splits at 60 through 200 columns", () => {
    const left = recorded("left");
    const right = recorded("right");
    const layout = splitPane(children({ component: left }, { component: right }));

    expect(layout.layoutMode(20)).toBe("stack");
    expect(layout.render(20)).toEqual(["left:20", "", "right:20"]);
    for (const width of [60, 80, 120, 200]) {
      const lines = layout.render(width);
      expect(layout.layoutMode(width)).toBe("split");
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("left");
      expect(lines[0]).toContain("right");
      expect(visibleWidth(lines[0] ?? "")).toBeLessThanOrEqual(width);
    }
  });

  it("allocates fixed, minimum, and fractional constraints with exact gaps", () => {
    const fixed = recorded("fixed");
    const minimum = recorded("minimum");
    const fraction = recorded("fraction");
    const layout = splitPane(
      children(
        { component: fixed, size: { kind: "fixed", columns: 10 } },
        { component: minimum, size: { kind: "minimum", columns: 20, grow: 1 } },
        { component: fraction, size: { kind: "fraction", fraction: 3, minimum: 1 } },
      ),
      { gap: 2 },
    );

    const [line] = layout.render(80);
    expect(fixed.widths).toEqual([10]);
    expect(minimum.widths).toEqual([31]);
    expect(fraction.widths).toEqual([35]);
    expect(visibleWidth(line ?? "")).toBeLessThanOrEqual(80);
    expect(line).toContain("  minimum");
    expect(line).toContain("  fraction");
  });

  it("falls back to a full-width stack when hard minimums cannot fit", () => {
    const left = recorded("left");
    const right = recorded("right");
    const layout = splitPane(
      children(
        { component: left, size: { kind: "minimum", columns: 40 } },
        { component: right, size: { kind: "fixed", columns: 30 } },
      ),
      { breakpoint: 60, gap: 2 },
    );

    expect(layout.layoutMode(60)).toBe("stack");
    expect(layout.render(60)).toEqual(["left:60", "", "", "right:60"]);
    expect(left.widths).toEqual([60]);
    expect(right.widths).toEqual([60]);
  });

  it("can collapse a narrow layout to only its active pane", () => {
    const layout = splitPane(
      children({ component: recorded("left") }, { component: recorded("right") }),
      { activePane: 1, narrowMode: "active" },
    );

    expect(layout.layoutMode(20)).toBe("active");
    expect(layout.render(20)).toEqual(["right:20"]);
  });

  it("recomputes constraints on every resize without stale widths", () => {
    const left = recorded("left");
    const right = recorded("right");
    const layout = splitPane(
      children(
        { component: left, size: { kind: "fraction", fraction: 1 } },
        { component: right, size: { kind: "fraction", fraction: 3 } },
      ),
      { gap: 1 },
    );

    for (const width of [80, 120, 200, 20, 60]) layout.render(width);
    expect(left.widths).toEqual([20, 30, 50, 20, 15]);
    expect(right.widths).toEqual([59, 89, 149, 20, 44]);
  });
});

describe("responsive split pane interaction", () => {
  it("cycles focus and routes keyboard input only to the active pane", () => {
    const leftInput = vi.fn<(data: string) => void>();
    const rightInput = vi.fn<(data: string) => void>();
    const focus = vi.fn<(pane: string, focused: boolean) => void>();
    const left = recorded("left", { handleInput: leftInput });
    const right = recorded("right", { handleInput: rightInput });
    const layout = splitPane(
      children(
        { component: left, onFocusChange: (active) => focus("left", active) },
        { component: right, onFocusChange: (active) => focus("right", active) },
      ),
    );

    layout.handleInput?.("a");
    layout.handleInput?.("\t");
    layout.handleInput?.("b");
    layout.handleInput?.("\u001b[Z");
    layout.handleInput?.("c");
    expect(leftInput).toHaveBeenCalledTimes(2);
    expect(leftInput).toHaveBeenNthCalledWith(1, "a");
    expect(leftInput).toHaveBeenNthCalledWith(2, "c");
    expect(rightInput).toHaveBeenCalledOnce();
    expect(rightInput).toHaveBeenCalledWith("b");
    expect(layout.activePaneIndex).toBe(0);
    expect(focus.mock.calls).toEqual([
      ["left", true],
      ["right", false],
      ["left", false],
      ["right", true],
      ["right", false],
      ["left", true],
    ]);
  });

  it("keeps typed input, pointer policy, key release, and cancellation live", () => {
    const leftTyped = vi.fn<TuiInputLayer["handleInput"]>();
    const rightTyped = vi.fn<TuiInputLayer["handleInput"]>();
    const leftSettle = vi.fn<CancelClaim["settle"]>();
    const rightSettle = vi.fn<CancelClaim["settle"]>();
    let leftPolicy: PointerPolicy = "click-only";
    const leftClaim: CancelClaim = {
      rung: "focused-layer",
      isActive: () => true,
      settle: leftSettle,
    };
    const rightClaim: CancelClaim = {
      rung: "request",
      isActive: () => true,
      settle: rightSettle,
    };
    const leftLayer: TuiInputLayer = {
      get pointerPolicy(): PointerPolicy {
        return leftPolicy;
      },
      handleInput: leftTyped,
    };
    const rightLayer: TuiInputLayer = {
      pointerPolicy: "full",
      wantsKeyRelease: true,
      directPointer: true,
      handleInput: rightTyped,
    };
    const layout = splitPane(
      children(
        { component: recorded("left", { cancelClaim: leftClaim, inputLayer: leftLayer }) },
        { component: recorded("right", { cancelClaim: rightClaim, inputLayer: rightLayer }) },
      ),
    );

    expect(layout.cancelClaim.rung).toBe(leftClaim.rung);
    expect(layout.cancelClaim.isActive()).toBe(true);
    layout.cancelClaim.settle({ kind: "keyboard", data: "escape" });
    expect(leftSettle).toHaveBeenCalledOnce();
    expect(layout.pointerPolicy).toBe("click-only");
    expect(layout.inputLayer.pointerPolicy).toBe("click-only");
    leftPolicy = "full";
    expect(layout.inputLayer.pointerPolicy).toBe("full");
    layout.inputLayer.handleInput({ type: "key", data: "x" });
    expect(leftTyped).toHaveBeenCalledWith({ type: "key", data: "x" });
    layout.inputLayer.handleInput({ type: "key", data: "\t" });
    expect(layout.cancelClaim.rung).toBe(rightClaim.rung);
    layout.cancelClaim.settle({ kind: "keyboard", data: "escape" });
    expect(rightSettle).toHaveBeenCalledOnce();
    expect(layout.pointerPolicy).toBe("full");
    expect(layout.wantsKeyRelease).toBe(true);
    expect(layout.inputLayer.directPointer).toBe(true);
    layout.inputLayer.handleInput({
      type: "pointer",
      action: "press",
      button: 0,
      rawButton: 0,
      column: 10,
      row: 2,
      data: "pointer",
    });
    expect(rightTyped).toHaveBeenCalledOnce();
  });

  it("offsets child regions and focuses the pane that receives pointer intent", () => {
    const regions: RenderedRegion[] = [];
    const left = recorded("left");
    const right = recorded("right");
    const layout = splitPane(children({ component: left }, { component: right }), { gap: 2 });

    layout.render(80, regionsAt(regions, 3, 5));
    expect(regions).toEqual([
      expect.objectContaining({ id: "left", row: 3, column: 5, width: 39 }),
      expect.objectContaining({ id: "right", row: 3, column: 46, width: 39 }),
    ]);
    regions[1]?.handlePointer({ kind: "hover", column: 0, row: 0 });
    expect(layout.activePaneIndex).toBe(1);

    const stacked: RenderedRegion[] = [];
    layout.render(20, regionsAt(stacked, 2, 4));
    expect(stacked).toEqual([
      expect.objectContaining({ id: "left", row: 2, column: 4, width: 20 }),
      expect.objectContaining({ id: "right", row: 5, column: 4, width: 20 }),
    ]);
  });

  it("advertises the strongest rendered pane policy until pointer focus transfers", () => {
    const regions: RenderedRegion[] = [];
    const left = recorded("left", { pointerPolicy: "none" });
    const right = recorded("right", { pointerPolicy: "full" });
    const layout = splitPane(children({ component: left }, { component: right }), {
      narrowMode: "active",
    });

    layout.render(80, regionsAt(regions));
    expect(layout.pointerPolicy).toBe("full");
    regions[1]?.handlePointer({ kind: "hover", column: 0, row: 0 });
    expect(layout.activePaneIndex).toBe(1);

    layout.setActivePane(0);
    layout.render(20);
    expect(layout.pointerPolicy).toBe("none");
  });
});

describe("responsive split pane viewport and lifecycle", () => {
  it("uses viewport rendering, bounds output rows, and collapses to active when too short", () => {
    const first = recorded("first");
    const second = recorded("second");
    const third = recorded("third");
    const layout = splitPane(
      children({ component: first }, { component: second }, { component: third }),
      { activePane: 1, gap: 1 },
    );

    expect(layout.renderViewport(20, 8)).toHaveLength(8);
    expect(first.viewports).toEqual([{ width: 20, rows: 2 }]);
    expect(second.viewports).toEqual([{ width: 20, rows: 2 }]);
    expect(third.viewports).toEqual([{ width: 20, rows: 2 }]);
    expect(layout.layoutMode(20, 2)).toBe("active");
    expect(layout.renderViewport(20, 2)).toEqual(["second0:20", "second1:20"]);
    expect(layout.renderViewport(20, 0)).toEqual([]);
    expect(layout.renderViewport(60, 1)).toHaveLength(1);
  });

  it("is width-safe and deterministic for tiny or invalid terminals", () => {
    const left = recorded("very long left content");
    const right = recorded("very long right content");
    const layout = splitPane(children({ component: left }, { component: right }));

    for (const width of [Number.NaN, -1, 0, 1, 2, 20]) {
      const lines = layout.renderViewport(width, 3);
      const safeWidth = Number.isFinite(width) && width > 0 ? Math.floor(width) : 1;
      expect(lines.length).toBeLessThanOrEqual(3);
      for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(safeWidth);
    }
  });

  it("disposes only owned children, once, while invalidating every child", () => {
    const ownedDispose = vi.fn<() => void>();
    const borrowedDispose = vi.fn<() => void>();
    const ownedInvalidate = vi.fn<() => void>();
    const borrowedInvalidate = vi.fn<() => void>();
    const owned = recorded("owned", { dispose: ownedDispose, invalidate: ownedInvalidate });
    const borrowed = recorded("borrowed", {
      dispose: borrowedDispose,
      invalidate: borrowedInvalidate,
    });
    const layout = splitPane(
      children(
        { component: owned, ownership: "owned" },
        { component: borrowed, ownership: "borrowed" },
        { component: owned, ownership: "owned" },
      ),
    );

    layout.invalidate();
    layout.dispose();
    layout.dispose();
    expect(ownedInvalidate).toHaveBeenCalledTimes(2);
    expect(borrowedInvalidate).toHaveBeenCalledOnce();
    expect(ownedDispose).toHaveBeenCalledOnce();
    expect(borrowedDispose).not.toHaveBeenCalled();
  });
});

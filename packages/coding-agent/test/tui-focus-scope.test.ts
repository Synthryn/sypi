import {
  type CancelClaim,
  type Component,
  type Focusable,
  type PointerPolicy,
  type RenderContext,
  type RenderedRegion,
  type TuiInputEvent,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import { FocusScope, type FocusScopeRenderHook } from "../src/core/tui/focus-scope.ts";

const TAB = "\t";
const BACKTAB = "\u001b[Z";

function renderContext(regions: RenderedRegion[], row = 0, column = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: row + region.row, column: column + region.column });
    },
    offset: (rows, columns = 0): RenderContext =>
      renderContext(regions, row + rows, column + columns),
  };
}

function component(
  label: string,
  options: Partial<Component & Focusable> = {},
): Component & Partial<Focusable> {
  return {
    render: (width): string[] => [label.slice(0, width)],
    invalidate: () => {},
    ...options,
  };
}

function renderingChild(id: string, rows: number): Component {
  return {
    invalidate: () => {},
    render: (width, context): string[] => {
      context?.publish({
        id,
        column: 0,
        row: 0,
        width,
        height: 1,
        handlePointer: () => {},
      });
      return Array.from({ length: rows }, () => id);
    },
  };
}

const framedChild: FocusScopeRenderHook = (child, state, width, context): string[] => [
  state.focused ? "active" : "selected",
  ...child.render(Math.max(1, width - 2), context?.offset(1, 1)),
];

describe("FocusScope", () => {
  it("cycles focus with tab and backtab while trapping one or zero children", () => {
    const changes: number[] = [];
    const first = component("first", { focused: false });
    const second = component("second", { focused: false });
    const scope = new FocusScope([first, second], {
      childOwnership: "borrowed",
      initialFocus: 99,
      onActiveChange: (index) => changes.push(index),
    });
    scope.focused = true;

    expect(scope.activeIndex).toBe(1);
    expect(first.focused).toBe(false);
    expect(second.focused).toBe(true);
    scope.handleInput(TAB);
    expect(scope.activeIndex).toBe(0);
    scope.handleInput(BACKTAB);
    expect(scope.activeIndex).toBe(1);
    expect(changes).toEqual([0, 1]);

    const only = new FocusScope([component("only")], { childOwnership: "borrowed" });
    only.handleInput(TAB);
    only.handleInput(BACKTAB);
    expect(only.activeIndex).toBe(0);

    const empty = new FocusScope([], { childOwnership: "borrowed", initialFocus: Number.NaN });
    empty.handleInput(TAB);
    expect(empty.activeIndex).toBe(-1);
    expect(empty.activeChild).toBeUndefined();
    expect(empty.setActive(10)).toBe(false);
    expect(empty.render(1)).toEqual([]);
  });

  it("routes ordinary and reserved control keys only to the active child", () => {
    const firstInput = vi.fn<(data: string) => void>();
    const secondInput = vi.fn<(data: string) => void>();
    const scope = new FocusScope(
      [
        component("first", { handleInput: firstInput }),
        component("second", { handleInput: secondInput }),
      ],
      { childOwnership: "borrowed" },
    );

    scope.handleInput("a");
    scope.handleInput("\u0003");
    scope.handleInput("\u001a");
    scope.handleInput(TAB);
    scope.handleInput("b");

    expect(firstInput.mock.calls).toEqual([["a"], ["\u0003"], ["\u001a"]]);
    expect(secondInput).toHaveBeenCalledExactlyOnceWith("b");
  });

  it("routes typed keyboard and pointer input only through the active child", () => {
    const firstEvents: TuiInputEvent[] = [];
    const secondEvents: TuiInputEvent[] = [];
    const firstLayer: TuiInputLayer = {
      pointerPolicy: "full",
      handleInput: (event) => firstEvents.push(event),
    };
    const secondLayer: TuiInputLayer = {
      pointerPolicy: "click-only",
      handleInput: (event) => secondEvents.push(event),
    };
    const scope = new FocusScope(
      [
        component("first", { inputLayer: firstLayer }),
        component("second", { inputLayer: secondLayer }),
      ],
      { childOwnership: "borrowed" },
    );
    const pointer = {
      type: "pointer" as const,
      action: "press" as const,
      button: 0,
      column: 2,
      row: 3,
      rawButton: 0,
      data: "pointer",
    };

    scope.inputLayer?.handleInput({ type: "key", data: "a" });
    scope.inputLayer?.handleInput(pointer);
    scope.inputLayer?.handleInput({ type: "key", data: TAB });
    scope.inputLayer?.handleInput(pointer);

    expect(firstEvents).toEqual([{ type: "key", data: "a" }, pointer]);
    expect(secondEvents).toEqual([pointer]);
    expect(scope.activeIndex).toBe(1);
  });

  it("hands focus to the child targeted by a rendered pointer region", () => {
    const observedFocus: boolean[] = [];
    const makeChild = (label: string): Component & Focusable => {
      const focusable: Component & Focusable = {
        focused: false,
        invalidate: () => {},
        render: (_width, context): string[] => {
          context?.publish({
            id: label,
            column: 0,
            row: 0,
            width: 1,
            height: 1,
            handlePointer: () => observedFocus.push(focusable.focused),
          });
          return [label];
        },
      };
      return focusable;
    };
    const first = makeChild("a");
    const child = makeChild("b");
    const regions: RenderedRegion[] = [];
    const scope = new FocusScope([first, child], { childOwnership: "borrowed" });
    scope.focused = true;
    scope.render(1, renderContext(regions));

    regions[1]?.handlePointer({ kind: "hover", column: 0, row: 1 });
    expect(scope.activeIndex).toBe(1);
    expect(observedFocus).toEqual([true]);
    regions[0]?.handlePointer({ kind: "activate", column: 0, row: 0, copyMode: true });
    expect(scope.activeIndex).toBe(1);
    regions[0]?.handlePointer({ kind: "dismiss", column: 0, row: 0 });
    expect(scope.activeIndex).toBe(1);
  });

  it("keeps a rendered inactive child's stronger pointer route available for focus transfer", () => {
    const regions: RenderedRegion[] = [];
    const first = component("keyboard", { pointerPolicy: "none" });
    const second = component("pointer", {
      pointerPolicy: "full",
      render: (_width, context): string[] => {
        context?.publish({
          id: "pointer-child",
          column: 0,
          row: 0,
          width: 1,
          height: 1,
          handlePointer: () => {},
        });
        return ["pointer"];
      },
    });
    const scope = new FocusScope([first, second], { childOwnership: "borrowed" });
    scope.focused = true;
    scope.render(8, renderContext(regions));

    expect(scope.pointerPolicy).toBe("full");
    regions[0]?.handlePointer({ kind: "hover", column: 0, row: 1 });
    expect(scope.activeIndex).toBe(1);
  });

  it("keeps render hooks and nested pointer regions on structural context offsets", () => {
    const regions: RenderedRegion[] = [];
    const scope = new FocusScope([renderingChild("one", 2), renderingChild("two", 1)], {
      childOwnership: "borrowed",
      renderActive: framedChild,
    });
    scope.focused = true;

    expect(scope.render(6, renderContext(regions))).toEqual(["active", "one", "one", "two"]);
    expect(regions).toEqual([
      expect.objectContaining({ id: "one", row: 1, column: 1, width: 4 }),
      expect.objectContaining({ id: "two", row: 3, column: 0, width: 6 }),
    ]);
  });

  it("forwards a viewport budget to the active child", () => {
    const renderViewport = vi.fn<(width: number, rows: number) => string[]>((_width, rows) =>
      Array.from({ length: rows }, (_, index) => `row ${index}`),
    );
    const child: Component = {
      render: () => Array.from({ length: 20 }, () => "unbounded"),
      renderViewport,
      invalidate: () => {},
    };
    const scope = new FocusScope([child], { childOwnership: "borrowed" });

    expect(scope.renderViewport?.(20, 4)).toEqual(["row 0", "row 1", "row 2", "row 3"]);
    expect(renderViewport).toHaveBeenCalledWith(20, 4, undefined);
  });

  it("exposes only the active child's live cancellation and input policies", () => {
    let firstPolicy: PointerPolicy = "click-only";
    let wantsRelease = false;
    const firstClaim: CancelClaim = {
      rung: "focused-layer",
      isActive: () => true,
      settle: () => {},
    };
    const secondClaim: CancelClaim = {
      rung: "navigation",
      isActive: () => true,
      settle: () => {},
    };
    const firstLayer: TuiInputLayer = {
      get pointerPolicy(): PointerPolicy {
        return firstPolicy;
      },
      get wantsKeyRelease(): boolean {
        return wantsRelease;
      },
      handleInput: () => {},
    };
    const scope = new FocusScope(
      [
        component("first", { cancelClaim: firstClaim, inputLayer: firstLayer }),
        component("second", {
          cancelClaim: secondClaim,
          pointerPolicy: "full",
          wantsKeyRelease: true,
        }),
      ],
      { childOwnership: "borrowed" },
    );
    const layer = scope.inputLayer;

    expect(scope.cancelClaim).toBe(firstClaim);
    expect(scope.pointerPolicy).toBe("click-only");
    expect(layer?.pointerPolicy).toBe("click-only");
    expect(scope.wantsKeyRelease).toBe(false);
    firstPolicy = "full";
    wantsRelease = true;
    expect(scope.pointerPolicy).toBe("full");
    expect(layer?.pointerPolicy).toBe("full");
    expect(layer?.wantsKeyRelease).toBe(true);

    scope.setActive(1);
    expect(scope.cancelClaim).toBe(secondClaim);
    expect(scope.inputLayer).toBeUndefined();
    expect(scope.pointerPolicy).toBe("full");
    expect(scope.wantsKeyRelease).toBe(true);
  });

  it("invalidates unique children and disposes owned children once", () => {
    const invalidate = vi.fn<() => void>();
    const dispose = vi.fn<() => void>();
    const owned = component("owned", { focused: false, invalidate, dispose });
    const scope = new FocusScope([owned, owned], { childOwnership: "owned" });
    scope.focused = true;

    scope.invalidate();
    scope.dispose();
    scope.dispose();

    expect(invalidate).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
    expect(scope.focused).toBe(false);
    expect(owned.focused).toBe(false);
    expect(scope.setActive(1)).toBe(false);

    const borrowedDispose = vi.fn<() => void>();
    const borrowed = new FocusScope([component("borrowed", { dispose: borrowedDispose })], {
      childOwnership: "borrowed",
    });
    borrowed.dispose();
    borrowed.dispose();
    expect(borrowedDispose).not.toHaveBeenCalled();
  });

  it("normalizes invalid focus and width values without widening narrow renders", () => {
    const widths: number[] = [];
    const narrow = component("narrow", {
      render: (width): string[] => {
        widths.push(width);
        return ["x".repeat(width)];
      },
    });
    const scope = new FocusScope([narrow, component("next")], {
      childOwnership: "borrowed",
      initialFocus: Number.NaN,
    });

    expect(scope.activeIndex).toBe(0);
    expect(scope.render(Number.NaN)[0]).toBe("x");
    expect(scope.render(1)[0]).toBe("x");
    expect(widths).toEqual([1, 1]);
    expect(scope.setActive(Number.POSITIVE_INFINITY)).toBe(false);
    expect(scope.setActive(-10)).toBe(false);
  });
});

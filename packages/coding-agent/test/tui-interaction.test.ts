import type { Component, RenderContext, RenderedRegion } from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import { composeComponent } from "../src/core/tui/interaction.ts";

function contextAt(regions: RenderedRegion[], row = 0, column = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: row + region.row, column: column + region.column });
    },
    offset: (moreRows, moreColumns = 0): RenderContext =>
      contextAt(regions, row + moreRows, column + moreColumns),
  };
}

describe("core/tui interaction composition", () => {
  it("forwards optional interaction fields and keeps pointer policy live", () => {
    const handleInput = vi.fn<(data: string) => void>();
    const handleTypedInput = vi.fn<NonNullable<Component["inputLayer"]>["handleInput"]>();
    const invalidate = vi.fn<() => void>();
    const dispose = vi.fn<() => void>();
    const activeClaim: NonNullable<Component["cancelClaim"]> = {
      rung: "focused-layer",
      isActive: () => true,
      settle: () => {},
    };
    const activeInputLayer: NonNullable<Component["inputLayer"]> = {
      pointerPolicy: "full",
      handleInput: handleTypedInput,
    };
    let cancelClaim: Component["cancelClaim"];
    let inputLayer: Component["inputLayer"];
    let pointerPolicy: Component["pointerPolicy"];
    let wantsKeyRelease: Component["wantsKeyRelease"];
    const child: Component = {
      render: (width): string[] => [`body ${width}`],
      renderViewport: (width, rows): string[] => [`viewport ${width}x${rows}`],
      handleInput,
      get cancelClaim(): Component["cancelClaim"] {
        return cancelClaim;
      },
      get inputLayer(): Component["inputLayer"] {
        return inputLayer;
      },
      get pointerPolicy(): Component["pointerPolicy"] {
        return pointerPolicy;
      },
      get wantsKeyRelease(): Component["wantsKeyRelease"] {
        return wantsKeyRelease;
      },
      invalidate,
      dispose,
    };
    const wrapped = composeComponent(child, { childOwnership: "owned" });

    expect(wrapped.render(20)).toEqual(["body 20"]);
    expect(wrapped.renderViewport?.(20, 5)).toEqual(["viewport 20x5"]);
    expect(wrapped.cancelClaim).toBeUndefined();
    expect(wrapped.inputLayer).toBeUndefined();
    expect(wrapped.pointerPolicy).toBeUndefined();
    expect(wrapped.wantsKeyRelease).toBeUndefined();
    wrapped.handleInput?.("x");
    expect(handleInput).toHaveBeenCalledWith("x");

    cancelClaim = activeClaim;
    inputLayer = activeInputLayer;
    pointerPolicy = "full";
    wantsKeyRelease = true;
    expect(wrapped.cancelClaim).toBe(activeClaim);
    expect(wrapped.inputLayer).toBe(activeInputLayer);
    expect(wrapped.pointerPolicy).toBe("full");
    expect(wrapped.wantsKeyRelease).toBe(true);
    wrapped.inputLayer?.handleInput({ type: "key", data: "y" });
    expect(handleTypedInput).toHaveBeenCalledWith({ type: "key", data: "y" });
  });

  it("composes viewport rendering with child context offsets", () => {
    const regions: RenderedRegion[] = [];
    const render = vi.fn<(width: number, context?: RenderContext) => string[]>(() => ["full"]);
    const renderViewport = vi.fn<
      (width: number, rows: number, context?: RenderContext) => string[]
    >((width: number, rows: number, context?: RenderContext): string[] => {
      context?.publish({
        id: "choice",
        column: 0,
        row: 0,
        width,
        height: 1,
        handlePointer: () => {},
      });
      return [`viewport ${width}x${rows}`];
    });
    const child: Component = { render, renderViewport, invalidate: () => {} };
    const wrapped = composeComponent(child, {
      childOwnership: "borrowed",
      render: (view, width, context): string[] => [
        "frame",
        ...view.render(Math.max(1, width - 2), context?.offset(1, 2)),
      ],
    });

    expect(wrapped.renderViewport?.(8, 4, contextAt(regions))).toEqual(["frame", "viewport 6x4"]);
    expect(render).not.toHaveBeenCalled();
    expect(renderViewport).toHaveBeenCalledOnce();
    expect(regions).toEqual([
      expect.objectContaining({ id: "choice", row: 1, column: 2, width: 6, height: 1 }),
    ]);
  });

  it("supports explicit viewport row composition", () => {
    const renderViewport = vi.fn<(width: number, rows: number) => string[]>(
      (width, rows): string[] => [`${width}x${rows}`],
    );
    const child: Component = {
      render: () => ["full"],
      renderViewport,
      invalidate: () => {},
    };
    const wrapped = composeComponent(child, {
      childOwnership: "borrowed",
      renderViewport: (view, width, rows, context): string[] =>
        view.renderViewport(Math.max(1, width - 2), Math.max(1, rows - 2), context),
    });

    expect(wrapped.renderViewport?.(1, 1)).toEqual(["1x1"]);
    expect(renderViewport).toHaveBeenCalledWith(1, 1, undefined);
  });

  it("invalidates through nested wrappers and disposes owned children once", () => {
    const invalidate = vi.fn<() => void>();
    const dispose = vi.fn<() => void>();
    const child: Component = { render: () => [], invalidate, dispose };
    const inner = composeComponent(child, { childOwnership: "owned" });
    const outer = composeComponent(inner, { childOwnership: "owned" });

    outer.invalidate();
    expect(invalidate).toHaveBeenCalledOnce();
    outer.dispose?.();
    outer.dispose?.();
    inner.dispose?.();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("leaves borrowed disposal with the caller", () => {
    const dispose = vi.fn<() => void>();
    const child: Component = { render: () => [], invalidate: () => {}, dispose };
    const wrapped = composeComponent(child, { childOwnership: "borrowed" });

    expect(typeof wrapped.dispose).toBe("undefined");
    expect(dispose).not.toHaveBeenCalled();
  });

  it("preserves narrow widths and the original render context", () => {
    const regions: RenderedRegion[] = [];
    const context = contextAt(regions);
    const render = vi.fn<(width: number, received?: RenderContext) => string[]>(
      (width, received): string[] => {
        expect(received).toBe(context);
        return ["x".repeat(width)];
      },
    );
    const child: Component = { render, invalidate: () => {} };
    const wrapped = composeComponent(child, { childOwnership: "borrowed" });

    expect(wrapped.render(1, context)).toEqual(["x"]);
    expect(render).toHaveBeenCalledWith(1, context);
    expect(typeof wrapped.renderViewport).toBe("undefined");
  });
});

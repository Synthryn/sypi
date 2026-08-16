import {
  type Component,
  type RenderContext,
  type RenderedBounds,
  type RenderedRegion,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import {
  boardShell,
  resolveBoardShellRowBudget,
  type BoardShellState,
} from "../src/core/tui/board-shell.ts";

interface RecordedBounds extends RenderedBounds {
  readonly row: number;
  readonly column: number;
  readonly anchor: object | undefined;
}

function contextAt(
  regions: RenderedRegion[],
  bounds: RecordedBounds[],
  row = 0,
  column = 0,
): RenderContext {
  return {
    publish: (published): void => {
      regions.push({
        ...published,
        row: row + published.row,
        column: column + published.column,
      });
    },
    offset: (moreRows, moreColumns = 0): RenderContext =>
      contextAt(regions, bounds, row + moreRows, column + moreColumns),
    setBounds: (value, anchor): void => {
      bounds.push({ ...value, row, column, anchor });
    },
  };
}

function region(id: string, row = 0, column = 0): RenderedRegion {
  return {
    id,
    row,
    column,
    width: 3,
    height: 1,
    handlePointer: () => {},
  };
}

describe("core/tui board shell", () => {
  it("composes width-safe standalone chrome and line-builder content", () => {
    const shell = boardShell({
      title: "a deliberately long board title",
      header: (width) => [`header ${width}`],
      body: (width) => [`body ${width} ${"x".repeat(40)}`],
      footer: () => ["footer status"],
      legend: () => ["enter open · esc close"],
    });

    const lines = shell.render(20);
    expect(lines).toHaveLength(5);
    expect(lines.join("\n")).toContain("header 20");
    expect(lines.join("\n")).toContain("footer status");
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(20);
  });

  it("budgets anchored body rows and preserves region and bounds offsets", () => {
    const regions: RenderedRegion[] = [];
    const bounds: RecordedBounds[] = [];
    const anchor = {};
    const renderViewport = vi.fn<
      (width: number, rows: number, context?: RenderContext) => string[]
    >((width, rows, context): string[] => {
      context?.publish(region("body", 0, 2));
      context?.setBounds?.({ width: 5, height: 1 }, anchor);
      return [`body ${width}x${rows}`, "body two"];
    });
    const body: Component = {
      render: () => ["body"],
      renderViewport,
      invalidate: () => {},
    };
    const shell = boardShell({
      title: "jobs",
      header: (_width, context) => {
        context?.publish(region("header"));
        return ["header"];
      },
      body,
      footer: (_width, context) => {
        context?.publish(region("footer"));
        return ["footer"];
      },
      legend: (_width, context) => {
        context?.publish(region("legend"));
        return ["esc close"];
      },
    });

    const lines = shell.renderViewport(20, 8, contextAt(regions, bounds, 5, 3));
    expect(renderViewport).toHaveBeenCalledWith(20, 4, expect.any(Object));
    expect(lines).toEqual(["jobs", "header", "body 20x4", "body two", "footer", "esc close"]);
    expect(regions).toEqual([
      expect.objectContaining({ id: "header", row: 6, column: 3 }),
      expect.objectContaining({ id: "body", row: 7, column: 5 }),
      expect.objectContaining({ id: "footer", row: 9, column: 3 }),
      expect.objectContaining({ id: "legend", row: 10, column: 3 }),
    ]);
    expect(bounds).toEqual([{ width: 5, height: 1, row: 7, column: 3, anchor }]);
  });

  it("centers natural content without turning the shell into a modal", () => {
    const regions: RenderedRegion[] = [];
    const render = vi.fn<(width: number, context?: RenderContext) => string[]>(
      (_width, context): string[] => {
        context?.publish(region("body"));
        return ["body"];
      },
    );
    const renderViewport = vi.fn<(width: number, rows: number) => string[]>(() => ["viewport"]);
    const shell = boardShell({
      title: "title",
      body: { render, renderViewport, invalidate: () => {} },
      legend: () => ["esc close"],
      placement: "centered",
    });

    const lines = shell.renderViewport(20, 7, contextAt(regions, []));
    expect(lines).toEqual(["", "", "title", "body", "esc close", "", ""]);
    expect(render).toHaveBeenCalledWith(20, expect.any(Object));
    expect(renderViewport).not.toHaveBeenCalled();
    expect(regions).toEqual([expect.objectContaining({ id: "body", row: 3, column: 0 })]);
  });

  it("pins trailing chrome in full placement and fills the viewport", () => {
    const renderViewport = vi.fn<(width: number, rows: number) => string[]>(() => ["body"]);
    const shell = boardShell({
      title: "title",
      header: () => ["header"],
      body: { render: () => ["body"], renderViewport, invalidate: () => {} },
      footer: () => ["status"],
      legend: () => ["esc close"],
      placement: "full",
    });

    const lines = shell.renderViewport(20, 8);
    expect(renderViewport).toHaveBeenCalledWith(20, 4, undefined);
    expect(lines).toEqual(["title", "header", "body", "", "", "", "status", "esc close"]);
  });

  it("switches state slots and keeps active interaction authority live", () => {
    let state: BoardShellState = { kind: "ready" };
    const readyInput = vi.fn<(data: string) => void>();
    const errorInput = vi.fn<(data: string) => void>();
    const typedInput = vi.fn<NonNullable<Component["inputLayer"]>["handleInput"]>();
    const readyClaim: NonNullable<Component["cancelClaim"]> = {
      rung: "focused-layer",
      isActive: () => true,
      settle: () => {},
    };
    const errorClaim: NonNullable<Component["cancelClaim"]> = {
      rung: "request",
      isActive: () => true,
      settle: () => {},
    };
    const readyLayer: NonNullable<Component["inputLayer"]> = {
      pointerPolicy: "click-only",
      handleInput: typedInput,
    };
    const errorLayer: NonNullable<Component["inputLayer"]> = {
      pointerPolicy: "full",
      wantsKeyRelease: true,
      handleInput: typedInput,
    };
    const ready: Component = {
      render: () => ["ready"],
      handleInput: readyInput,
      cancelClaim: readyClaim,
      inputLayer: readyLayer,
      pointerPolicy: "click-only",
      wantsKeyRelease: false,
      invalidate: () => {},
    };
    const failed: Component = {
      render: () => ["failed"],
      handleInput: errorInput,
      cancelClaim: errorClaim,
      inputLayer: errorLayer,
      pointerPolicy: "full",
      wantsKeyRelease: true,
      invalidate: () => {},
    };
    const shell = boardShell({
      body: ready,
      error: failed,
      state: () => state,
    });

    expect(shell.render(20)).toEqual(["ready"]);
    expect(shell.cancelClaim).toBe(readyClaim);
    expect(shell.inputLayer).toBe(readyLayer);
    expect(shell.pointerPolicy).toBe("click-only");
    expect(shell.wantsKeyRelease).toBe(false);
    shell.handleInput?.("j");
    state = { kind: "error", message: "network failed" };
    shell.invalidate();
    expect(shell.render(20)).toEqual(["failed"]);
    expect(shell.cancelClaim).toBe(errorClaim);
    expect(shell.inputLayer).toBe(errorLayer);
    expect(shell.pointerPolicy).toBe("full");
    expect(shell.wantsKeyRelease).toBe(true);
    shell.handleInput?.("r");
    expect(readyInput).toHaveBeenCalledWith("j");
    expect(errorInput).toHaveBeenCalledWith("r");
  });

  it("provides useful default empty, loading, and error rows", () => {
    let state: BoardShellState = { kind: "empty" };
    const shell = boardShell({ body: () => ["ready"], state: () => state });

    expect(shell.render(20)).toEqual(["nothing here"]);
    state = { kind: "loading", message: "models: loading" };
    shell.invalidate();
    expect(shell.render(20)).toEqual(["models: loading"]);
    state = { kind: "error", message: "models: unavailable" };
    shell.invalidate();
    expect(shell.render(20)).toEqual(["models: unavailable"]);
  });

  it("owns child lifecycle by default and can borrow it explicitly", () => {
    const invalidate = vi.fn<() => void>();
    const dispose = vi.fn<() => void>();
    const child: Component = { render: () => ["body"], invalidate, dispose };
    const owned = boardShell({ body: child, empty: child });

    owned.invalidate();
    owned.dispose?.();
    owned.dispose?.();
    expect(invalidate).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();

    const borrowed = boardShell({ body: child, childOwnership: "borrowed" });
    borrowed.dispose?.();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("keeps title, legend, and a body row under constrained heights", () => {
    expect(resolveBoardShellRowBudget(3, { title: 1, header: 2, footer: 1, legend: 1 }, 1)).toEqual(
      { viewport: 3, title: 1, header: 0, body: 1, footer: 0, legend: 1 },
    );
    expect(resolveBoardShellRowBudget(8, { title: 1, header: 2, footer: 1, legend: 1 }, 1)).toEqual(
      { viewport: 8, title: 1, header: 2, body: 3, footer: 1, legend: 1 },
    );
    expect(
      resolveBoardShellRowBudget(Number.NaN, {
        title: 1,
        header: 1,
        footer: 1,
        legend: 1,
      }),
    ).toEqual({ viewport: 0, title: 0, header: 0, body: 0, footer: 0, legend: 0 });
  });
});

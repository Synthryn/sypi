import {
  type CancelClaim,
  type Component,
  type PointerPolicy,
  type RenderContext,
  type RenderedRegion,
  type TuiInputLayer,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import {
  modalComponent,
  resolveModalGeometry,
  type ModalGeometry,
  type ModalSize,
} from "../src/core/tui/modal.ts";
import { loadThemeFromPath, type Theme } from "../src/modes/interactive/theme/theme.ts";

const THEME_PATH = new URL("../src/modes/interactive/theme/dark.json", import.meta.url);

const theme = {
  fg: (_color: string, text: string): string => text,
  bg: (_color: string, text: string): string => text,
  bold: (text: string): string => text,
  surface: (_color: string, text: string): string => text,
} as Theme;

function geometry(size: ModalSize, columns: number, rows = 40): ModalGeometry {
  return resolveModalGeometry(size, { columns, rows });
}

function renderContext(
  regions: Array<RenderedRegion & { readonly column: number; readonly row: number }>,
  rowOffset = 0,
  columnOffset = 0,
): RenderContext {
  return {
    publish: (region) => {
      regions.push({
        ...region,
        column: columnOffset + region.column,
        row: rowOffset + region.row,
      });
    },
    offset: (rows, columns = 0) => renderContext(regions, rowOffset + rows, columnOffset + columns),
  };
}

describe("modal geometry", () => {
  it("resolves four modal widths across standard viewports", () => {
    const columns = [20, 80, 120, 200] as const;
    const expected = {
      small: [20, 36, 54, 60],
      medium: [20, 56, 84, 90],
      large: [20, 72, 108, 120],
      full: [20, 80, 120, 200],
    } as const;

    for (const size of ["small", "medium", "large", "full"] as const) {
      expect(columns.map((width) => geometry(size, width).width)).toEqual(expected[size]);
    }
    expect(geometry("small", 20).minWidth).toBeUndefined();
    expect(geometry("medium", 80).minWidth).toBeUndefined();
    expect(geometry("large", 20).minWidth).toBeUndefined();
    expect(geometry("large", 80).minWidth).toBeUndefined();
    expect(geometry("full", 80)).toEqual({
      width: 80,
      maxHeight: "100%",
      fullscreen: true,
    });
  });

  it("expands short modals and normalizes unavailable dimensions", () => {
    expect(resolveModalGeometry("medium", { rows: 19 }).maxHeight).toBe("100%");
    expect(resolveModalGeometry("medium", { rows: 20 }).maxHeight).toBe("80%");
    expect(resolveModalGeometry("large", { rows: 12 }).maxHeight).toBe("100%");
    expect(resolveModalGeometry("large", { rows: 60 }).maxHeight).toBe("90%");
    expect(
      resolveModalGeometry("medium", { columns: Number.NaN, rows: Number.POSITIVE_INFINITY }),
    ).toEqual({ width: "70%", minWidth: 40, maxHeight: "80%" });
    expect(resolveModalGeometry("large", { columns: 0, rows: -1 })).toEqual({
      width: "90%",
      minWidth: 60,
      maxHeight: "90%",
    });
    expect(resolveModalGeometry("full", {})).toEqual({
      width: "100%",
      maxHeight: "100%",
      fullscreen: true,
    });
  });
});

describe("modal component", () => {
  it("binds and paints the real interactive theme surface", () => {
    const interactiveTheme = loadThemeFromPath(THEME_PATH.pathname, "truecolor");
    const modal = modalComponent(
      {
        render: () => ["body"],
        renderViewport: (_width, rows) => Array<string>(rows).fill("body"),
        invalidate: () => {},
      },
      { title: "lazygit · repository", theme: interactiveTheme },
    );

    const lines = modal.renderViewport(40, 8);
    const panelBackground = interactiveTheme.getBgAnsi("panelBg");
    const text = interactiveTheme.getFgAnsi("text");
    expect(lines).toHaveLength(8);
    expect(lines.every((line) => line.startsWith(`${panelBackground}${text}`))).toBe(true);
    expect(lines.join("\n")).toContain("lazygit");
  });

  it("keeps modal chrome usable when semantic surface paint is unavailable", () => {
    const unavailableSurfaceTheme = {
      fg: (_color: string, text: string): string => text,
      bg: (_color: string, text: string): string => text,
      bold: (text: string): string => text,
      surface: (): string => {
        throw new Error("Unknown theme background color: panelBg");
      },
    } as unknown as Theme;
    const modal = modalComponent(
      { render: () => ["body"], invalidate: () => {} },
      { title: "fallback", theme: unavailableSurfaceTheme },
    );

    expect(() => modal.renderViewport(30, 8)).not.toThrow();
    expect(modal.renderViewport(30, 8).join("\n")).toContain("fallback");
  });

  it("owns width-safe chrome, viewport budgets, and pointer offsets", () => {
    const regions: Array<RenderedRegion & { readonly column: number; readonly row: number }> = [];
    const render = vi.fn<(width: number, context?: RenderContext) => string[]>((width, context) => {
      context?.publish({
        id: "choice",
        column: 1,
        row: 1,
        width: 4,
        height: 1,
        handlePointer: () => {},
      });
      return [`body ${width} ${"x".repeat(100)}`];
    });
    const renderViewport = vi.fn<
      (width: number, rows: number, context?: RenderContext) => string[]
    >((width, rows, context) => render(width, context).map((line) => `${line} rows ${rows}`));
    const modal = modalComponent(
      { render, renderViewport, invalidate: () => {} },
      {
        title: "a title that is deliberately much too long",
        theme,
        legend: () => ["enter select · esc cancel"],
      },
    );

    const lines = modal.renderViewport(40, 12, renderContext(regions));
    expect(renderViewport).toHaveBeenCalledWith(34, 8, expect.any(Object));
    expect(regions).toEqual([
      expect.objectContaining({ id: "choice", column: 5, row: 3, width: 4, height: 1 }),
    ]);
    expect(lines.join("\n")).toContain("a title");
    expect(lines.join("\n")).toContain("enter select");
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(40);

    for (const width of [1, 2, 8, 20, 80, 120, 200]) {
      for (const line of modal.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });

  it("renders fullscreen content without card chrome or pointer translation", () => {
    const regions: Array<RenderedRegion & { readonly column: number; readonly row: number }> = [];
    const renderViewport = vi.fn<
      (width: number, rows: number, context?: RenderContext) => string[]
    >((_width, _rows, context) => {
      context?.publish({
        id: "full",
        column: 2,
        row: 3,
        width: 2,
        height: 1,
        handlePointer: () => {},
      });
      return ["content that exceeds a tiny fullscreen viewport"];
    });
    const modal = modalComponent(
      {
        render: () => ["content"],
        renderViewport,
        invalidate: () => {},
      },
      { title: "hidden title", size: "full", theme, legend: () => ["hidden legend"] },
    );

    const lines = modal.renderViewport(20, 6, renderContext(regions));
    expect(renderViewport).toHaveBeenCalledWith(20, 6, expect.any(Object));
    expect(regions).toEqual([
      expect.objectContaining({ id: "full", column: 2, row: 3, width: 2, height: 1 }),
    ]);
    expect(lines.join("\n")).not.toContain("hidden title");
    expect(lines.join("\n")).not.toContain("hidden legend");
    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
  });

  it("forwards live input policies and lifecycle exactly once", () => {
    const input = vi.fn<(data: string) => void>();
    const typedInput = vi.fn<TuiInputLayer["handleInput"]>();
    const invalidate = vi.fn<() => void>();
    const dispose = vi.fn<() => void>();
    const firstClaim: CancelClaim = {
      rung: "focused-layer",
      isActive: () => true,
      settle: () => {},
    };
    const secondClaim: CancelClaim = {
      rung: "request",
      isActive: () => true,
      settle: () => {},
    };
    const firstLayer: TuiInputLayer = { pointerPolicy: "click-only", handleInput: typedInput };
    const secondLayer: TuiInputLayer = { pointerPolicy: "full", handleInput: typedInput };
    let cancelClaim = firstClaim;
    let inputLayer = firstLayer;
    let pointerPolicy: PointerPolicy = "click-only";
    let wantsKeyRelease = false;
    const inner: Component = {
      render: () => ["body"],
      handleInput: input,
      get cancelClaim() {
        return cancelClaim;
      },
      get inputLayer() {
        return inputLayer;
      },
      get pointerPolicy() {
        return pointerPolicy;
      },
      get wantsKeyRelease() {
        return wantsKeyRelease;
      },
      invalidate,
      dispose,
    };
    const modal = modalComponent(inner, { title: "live", theme });

    expect(modal.cancelClaim).toBe(firstClaim);
    expect(modal.inputLayer).toBe(firstLayer);
    expect(modal.pointerPolicy).toBe("click-only");
    expect(modal.wantsKeyRelease).toBe(false);
    cancelClaim = secondClaim;
    inputLayer = secondLayer;
    pointerPolicy = "full";
    wantsKeyRelease = true;
    expect(modal.cancelClaim).toBe(secondClaim);
    expect(modal.inputLayer).toBe(secondLayer);
    expect(modal.pointerPolicy).toBe("full");
    expect(modal.wantsKeyRelease).toBe(true);

    modal.handleInput?.("j");
    modal.inputLayer?.handleInput({ type: "key", data: "k" });
    modal.invalidate();
    modal.dispose?.();
    modal.dispose?.();
    expect(input).toHaveBeenCalledWith("j");
    expect(typedInput).toHaveBeenCalledWith({ type: "key", data: "k" });
    expect(invalidate).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
  });
});

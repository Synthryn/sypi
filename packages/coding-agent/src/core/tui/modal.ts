import type { Component, RenderContext, SizeValue } from "@synthryn/sypi-tui";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import { card } from "./card.ts";
import type { LineBuilder } from "./component.ts";
import { bindTheme, span } from "./span.ts";
import { clampLines } from "./width.ts";

export type ModalSize = "normal" | "large" | "fullscreen";

export interface ModalViewport {
  readonly columns?: number;
  readonly rows?: number;
}

export interface ModalGeometry {
  readonly width: SizeValue;
  readonly minWidth?: number;
  readonly maxHeight: SizeValue;
  readonly fullscreen?: true;
}

export interface ModalComponentOptions {
  readonly title: string;
  readonly theme: Theme;
  readonly size?: ModalSize;
  readonly legend?: LineBuilder;
}

export interface ModalComponent extends Component {
  renderViewport(width: number, rows: number, context?: RenderContext): string[];
}

interface ModalFootprint {
  readonly fraction: number;
  readonly percentage: SizeValue;
  readonly minimum: number;
  readonly cap: number;
  readonly maxHeight: SizeValue;
}

const NORMAL: ModalFootprint = {
  fraction: 0.7,
  percentage: "70%",
  minimum: 40,
  cap: 90,
  maxHeight: "80%",
};
const LARGE: ModalFootprint = {
  fraction: 0.9,
  percentage: "90%",
  minimum: 60,
  cap: 120,
  maxHeight: "90%",
};
const NARROW_COLUMNS = 60;
const SHORT_ROWS = 20;
const FRAME_COLUMNS = 4;
const BODY_PADDING = 2;
const FRAME_ROWS = 4;

function viewportDimension(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.max(1, Math.floor(value));
}

function renderDimension(value: number): number {
  return viewportDimension(value) ?? 1;
}

/** Resolve a semantic modal footprint without reading process terminal state. */
export function resolveModalGeometry(
  size: ModalSize = "normal",
  viewport: ModalViewport = {},
): ModalGeometry {
  const columns = viewportDimension(viewport.columns);
  const rows = viewportDimension(viewport.rows);
  if (size === "fullscreen") {
    return {
      width: columns ?? "100%",
      maxHeight: "100%",
      fullscreen: true,
    };
  }

  const footprint = size === "large" ? LARGE : NORMAL;
  const narrow = columns !== undefined && columns < NARROW_COLUMNS;
  const width =
    columns === undefined
      ? footprint.percentage
      : narrow
        ? columns
        : Math.min(
            columns,
            Math.max(
              footprint.minimum,
              Math.min(footprint.cap, Math.floor(columns * footprint.fraction)),
            ),
          );
  return {
    width,
    ...(columns === undefined && size === "large" ? { minWidth: LARGE.minimum } : {}),
    maxHeight: rows !== undefined && rows < SHORT_ROWS ? "100%" : footprint.maxHeight,
  };
}

/** Add shared modal chrome while preserving the wrapped component's input authority. */
export function modalComponent(inner: Component, options: ModalComponentOptions): ModalComponent {
  const theme = bindTheme(options.theme);
  const fullscreen = options.size === "fullscreen";
  let disposed = false;

  const renderInner = (
    width: number,
    rows: number | undefined,
    context: RenderContext | undefined,
  ): string[] => {
    const lines =
      rows === undefined || inner.renderViewport === undefined
        ? inner.render(width, context)
        : inner.renderViewport(width, rows, context);
    return clampLines(lines, width);
  };

  const renderFramed = (
    rawWidth: number,
    rawRows: number | undefined,
    context: RenderContext | undefined,
  ): string[] => {
    const width = renderDimension(rawWidth);
    const frameInner = Math.max(1, width - FRAME_COLUMNS);
    const contentWidth = Math.max(1, frameInner - BODY_PADDING);
    const rows = rawRows === undefined ? undefined : renderDimension(rawRows);
    const bodyRows = rows === undefined ? undefined : Math.max(1, rows - FRAME_ROWS);
    const bodyContext = context?.offset(2, 2 + BODY_PADDING);
    const body = renderInner(contentWidth, bodyRows, bodyContext).map(
      (line) => `${" ".repeat(BODY_PADDING)}${line}`,
    );
    const legend = options.legend?.(frameInner)[0];
    return card({
      title: span("accent", options.title),
      body: ["", ...body, ""],
      theme,
      ...(typeof options.theme.surface === "function"
        ? {
            panelBackground: (line: string): string =>
              options.theme.surface("panelBg", line, width),
          }
        : {}),
      ...(legend === undefined || legend === "" ? {} : { hint: legend }),
    })(width);
  };

  const component: ModalComponent = {
    render(width: number, context?: RenderContext): string[] {
      const columns = renderDimension(width);
      return fullscreen
        ? renderInner(columns, undefined, context)
        : renderFramed(columns, undefined, context);
    },
    renderViewport(width: number, rows: number, context?: RenderContext): string[] {
      const columns = renderDimension(width);
      const viewportRows = renderDimension(rows);
      return fullscreen
        ? renderInner(columns, viewportRows, context)
        : renderFramed(columns, viewportRows, context);
    },
    get cancelClaim() {
      return inner.cancelClaim;
    },
    get inputLayer() {
      return inner.inputLayer;
    },
    get pointerPolicy() {
      return inner.pointerPolicy;
    },
    get wantsKeyRelease() {
      return inner.wantsKeyRelease;
    },
    invalidate(): void {
      inner.invalidate();
    },
  };

  if (inner.handleInput !== undefined) {
    component.handleInput = (data: string): void => {
      inner.handleInput?.(data);
    };
  }
  if (inner.dispose !== undefined) {
    component.dispose = (): void => {
      if (disposed) return;
      disposed = true;
      inner.dispose?.();
    };
  }
  return component;
}

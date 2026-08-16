import type { Component, RenderContext, SizeValue } from "@synthryn/sypi-tui";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import { card } from "./card.ts";
import type { LineBuilder } from "./component.ts";
import { modalOverlayMaxHeight, modalOverlayWidth, type ModalSize } from "./overlay.ts";
import { bindSurfacePainter, bindTheme, span } from "./span.ts";
import { clampLines } from "./width.ts";

export type { ModalSize };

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
  readonly theme: ModalTheme;
  readonly size?: ModalSize;
  readonly legend?: LineBuilder;
}

/** Structural theme seam used by modal chrome and extension-owned surfaces. */
export interface ModalTheme {
  readonly fg: Theme["fg"];
  readonly bg: Theme["bg"];
  readonly bold: Theme["bold"];
  readonly surface?: Theme["surface"];
}

export interface ModalComponent extends Component {
  renderViewport(width: number, rows: number, context?: RenderContext): string[];
}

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
  size: ModalSize = "medium",
  viewport: ModalViewport = {},
): ModalGeometry {
  const columns = viewportDimension(viewport.columns);
  const rows = viewportDimension(viewport.rows);
  const width = modalOverlayWidth(size, columns);
  return {
    width,
    ...(columns === undefined && size !== "full"
      ? { minWidth: size === "small" ? 32 : size === "large" ? 60 : 40 }
      : {}),
    maxHeight: modalOverlayMaxHeight(size, rows),
    ...(size === "full" ? { fullscreen: true } : {}),
  };
}

/** Add shared modal chrome while preserving the wrapped component's input authority. */
export function modalComponent(inner: Component, options: ModalComponentOptions): ModalComponent {
  const theme = bindTheme(options.theme);
  const fullscreen = options.size === "full";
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
    const legend = options.legend?.(Math.max(1, frameInner - 2))[0];
    const panelBackground = bindSurfacePainter(options.theme, "panelBg", width);
    return card({
      title: span("accent", options.title),
      body: ["", ...body, ""],
      theme,
      ...(panelBackground === undefined ? {} : { panelBackground }),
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
    invalidate(): void {
      inner.invalidate();
    },
  };

  Object.defineProperties(component, {
    cancelClaim: { configurable: true, enumerable: true, get: () => inner.cancelClaim },
    inputLayer: { configurable: true, enumerable: true, get: () => inner.inputLayer },
    pointerPolicy: { configurable: true, enumerable: true, get: () => inner.pointerPolicy },
    wantsKeyRelease: { configurable: true, enumerable: true, get: () => inner.wantsKeyRelease },
  });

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

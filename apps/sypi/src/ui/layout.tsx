import type { ReactElement, ReactNode, Ref } from "react";
import type { DirectHandle } from "sytui";
import { gap, gapY, px, py, type Cols, type Rows } from "./space.ts";

export type Align = "start" | "center" | "end" | "stretch" | "baseline";
export type Justify = "start" | "center" | "end" | "between";

const ALIGN: Readonly<Record<Align, string>> = {
  start: "items-start",
  center: "items-center",
  end: "items-end",
  stretch: "items-stretch",
  baseline: "items-baseline",
};

const JUSTIFY: Readonly<Record<Justify, string>> = {
  start: "justify-start",
  center: "justify-center",
  end: "justify-end",
  between: "justify-between",
};

const PANEL_TONE = {
  canvas: "bg-canvas",
  surface: "bg-surface",
  raised: "bg-raised",
} as const;

const PANEL_EDGE = {
  left: "border-l border-hair",
  right: "border-r border-hair",
  top: "border-t border-hair",
  bottom: "border-b border-hair",
} as const;

export interface StackProps {
  readonly gap?: Rows;
  readonly padX?: Cols;
  readonly padY?: Rows;
  readonly align?: Align;
  readonly justify?: Justify;
  readonly grow?: boolean;
  readonly role?: string;
  readonly "aria-label"?: string;
  readonly testId?: string;
  readonly className?: string;
  readonly children?: ReactNode;
}

/** Vertical flex layout using cell-step spacing from `ui/space.ts`. */
export function Stack({
  gap: rowGap = 1,
  padX,
  padY,
  align,
  justify,
  grow = false,
  role,
  "aria-label": ariaLabel,
  testId,
  className = "",
  children,
}: StackProps): ReactElement {
  const classes = [
    "flex flex-col",
    gapY(rowGap),
    padX === undefined ? "" : px(padX),
    padY === undefined ? "" : py(padY),
    align === undefined ? "" : ALIGN[align],
    justify === undefined ? "" : JUSTIFY[justify],
    grow ? "min-h-0 min-w-0 flex-1" : "",
    className,
  ]
    .filter((token) => token !== "")
    .join(" ");
  return (
    <div
      {...(role === undefined ? {} : { role })}
      {...(ariaLabel === undefined ? {} : { "aria-label": ariaLabel })}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={classes}
    >
      {children}
    </div>
  );
}

export interface RowProps {
  readonly gap?: Cols;
  readonly padX?: Cols;
  readonly padY?: Rows;
  readonly align?: Align;
  readonly justify?: Justify;
  readonly wrap?: boolean;
  readonly grow?: boolean;
  readonly role?: string;
  readonly "aria-label"?: string;
  readonly testId?: string;
  readonly className?: string;
  readonly children?: ReactNode;
}

/** Horizontal flex layout using cell-step spacing from `ui/space.ts`. */
export function Row({
  gap: colGap = 1,
  padX,
  padY,
  align = "center",
  justify,
  wrap = false,
  grow = false,
  role,
  "aria-label": ariaLabel,
  testId,
  className = "",
  children,
}: RowProps): ReactElement {
  const classes = [
    "flex flex-row",
    gap(colGap),
    padX === undefined ? "" : px(padX),
    padY === undefined ? "" : py(padY),
    ALIGN[align],
    justify === undefined ? "" : JUSTIFY[justify],
    wrap ? "flex-wrap" : "",
    grow ? "min-h-0 min-w-0 flex-1" : "",
    className,
  ]
    .filter((token) => token !== "")
    .join(" ");
  return (
    <div
      {...(role === undefined ? {} : { role })}
      {...(ariaLabel === undefined ? {} : { "aria-label": ariaLabel })}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={classes}
    >
      {children}
    </div>
  );
}

export interface GridProps {
  readonly columns: number | string;
  readonly gapX?: Cols;
  readonly gapY?: Rows;
  readonly align?: Align;
  readonly testId?: string;
  readonly className?: string;
  readonly children: ReactNode;
}

/** Equal-column or template CSS grid with whole-cell gaps. */
export function Grid({
  columns,
  gapX = 2,
  gapY: rowGap = 1,
  align,
  testId,
  className = "",
  children,
}: GridProps): ReactElement {
  const template = typeof columns === "number" ? `repeat(${columns}, minmax(0, 1fr))` : columns;
  const classes = [
    "grid",
    gap(gapX),
    gapY(rowGap),
    align === undefined ? "" : ALIGN[align],
    className,
  ]
    .filter((token) => token !== "")
    .join(" ");
  return (
    <div
      {...(testId === undefined ? {} : { "data-testid": testId })}
      style={{ gridTemplateColumns: template }}
      className={classes}
    >
      {children}
    </div>
  );
}

/** Expands to push siblings apart inside a Row or Stack. */
export function Spacer(): ReactElement {
  return <div className="flex-1" />;
}

/** Scrollable container along one axis (`y` by default). */
export function ScrollArea({
  axis = "y",
  grow = true,
  ref,
  className = "",
  testId,
  children,
}: {
  readonly axis?: "x" | "y";
  readonly grow?: boolean;
  readonly ref?: Ref<DirectHandle>;
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}): ReactElement {
  const overflow = axis === "y" ? "overflow-y-auto" : "overflow-x-auto";
  return (
    <div
      {...(ref === undefined ? {} : { ref })}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex flex-col ${overflow} ${grow ? "min-h-0 min-w-0 flex-1" : ""} ${className}`}
    >
      {children}
    </div>
  );
}

export interface PanelProps {
  readonly tone?: keyof typeof PANEL_TONE;
  readonly edge?: keyof typeof PANEL_EDGE;
  readonly grow?: boolean;
  /** Fixed width in terminal columns (`ch`). */
  readonly width?: number;
  readonly as?: "div" | "aside" | "main" | "nav";
  readonly padX?: Cols;
  readonly padY?: Rows;
  readonly "aria-label"?: string;
  readonly testId?: string;
  readonly className?: string;
  readonly children: ReactNode;
}

/** A structural region of the window with a semantic surface tone and optional hairline edge. */
export function Panel({
  tone = "canvas",
  edge,
  grow = false,
  width,
  as: Tag = "div",
  padX,
  padY,
  "aria-label": ariaLabel,
  testId,
  className = "",
  children,
}: PanelProps): ReactElement {
  const classes = [
    "flex flex-col min-h-0 min-w-0",
    PANEL_TONE[tone],
    edge === undefined ? "" : PANEL_EDGE[edge],
    grow ? "flex-1" : "",
    width === undefined ? "" : "shrink-0",
    padX === undefined ? "" : px(padX),
    padY === undefined ? "" : py(padY),
    className,
  ]
    .filter((token) => token !== "")
    .join(" ");
  return (
    <Tag
      {...(ariaLabel === undefined ? {} : { "aria-label": ariaLabel })}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      {...(width === undefined ? {} : { style: { width: `${width}ch` } })}
      className={classes}
    >
      {children}
    </Tag>
  );
}

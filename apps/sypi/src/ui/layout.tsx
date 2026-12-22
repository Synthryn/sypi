import type { ReactElement, ReactNode } from "react";
import { gap, gapY, px, py, type Cols, type Rows } from "./space.ts";

type Align = "start" | "center" | "end" | "stretch" | "baseline";
type Justify = "start" | "center" | "end" | "between";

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

interface RowProps {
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

interface GridProps {
  readonly columns: number | string;
  readonly gapX?: Cols;
  readonly gapY?: Rows;
  readonly align?: Align;
  readonly testId?: string;
  readonly className?: string;
  readonly children: ReactNode;
}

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

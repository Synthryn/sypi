import type { ReactElement, ReactNode } from "react";
import { lerpCells, useMotion, type Duration } from "./motion.ts";

/**
 * Brings its children in: they rise from
 * `rise` rows below. It plays when it first draws, one frame at a time, and is instant under
 * reduced motion.
 */
export function Appear({
  children,
  size = "standard",
  rise = 1,
  className = "",
}: {
  readonly children: ReactNode;
  readonly size?: Duration;
  readonly rise?: number;
  /** More classes for the box, e.g. `min-h-0 shrink` inside a height-limited parent. */
  readonly className?: string;
}): ReactElement {
  const p = useMotion(1, size, "out", 0);
  return (
    <div
      className={`flex flex-col ${className}`}
      style={{
        paddingTop: `${lerpCells(rise, 0, p)}rem`,
      }}
    >
      {children}
    </div>
  );
}

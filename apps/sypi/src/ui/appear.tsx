import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../theme/context.tsx";
import { lerpCells, useMotion, type Duration } from "./motion.ts";

/**
 * Brings its children in: they fade (cells only: pixel text cannot be dimmed in place) and rise from
 * `rise` rows below. It plays when it first draws, one frame at a time, and is instant under
 * reduced motion.
 */
export function Appear({
  children,
  size = "standard",
  rise = 1,
}: {
  readonly children: ReactNode;
  readonly size?: Duration;
  readonly rise?: number;
}): ReactElement {
  const { graphics } = useEnvironment();
  const p = useMotion(1, size, "out", 0);
  return (
    <div
      className="flex flex-col"
      style={{
        paddingTop: `${lerpCells(rise, 0, p)}rem`,
        ...(graphics || p >= 1 ? {} : { opacity: p }),
      }}
    >
      {children}
    </div>
  );
}

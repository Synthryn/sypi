import type { ReactElement, ReactNode } from "react";
import type { JSX } from "sytui/jsx-runtime";
import { useCellCorners } from "../../ui/rounded.tsx";
import { px } from "../../ui/space.ts";

/** A bordered field is three rows on cells (an edge row each side) and three with a thin border drawn over them. */
export const FIELD_ROWS = { cells: 3, graphics: 3, value: 2 } as const;

/**
 * A hairline box for a field of `FIELD_ROWS`. On cells the field draws its own border; with graphics a
 * border takes a whole row each side of its content, so an overlay the size of the field draws it
 * on the field's outer edge and the field keeps its two rows for the text.
 */
export function Hairline({
  frame,
  children,
}: {
  readonly frame: string;
  readonly children: ReactNode;
}): ReactElement {
  const cells = useCellCorners();
  if (cells) return <div className={`flex flex-col ${frame}`}>{children}</div>;
  return (
    <div className={`relative flex flex-col ${frame}`}>
      {children}
      <div className="absolute inset-0 border border-border rounded-control" />
    </div>
  );
}

/**
 * A number or choice box with graphics, its value centred: three rows, the one-row value on the
 * middle one (a two-row box leaves it half a row off and the cell grid rounds it to the top).
 */
export function ValueBox({
  frame,
  bg,
  className,
  children,
  style,
  ...box
}: Omit<JSX.IntrinsicElements["div"], "className" | "children"> & {
  readonly frame: string;
  /** The fill's colour classes. */
  readonly bg: string;
  /** Text colour and size of the value. */
  readonly className: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div
      {...box}
      className={`relative self-start flex flex-col justify-center ${frame}`}
      style={{ height: "3rem", ...style }}
    >
      <div className={`absolute inset-0 border border-hair rounded-control ${bg}`} />
      <div className={`relative flex flex-row items-center min-w-0 ${px(1)} ${className}`}>
        {children}
      </div>
    </div>
  );
}

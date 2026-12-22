import type { ReactElement, ReactNode } from "react";
import type { JSX } from "@synthryn/sytui/jsx-runtime";
import { px } from "../../ui/space.ts";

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

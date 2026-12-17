import type { ReactElement, ReactNode } from "react";
import { useCellCorners } from "../../ui/rounded.tsx";

/** A bordered field is three rows on cells (an edge row each side) and three with a thin border drawn over them; a row's value box (number, choice) is two. */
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

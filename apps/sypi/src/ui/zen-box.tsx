import type { ReactElement, ReactNode } from "react";

/** The fill a box is drawn in. */
const FILLS = { raised: "bg-raised", overlay: "bg-overlay" } as const;

/**
 * The mockup's soft box: a fill with a cell at each side.
 */
export function ZenBox({
  fill = "raised",
  className = "",
  children,
}: {
  /** The fill of the box: the composer's raised one, or the popups' overlay. */
  readonly fill?: keyof typeof FILLS;
  /** Lays out the body's content. */
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement {
  return <div className={`${FILLS[fill]} px-col-1 ${className}`}>{children}</div>;
}

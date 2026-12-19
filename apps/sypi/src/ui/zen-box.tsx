import type { ReactElement, ReactNode } from "react";

/** The fill a box is drawn in. */
const FILLS = { raised: "bg-raised", overlay: "bg-overlay" } as const;

/**
 * The mockup's soft box: a fill with half a row above and below the body and a cell at each side.
 * ASCII has no half rows: the body alone.
 */
export function ZenBox({
  ascii,
  fill = "raised",
  className = "",
  children,
}: {
  readonly ascii: boolean;
  /** The fill of the box: the composer's raised one, or the popups' overlay. */
  readonly fill?: keyof typeof FILLS;
  /** Lays out the body's content. */
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className={`${FILLS[fill]} px-col-1 ${ascii ? "" : "py-[0.5rem]"} ${className}`}>
      {children}
    </div>
  );
}

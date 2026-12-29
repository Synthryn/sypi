import type { ComponentProps, ReactElement, ReactNode } from "react";
import { Popover } from "@synthryn/sytui";
import { EDGE_PAD, px } from "./space.ts";
import { FramedCard, INSET_RING, ROW_FOCUS } from "./surfaces.tsx";

/**
 * The one floating surface (menu, popover, completion list, toast): the overlay fill in the app's
 * frame. A column of padding at each side; on pixels, where the line takes no room, also a row
 * above and below, as much as the border takes on cells.
 */
export function FloatingSurface({
  className = "",
  ...box
}: Omit<ComponentProps<typeof FramedCard>, "fill">): ReactElement {
  return (
    <FramedCard
      {...box}
      fill="bg-overlay"
      className={`pixel:ring-inset ${px(1)} ${EDGE_PAD} ${className}`}
    />
  );
}

/** The states of a SyTUI `MenuItem`; the caller lays out its content and gives it its ink. */
export const MENU_ITEM = `flex w-full ${px(1)} rounded-row data-[hovered]:bg-mist ${ROW_FOCUS} ${INSET_RING}`;

/** A popover that holds a menu: the floating surface, anchored beside its trigger. */
export function MenuPopover({
  children,
  surface,
  ...popover
}: Omit<ComponentProps<typeof Popover>, "children" | "className"> & {
  readonly children: ReactNode;
  /** More on the surface itself: a height limit and its scrolling. */
  readonly surface?: Pick<ComponentProps<typeof FloatingSurface>, "className" | "style">;
}): ReactElement {
  return (
    <Popover {...popover} className={() => "flex flex-col rounded-card"}>
      <FloatingSurface {...surface} className={`w-full ${surface?.className ?? ""}`}>
        {children}
      </FloatingSurface>
    </Popover>
  );
}

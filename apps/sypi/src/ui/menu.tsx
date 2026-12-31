import type { ComponentProps, ReactElement, ReactNode } from "react";
import { Popover, useRenderContext } from "@synthryn/sytui";
import { Veil } from "./modals-open.ts";
import { EDGE_PAD, px } from "./space.ts";
import { FOCUS_INK, FramedCard } from "./surfaces.tsx";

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

/**
 * The states of a SyTUI `MenuItem`; the caller lays out its content and gives it its ink. The chosen
 * row is marked as in the palette and the slash menu: the selected fill, no ring.
 */
export const MENU_ITEM = `flex w-full ${px(1)} rounded-row data-[hovered]:bg-mist data-[focus-visible]:bg-selected ${FOCUS_INK}`;

/**
 * A popover that holds a menu: the floating surface, anchored beside its trigger. It may grow to the
 * window's height, moving over its trigger to fit; a longer list scrolls inside the frame.
 */
export function MenuPopover({
  children,
  style,
  ...popover
}: Omit<ComponentProps<typeof Popover>, "children" | "className" | "style"> & {
  readonly children: ReactNode;
  readonly style?: Readonly<Record<string, string>>;
}): ReactElement {
  const { rows } = useRenderContext().viewport;
  return (
    <Popover
      {...popover}
      // Without a limit of its own the popover is cut at the free rows on one side of the trigger.
      style={{ maxHeight: `${rows}rem`, ...style }}
      className={() => "flex flex-col rounded-card"}
    >
      <Veil />
      <FloatingSurface className="w-full min-h-0 overflow-y-auto">{children}</FloatingSurface>
    </Popover>
  );
}

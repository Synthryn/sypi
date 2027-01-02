import { useRef, useState, type ReactElement, type RefObject } from "react";
import type {
  DirectHandle,
  DirectLayoutEvent,
  DirectScrollEvent,
  DirectWheelEvent,
} from "@synthryn/sytui";
import { useEnvironment } from "../theme/context.tsx";
import { Icon } from "./icon.tsx";

/**
 * Whether a scrolling element has more rows below its viewport, to spread onto it as handlers.
 * Both events carry the geometry, so nothing is measured and nothing ticks.
 *
 * The geometry arrives only after the first frame is drawn, so until then `below` is undefined and
 * `MoreBelow` holds its row blank. A panel that overflows then keeps every row where it was and
 * the words fill the reserved row; one that fits gives the row back. Starting without the row would
 * let the cue land on the panel's last row a frame later, under the pointer.
 *
 * With `yields` the panel grows into the cue's row, so a cue for one last row makes way for that row.
 */
export function useMoreBelow(yields = false): {
  readonly below: boolean | undefined;
  readonly scroller: RefObject<DirectHandle | null>;
  readonly track: {
    readonly ref: RefObject<DirectHandle | null>;
    readonly onLayoutChange: (event: DirectLayoutEvent) => void;
    readonly onScroll: (event: DirectScrollEvent) => void;
  };
} {
  const [below, setBelow] = useState<boolean | undefined>(undefined);
  const scroller = useRef<DirectHandle>(null);
  const read = (event: DirectLayoutEvent | DirectScrollEvent): void =>
    setBelow((was) => {
      const seen = event.scrollOffset.row + event.contentRect.height;
      return seen + (yields && was !== false ? 1 : 0) < event.scrollExtent.height;
    });
  return { below, scroller, track: { ref: scroller, onLayoutChange: read, onScroll: read } };
}

/**
 * The line under a panel that is taller than its frame: more of it waits below. It takes a row from
 * the panel, so a wheel over it scrolls the panel; otherwise a pointer resting on the panel's last row
 * would go dead the moment the cue appears under it.
 */
export function MoreBelow({
  below,
  scroller,
  text,
  onPress,
}: {
  readonly below: boolean | undefined;
  /** Says something else in this row. */
  readonly text?: string | undefined;
  readonly onPress?: (() => void) | undefined;
  readonly scroller: RefObject<DirectHandle | null>;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const onWheel = (event: DirectWheelEvent): void => {
    if (scroller.current) event.scroll(scroller.current);
  };
  if (below === false) return null;
  return (
    <div
      onWheel={onWheel}
      {...(onPress ? { onClick: onPress } : {})}
      className={`flex flex-row items-center justify-center shrink-0 gap-1 text-subtle ${theme.typography.footnote}`}
    >
      {text !== undefined ? (
        <span className="min-w-0 truncate">{text}</span>
      ) : below ? (
        <>
          <Icon name="chevronDown" />
          <span>{config.pluginViews.moreBelow}</span>
        </>
      ) : (
        <span> </span>
      )}
    </div>
  );
}

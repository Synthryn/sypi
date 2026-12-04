import { useRef, useState, type ReactElement, type RefObject } from "react";
import type { DirectHandle, DirectLayoutEvent, DirectScrollEvent, DirectWheelEvent } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import { Icon } from "./icon.tsx";

/**
 * Whether a scrolling element has more rows below its viewport, to spread onto it as handlers.
 * Both events carry the geometry, so nothing is measured and nothing ticks.
 */
export function useMoreBelow(): {
  readonly below: boolean;
  readonly scroller: RefObject<DirectHandle | null>;
  readonly track: {
    readonly ref: RefObject<DirectHandle | null>;
    readonly onLayoutChange: (event: DirectLayoutEvent) => void;
    readonly onScroll: (event: DirectScrollEvent) => void;
  };
} {
  const [below, setBelow] = useState(false);
  const scroller = useRef<DirectHandle>(null);
  const read = (event: DirectLayoutEvent | DirectScrollEvent): void =>
    setBelow(event.scrollOffset.row + event.contentRect.height < event.scrollExtent.height);
  return { below, scroller, track: { ref: scroller, onLayoutChange: read, onScroll: read } };
}

/**
 * The line under a panel that is taller than its frame: more of it waits below. It takes a row from
 * the panel, so a wheel over it scrolls the panel; otherwise a pointer resting on the panel's last row
 * would go dead the moment the cue appears under it.
 */
export function MoreBelow({
  scroller,
}: {
  readonly scroller: RefObject<DirectHandle | null>;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const onWheel = (event: DirectWheelEvent): void => {
    if (scroller.current) event.scroll(scroller.current);
  };
  return (
    <div
      onWheel={onWheel}
      className={`flex flex-row items-center justify-center shrink-0 gap-1 text-subtle ${theme.typography.footnote}`}
    >
      <Icon name="chevronDown" />
      <span>{config.pluginViews.moreBelow}</span>
    </div>
  );
}

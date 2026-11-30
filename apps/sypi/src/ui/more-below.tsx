import { useState, type ReactElement } from "react";
import type { DirectLayoutEvent, DirectScrollEvent } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import { Icon } from "./icon.tsx";

/**
 * Whether a scrolling element has more rows below its viewport, to spread onto it as handlers.
 * Both events carry the geometry, so nothing is measured and nothing ticks.
 */
export function useMoreBelow(): {
  readonly below: boolean;
  readonly track: {
    readonly onLayoutChange: (event: DirectLayoutEvent) => void;
    readonly onScroll: (event: DirectScrollEvent) => void;
  };
} {
  const [below, setBelow] = useState(false);
  const read = (event: DirectLayoutEvent | DirectScrollEvent): void =>
    setBelow(event.scrollOffset.row + event.contentRect.height < event.scrollExtent.height);
  return { below, track: { onLayoutChange: read, onScroll: read } };
}

/** The line under a panel that is taller than its frame: more of it waits below. */
export function MoreBelow(): ReactElement {
  const { config, theme } = useEnvironment();
  return (
    <div
      className={`flex flex-row items-center justify-center shrink-0 gap-1 text-subtle ${theme.typography.footnote}`}
    >
      <Icon name="chevronDown" />
      <span>{config.pluginViews.moreBelow}</span>
    </div>
  );
}

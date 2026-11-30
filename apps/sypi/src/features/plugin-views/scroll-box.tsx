import { useRef, type ReactElement, type ReactNode } from "react";
import { useRenderContext, type DirectHandle } from "sytui";
import { panelRows } from "../../shell/shell-classes.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { MoreBelow, useMoreBelow } from "../../ui/more-below.tsx";
import { revealIn } from "../extensions/reveal.ts";
import { Reveal } from "../ui.tsx";

/**
 * Brings `target` into view; one that fits in the panel's first screen goes there from the very
 * top, so the notice or label above it is never scrolled out of sight for a control near the top.
 */
function revealInPanel(box: DirectHandle | null, target: DirectHandle): void {
  const frame = box?.getRect();
  const row = target.getRect();
  const at = box?.getScroll();
  if (
    box !== null &&
    frame &&
    row &&
    at &&
    row.row - frame.row + at.offset.row + row.height <= frame.height
  ) {
    box.scrollTo(0, { smooth: false });
  } else revealIn(box, target);
}

/**
 * The plugin panel's frame: as tall as its content up to the row and window-share settings, then
 * it scrolls itself (wheel, keys); focused controls reveal themselves in it.
 */
export function ScrollBox({
  focused,
  onFocusChange,
  children,
}: {
  /** The keyboard is inside the panel: it earns the larger share of the window. */
  readonly focused: boolean;
  readonly onFocusChange: (focused: boolean) => void;
  readonly children: ReactNode;
}): ReactElement {
  const box = useRef<DirectHandle>(null);
  const { config } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  // Typed loosely like the other hosts of these two: the host element has them, its prop type does not list them.
  const within = {
    onFocusWithin: () => onFocusChange(true),
    onBlurWithin: () => onFocusChange(false),
  };
  const max = panelRows(
    config.pluginViews,
    rows,
    columns < config.responsive.narrowColumns,
    focused,
  );
  const more = useMoreBelow();
  return (
    <Reveal.Provider value={(target) => revealInPanel(box.current, target)}>
      <div className={`flex flex-col shrink min-h-0 max-h-[${max}rem]`}>
        <div
          ref={box}
          {...within}
          {...more.track}
          className="flex flex-col shrink min-h-0 overflow-y-auto px-1"
        >
          {children}
        </div>
        {more.below && <MoreBelow />}
      </div>
    </Reveal.Provider>
  );
}

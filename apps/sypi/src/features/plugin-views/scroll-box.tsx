import { useRef, type ReactElement, type ReactNode } from "react";
import { useRenderContext, type DirectHandle, type DirectLayoutEvent } from "sytui";
import { panelRows } from "../../shell/shell-classes.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { MoreBelow, useMoreBelow } from "../../ui/more-below.tsx";
import { revealIn } from "../extensions/reveal.ts";
import { Reveal } from "../../ui/page-focus.ts";
import { RevealNew } from "./fresh.tsx";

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
 * Scrolls `box` so the top of `target` is the first row it shows, unless all of it is in view.
 * False while one of them has no place on screen yet.
 */
function revealCard(box: DirectHandle | null, target: DirectHandle): boolean {
  const frame = box?.getRect();
  const row = target.getRect();
  const at = box?.getScroll();
  if (box === null || !frame || !row || !at) return false;
  const outside = row.row < frame.row || row.row + row.height > frame.row + frame.height;
  if (outside) box.scrollTo(Math.max(0, at.offset.row + row.row - frame.row), { smooth: false });
  return true;
}

/**
 * The plugin panel's frame: as tall as its content up to the row and window-share settings, then
 * it scrolls itself (wheel, keys); focused controls reveal themselves in it.
 */
export function ScrollBox({
  focused,
  home = false,
  onFocusChange,
  children,
}: {
  /** The keyboard is inside the panel: it earns the larger share of the window. */
  readonly focused: boolean;
  /** The conversation is empty: the panel may use the room it would have. */
  readonly home?: boolean;
  readonly onFocusChange: (focused: boolean) => void;
  readonly children: ReactNode;
}): ReactElement {
  const box = useRef<DirectHandle>(null);
  const { config } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  // The focused control and the screen row it had in the box before the last layout: a republish that
  // changes the height of what sits above it must not move it away from the person's finger.
  const anchor = useRef<
    { target: DirectHandle; row: number | undefined; offset: number } | undefined
  >(undefined);
  const more = useMoreBelow();
  // Typed loosely like the other hosts of these two: the host element has them, its prop type does not list them.
  const within = {
    onFocusWithin: () => onFocusChange(true),
    onBlurWithin: () => {
      anchor.current = undefined;
      onFocusChange(false);
    },
    onLayoutChange: (event: DirectLayoutEvent) => {
      more.track.onLayoutChange(event);
      const held = anchor.current;
      const rect = held?.target.getRect();
      if (held === undefined || !rect) return;
      const row = rect.row - event.contentRect.row;
      // Same scroll offset but the control moved: the content above it changed, so scroll by as much.
      if (held.row !== undefined && event.scrollOffset.row === held.offset && row !== held.row)
        box.current?.scrollTo(Math.max(0, event.scrollOffset.row + row - held.row), {
          smooth: false,
        });
      else held.row = row;
      held.offset = event.scrollOffset.row;
    },
  };
  const max = panelRows(
    config.pluginViews,
    rows,
    columns < config.responsive.narrowColumns,
    focused,
    home,
  );
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  return (
    <Reveal.Provider
      value={(target) => {
        // A control that takes the keyboard is revealed, and from then on kept where it is.
        anchor.current = { target, row: undefined, offset: 0 };
        revealInPanel(box.current, target);
      }}
    >
      <RevealNew.Provider
        value={(target) => !focusedRef.current || revealCard(box.current, target)}
      >
        <div className={`flex flex-col shrink min-h-0 max-h-[${max}rem]`}>
          <div
            ref={box}
            {...within}
            onScroll={more.track.onScroll}
            className="flex flex-col shrink min-h-0 overflow-y-auto px-1"
          >
            {children}
          </div>
          {more.below && <MoreBelow />}
        </div>
      </RevealNew.Provider>
    </Reveal.Provider>
  );
}

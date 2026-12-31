import { useRef, type ReactElement, type ReactNode } from "react";
import { useRenderContext, type DirectHandle, type DirectLayoutEvent } from "@synthryn/sytui";
import { panelRows } from "../../shell/shell-classes.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { MoreBelow, useMoreBelow } from "../../ui/more-below.tsx";
import { revealOffset } from "../extensions/reveal.ts";
import { Reveal } from "../../ui/page-focus.ts";
import { ScrollBox as Scroller } from "../../ui/grant-text.tsx";
import { RevealNew } from "./fresh.tsx";

/**
 * Where the panel scrolls to bring `target` into view: nowhere when all of it shows already (a
 * click on a visible control must not move it from under the pointer); from the very top when it
 * fits in the panel's first screen, so the notice or label above a control near the top is never
 * scrolled out of sight; else just far enough.
 */
export function panelRevealOffset(
  frame: { readonly row: number; readonly height: number },
  target: { readonly row: number; readonly height: number },
  offset: number,
): number | undefined {
  const to = revealOffset(frame, target, offset);
  if (to === undefined) return undefined;
  return target.row - frame.row + offset + target.height <= frame.height ? 0 : to;
}

function revealInPanel(box: DirectHandle | null, target: DirectHandle): void {
  const frame = box?.getRect();
  const row = target.getRect();
  const at = box?.getScroll();
  if (box === null || !frame || !row || !at) return;
  const to = panelRevealOffset(frame, row, at.offset.row);
  if (to !== undefined) box.scrollTo(to, { smooth: false });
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
  sheet = false,
  home = false,
  onFocusChange,
  children,
}: {
  /** The keyboard is inside the panel: it earns the larger share of the window. */
  readonly focused: boolean;
  /** Zen: fill the screen instead of sharing it with the conversation. */
  readonly sheet?: boolean;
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
  // A click that focuses a control must not resize the panel between its press and release (the
  // control would slip from under the pointer and the press be lost): the larger share waits for the
  // release. The focus and the press of one pointer report are delivered in the same task, focus
  // first, so the share is decided once both have been seen.
  const share = useRef({ down: false, waiting: false });
  const grow = () => {
    share.current.waiting = false;
    onFocusChange(true);
  };
  const release = () => {
    share.current.down = false;
    if (share.current.waiting) grow();
  };
  // Spread onto the box: the host element has these handlers, its prop type does not list them.
  const within = {
    onPointerDown: () => {
      share.current.down = true;
    },
    onPointerUp: release,
    onPointerCancel: release,
    onFocusWithin: () => {
      share.current.waiting = true;
      queueMicrotask(() => {
        if (share.current.waiting && !share.current.down) grow();
      });
    },
    onBlurWithin: () => {
      anchor.current = undefined;
      share.current = { down: false, waiting: false };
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
        <div className={`flex flex-col shrink min-h-0 ${sheet ? "flex-1" : `max-h-[${max}rem]`}`}>
          <div
            ref={box}
            {...within}
            onScroll={more.track.onScroll}
            className="flex flex-col shrink min-h-0 overflow-y-auto px-1"
          >
            <Scroller.Provider value={box}>{children}</Scroller.Provider>
          </div>
          <MoreBelow below={more.below} scroller={box} />
        </div>
      </RevealNew.Provider>
    </Reveal.Provider>
  );
}

import { useEffect, useRef, useState, type ReactElement } from "react";
import { useRenderContext, type DirectLayoutEvent, type DirectScrollEvent } from "@synthryn/sytui";
import { inSight, mainBottom } from "../../shell/main-area.ts";
import { useStore } from "../../state/store.ts";
import { MoreBelow, useMoreBelow } from "../../ui/more-below.tsx";
import { useGuard } from "../ask/permission.tsx";
import type { Approvals } from "./model.ts";

/** Lets `request` (a `requestKey`; "" for none) be allowed once its card has been on screen for the guard's time. */
export function Arm({
  approvals,
  request,
  millis,
}: {
  readonly approvals: Approvals;
  readonly request: string;
  readonly millis: number;
}): null {
  const ready = useGuard(millis);
  const { armed } = approvals;
  useEffect(() => {
    armed.current = ready ? request : "";
    // Without its card on screen (a setup flow over the window) nothing can be allowed.
    return () => void (armed.current = "");
  }, [armed, ready, request]);
  return null;
}

export interface ScrollTrack {
  readonly onLayoutChange?: (event: DirectLayoutEvent) => void;
  readonly onScroll?: (event: DirectScrollEvent) => void;
}

interface Reading {
  readonly unread: boolean;
  /** The request has not fitted: the card's buttons give it their spare rows, and keep doing so. */
  readonly crowded: boolean;
  /** Spread onto the scrolling element. */
  readonly track: ScrollTrack;
  /** The line saying the request goes on; false where it does not. */
  readonly moreBelow: ReactElement | false;
}

/**
 * Whether the scrolling part of a request has had its end in sight, measured from the rows the card
 * really has. The returned function takes the `subject` that names what is in it (undefined:
 * nothing); a new one starts unread. While the card is not `whole` (lines left out or cut), what is
 * in sight says nothing about the end: the caller keys the scrolling element by the subject and
 * `whole`, so that another subject and an opened card are always measured afresh.
 */
export function useReadToEnd(
  scrollBox: Approvals["scrollBox"],
  floating: boolean,
): (subject: string | undefined, whole: boolean) => Reading {
  const { below, track: more } = useMoreBelow();
  const { rows: windowRows } = useRenderContext().viewport;
  const bottom = useStore(mainBottom, (row) => row);
  // The last measure of the body drawn now: what covers it can go without the body moving.
  const again = useRef<() => void>(undefined);
  useEffect(() => again.current?.(), [bottom, windowRows]);
  const [reach, setReach] = useState<{
    readonly subject: string;
    readonly extent: number;
    readonly seen: number;
    readonly crowded: boolean;
  }>();
  return (subject, whole) => {
    if (subject === undefined)
      return { unread: false, crowded: false, track: {}, moreBelow: false };
    const measure = (event: DirectLayoutEvent | DirectScrollEvent): void => {
      const height = event.scrollExtent.height;
      const rows = event.contentRect.height;
      // A card that is not drawn (a pane covers it) has no rows, and nothing of it is in sight.
      // Nor what lies under a pane or past the window's edge.
      const end =
        event.scrollOffset.row + rows >= height && inSight(event.contentRect, windowRows, floating);
      setReach((was) => {
        const before = was?.subject === subject ? was : undefined;
        const extent = whole ? height : (before?.extent ?? 0);
        const seen = whole && end ? height : (before?.seen ?? -1);
        const crowded = before?.crowded === true || (rows > 0 && height > rows);
        return before?.extent === extent && before.seen === seen && before.crowded === crowded
          ? was
          : { subject, extent, seen, crowded };
      });
    };
    const measured = reach?.subject === subject;
    return {
      unread: !measured || reach.extent > reach.seen,
      crowded: measured && reach.crowded,
      track: {
        onLayoutChange: (event) => {
          more.onLayoutChange(event);
          again.current = () => measure(event);
          measure(event);
        },
        onScroll: (event) => {
          more.onScroll(event);
          again.current = () => measure(event);
          measure(event);
        },
      },
      // No row is held for the cue before the body is measured: on a card this short the held row
      // would itself cut the command, and the cue would then stay.
      moreBelow: measured && below === true && <MoreBelow below scroller={scrollBox} />,
    };
  };
}

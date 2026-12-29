import { useState, type ReactNode } from "react";
import type { DirectLayoutEvent, DirectScrollEvent } from "@synthryn/sytui";
import { MoreBelow, useMoreBelow } from "../../ui/more-below.tsx";
import { useGuard } from "../ask/permission.tsx";
import type { Approvals } from "./model.ts";

/** Lets `approvalId` be allowed once its card has been on screen for the guard's time. */
export function Arm({
  approvals,
  approvalId,
  millis,
}: {
  readonly approvals: Approvals;
  readonly approvalId: string;
  readonly millis: number;
}): null {
  const ready = useGuard(millis);
  approvals.armed.current = millis > 0 ? (ready ? approvalId : "") : undefined;
  return null;
}

export interface ScrollTrack {
  readonly onLayoutChange?: (event: DirectLayoutEvent) => void;
  readonly onScroll?: (event: DirectScrollEvent) => void;
}

/**
 * Whether a command's scrolling part has had its end in sight, measured from the rows the card
 * really has. `subject` names what is in it (undefined: no command); a new one starts unread.
 */
export function useReadToEnd(
  subject: string | undefined,
  scrollBox: Approvals["scrollBox"],
): {
  readonly unread: boolean;
  /** Spread onto the scrolling element. */
  readonly track: ScrollTrack;
  readonly moreBelow: ReactNode;
} {
  const { below, track: more } = useMoreBelow();
  const [reach, setReach] = useState<{ subject: string; extent: number; seen: number }>();
  if (subject === undefined) return { unread: false, track: {}, moreBelow: null };
  const measure = (event: DirectLayoutEvent | DirectScrollEvent): void => {
    const extent = event.scrollExtent.height;
    const end = event.scrollOffset.row + event.contentRect.height >= extent;
    setReach((was) => {
      const before = was?.subject === subject ? was : undefined;
      const seen = end ? extent : (before?.seen ?? -1);
      return before?.extent === extent && before.seen === seen ? was : { subject, extent, seen };
    });
  };
  const measured = reach?.subject === subject;
  return {
    unread: !measured || reach.extent > reach.seen,
    track: {
      onLayoutChange: (event) => {
        more.onLayoutChange(event);
        measure(event);
      },
      onScroll: (event) => {
        more.onScroll(event);
        measure(event);
      },
    },
    // No row is held for the cue before the body is measured: on a card this short the held row
    // would itself cut the command, and the cue would then stay.
    moreBelow: measured && below === true && <MoreBelow below scroller={scrollBox} />,
  };
}

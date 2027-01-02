import { useCallback, useEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import {
  useRenderContext,
  type DirectHandle,
  type DirectLayoutEvent,
  type DirectScrollEvent,
} from "@synthryn/sytui";
import { boxesOver, inSight, mainArea } from "../shell/main-area.ts";
import { useStore } from "../state/store.ts";
import { fill } from "../text/template.ts";
import { useOverPage } from "./modals-open.ts";
import { MoreBelow, useMoreBelow } from "./more-below.tsx";
import { afterQuiet } from "./press-guard.ts";

export interface ScrollTrack {
  readonly onLayoutChange?: (event: DirectLayoutEvent) => void;
  readonly onScroll?: (event: DirectScrollEvent) => void;
}

/** Runs of rows that were in sight, from the top down and apart from each other: each its first row and the one after its last. */
type Runs = readonly (readonly [from: number, to: number])[];

interface Reading {
  /** Some row of the scrolling part has not been in sight, or none is measured yet. */
  readonly unread: boolean;
  /** How many rows from the top down were in sight, without a gap. */
  readonly read: number;
  /** All of the scrolling part can be seen now: the guard's time runs only then. */
  readonly shown: boolean;
  /** The request has not fitted: the card's buttons give it their spare rows, and keep doing so. */
  readonly crowded: boolean;
  /** Spread onto the scrolling element. */
  readonly track: ScrollTrack;
  /** The line saying the request goes on, or which rows were jumped over; false where neither is so. */
  readonly moreBelow: ReactElement | false;
}

interface Measure {
  readonly subject: string;
  readonly whole: boolean;
  readonly event: DirectLayoutEvent | DirectScrollEvent;
}

const NONE: Runs = [];

/** `runs` with the rows from `from` up to `to` in sight too. */
function withRows(runs: Runs, from: number, to: number): Runs {
  if (runs.some(([first, end]) => first <= from && to <= end)) return runs;
  const joined = runs.filter(([first, end]) => first <= to && from <= end);
  return [
    ...runs.filter(([, end]) => end < from),
    [
      Math.min(from, ...joined.map(([first]) => first)),
      Math.max(to, ...joined.map(([, end]) => end)),
    ],
    ...runs.filter(([first]) => first > to),
  ];
}

/**
 * Whether every row of the scrolling part of a request has been in sight, in whatever order, measured
 * from the rows the card really has; a jump over rows shows none of them. The returned function takes
 * the `subject` that names what is in it (undefined: nothing); a new one starts unread. While the card
 * is not `whole` (lines left out or cut), what is in sight does not count: the caller keys the
 * scrolling element by the subject and `whole`, so that another subject and an opened card are always
 * measured afresh. `notShown` words the first rows `{from}` to `{to}` that were jumped over. Nothing
 * is in sight while something lies `over` the page.
 */
export function useReadToEnd(
  scrollBox: RefObject<DirectHandle | null>,
  floating: boolean,
  over: boolean,
): (subject: string | undefined, whole: boolean, notShown?: string) => Reading {
  const { below, track: more } = useMoreBelow();
  const { columns, rows } = useRenderContext().viewport;
  const area = useStore(mainArea, (rect) => rect);
  const boxes = useStore(boxesOver, (all) => all);
  const [reach, setReach] = useState<{
    readonly subject: string;
    readonly whole: boolean;
    readonly runs: Runs;
    readonly height: number;
    readonly width: number;
    readonly shown: boolean;
    readonly crowded: boolean;
  }>();
  const measure = useCallback(
    ({ subject, whole, event }: Measure): void => {
      const height = event.scrollExtent.height;
      const room = event.contentRect.height;
      const { width } = event.contentRect;
      const shown = !over && inSight(event.contentRect, { columns, rows }, floating);
      const top = event.scrollOffset.row;
      setReach((was) => {
        const before = was?.subject === subject ? was : undefined;
        // Wrapped to another width, the same words are other rows.
        const same = before?.whole === whole && before.height === height && before.width === width;
        const known = same ? before.runs : NONE;
        const runs = shown && whole ? withRows(known, top, top + room) : known;
        // A drawn body can be left no row at all; one that is not drawn has no width either.
        const crowded = before?.crowded === true || (width > 0 && height > room);
        return same && before.runs === runs && before.shown === shown && before.crowded === crowded
          ? was
          : { subject, whole, runs, height, width, shown, crowded };
      });
    },
    [columns, rows, floating, over],
  );
  // What covers or cuts the body can come and go without the body moving.
  const last = useRef<Measure>(undefined);
  useEffect(() => {
    if (last.current !== undefined) measure(last.current);
  }, [measure, area, boxes]);
  return (subject, whole, notShown) => {
    if (subject === undefined)
      return {
        unread: false,
        read: 0,
        shown:
          !over &&
          (floating || area === undefined || (area !== null && area.width > 0 && area.height > 0)),
        crowded: false,
        track: {},
        moreBelow: false,
      };
    const take = (event: DirectLayoutEvent | DirectScrollEvent): void => {
      last.current = { subject, whole, event };
      measure(last.current);
    };
    const measured = reach?.subject === subject;
    const runs = measured && reach.whole === whole ? reach.runs : NONE;
    const read = runs[0]?.[0] === 0 ? runs[0][1] : 0;
    const next = runs.find(([first]) => first > read);
    const skipped = next && notShown && fill(notShown, { from: read + 1, to: next[0] });
    return {
      // A body without a row still has to be on screen once.
      unread: !measured || read < Math.max(1, reach.height),
      read,
      shown: measured && reach.shown,
      crowded: measured && reach.crowded,
      track: {
        onLayoutChange: (event) => {
          more.onLayoutChange(event);
          take(event);
        },
        onScroll: (event) => {
          more.onScroll(event);
          take(event);
        },
      },
      // No row is held for the cue before the body is measured: on a card this short the held row
      // would itself cut the command, and the cue would then stay.
      moreBelow: measured && (below === true || skipped !== undefined) && (
        <MoreBelow below text={skipped} scroller={scrollBox} />
      ),
    };
  };
}

/** What a card that grants something hangs its scrolling part and its granting answers on. */
export interface AllowGate {
  /** Another one draws the scrolling part afresh, so that it is measured again. */
  readonly bodyKey: string;
  readonly scroller: RefObject<DirectHandle | null>;
  /** Spread onto the scrolling part, which holds everything that says what is granted. */
  readonly track: ScrollTrack;
  /** Goes under the scrolling part. */
  readonly moreBelow: ReactElement | false;
  /** Words are still unread: the button that grants then says that it shows them. */
  readonly rest: boolean;
  /**
   * Runs `grant` once all of the card's words have been in sight, none jumped over, and the last of
   * them for the guard's time. While some are unread, it shows the first page of those instead, so a
   * person with a keyboard alone can read on; the guard's time then starts again.
   */
  readonly allow: (grant: () => void) => void;
}

/**
 * The rule for every card that grants something: nothing is allowed before all of `words`, what the
 * card says now, was shown. Other words start unread. A refusal needs no gate.
 */
export function useAllowGate(words: string, guardMillis: number): AllowGate {
  const scroller = useRef<DirectHandle>(null);
  const { columns, rows } = useRenderContext().viewport;
  const reading = useReadToEnd(scroller, false, useOverPage(false));
  // A resized window is laid out once with the old height: what that showed was not read.
  const subject = `${columns} ${rows} ${words}`;
  const read = reading(subject, true);
  const [page, setPage] = useState(0);
  const armed = useRef("");
  const { unread } = read;
  // The press that answers is another than the one that brought the last words.
  const sight = read.shown ? `${page} ${unread} ${subject}` : "";
  useEffect(() => {
    if (sight === "") return;
    const arm = (): void => void (armed.current = sight);
    const stop = afterQuiet(guardMillis, arm);
    return () => {
      stop();
      armed.current = "";
    };
  }, [sight, guardMillis]);
  const allow = (grant: () => void): void => {
    if (sight === "" || armed.current !== sight) return;
    if (!unread) return grant();
    // The next page repeats the last row, unless that is all the room there is.
    const repeated = (scroller.current?.getRect()?.height ?? 0) < 2 ? 0 : 1;
    scroller.current?.scrollTo(Math.max(0, read.read - repeated), { smooth: false });
    setPage(page + 1);
  };
  const { track, moreBelow } = read;
  const rest = unread && (read.shown || moreBelow !== false);
  return { bodyKey: subject, scroller, track, moreBelow, rest, allow };
}

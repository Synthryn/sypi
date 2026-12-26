import { useMemo } from "react";
import { useStore } from "../../state/store.ts";
import { createStore } from "../../state/create-store.ts";
import type { View } from "../transcript/visible.ts";
import type { Matcher, Range } from "./search.ts";

/** What the transcript draws for the find bar: the matcher, and which match the bar is on. */
export interface Marks {
  readonly matcher: Matcher | undefined;
  readonly current: { readonly segment: string; readonly nth: number } | undefined;
  /** How replies were read for the search, so what is marked is what was counted. */
  readonly view: View | undefined;
}

const NONE: Marks = { matcher: undefined, current: undefined, view: undefined };

/** Written by the find bar while it is open and read by the messages that are drawn. */
export const findMarks = createStore<Marks>(NONE);

export const clearMarks = (): void => findMarks.set(NONE);

export interface Found {
  readonly ranges: readonly Range[];
  /** Index into `ranges` of the match the bar is on, when it is in this text. */
  readonly current: number | undefined;
}

/** The matches inside one segment's text, when the bar is searching and the text holds any. */
export function useFound(segment: string, text: string | undefined): Found | undefined {
  const marks = useStore(findMarks, (value) => value);
  const { matcher } = marks;
  const ranges = useMemo(
    () => (matcher === undefined || text === undefined ? [] : matcher.ranges(text)),
    [matcher, text],
  );
  if (ranges.length === 0) return undefined;
  return { ranges, current: marks.current?.segment === segment ? marks.current.nth : undefined };
}

/** The matches inside `[from, from + length)` of a text, counted from `from`; `undefined` for none. */
export function foundIn(
  { ranges, current }: Found,
  from: number,
  length: number,
): Found | undefined {
  const to = from + length;
  const first = ranges.findIndex(([, end]) => end > from);
  if (first === -1) return undefined;
  const within = ranges.slice(first).filter(([start]) => start < to);
  if (within.length === 0) return undefined;
  const at = current === undefined ? -1 : current - first;
  return {
    ranges: within.map(([start, end]) => [Math.max(start - from, 0), Math.min(end, to) - from]),
    current: at >= 0 && at < within.length ? at : undefined,
  };
}

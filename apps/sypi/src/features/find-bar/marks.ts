import { useMemo } from "react";
import { useStore } from "../../state/store.ts";
import { createStore } from "../../state/create-store.ts";
import type { Matcher, Range } from "./search.ts";

/** What the transcript draws for the find bar: the matcher, and which match the bar is on. */
export interface Marks {
  readonly matcher: Matcher | undefined;
  readonly current: { readonly segment: string; readonly nth: number } | undefined;
}

const NONE: Marks = { matcher: undefined, current: undefined };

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

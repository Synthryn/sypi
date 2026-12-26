import vm from "node:vm";

/** What the person typed and how it is read. */
export interface Query {
  readonly text: string;
  readonly caseSensitive: boolean;
  readonly regex: boolean;
  readonly wholeWord: boolean;
}

/** `[start, end)` offsets into a text. */
export type Range = readonly [start: number, end: number];

export interface Matcher {
  /** Whether `text` holds a match. */
  has(text: string): boolean;
  /** Every match of `text`, in order, up to the matcher's limit. */
  ranges(text: string): Range[];
  /**
   * Runs `work`, which searches with this matcher, and stops it when a person's own expression
   * takes too long. False once that happened; the matcher then finds nothing.
   */
  guard(work: () => void): boolean;
}

/** How long an expression may keep the screen from answering. */
const SLOW_MS = 500;
const RUN = new vm.Script("run()");

const SPECIAL = /[.*+?^${}()|[\]\\]/gu;
const WORD = "[\\p{L}\\p{N}_]";

/** The error is made in the other context, so it is not an `Error` of this one. */
const isTimeout = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "ERR_SCRIPT_EXECUTION_TIMEOUT";

/** The matcher for a query, or `undefined` when a regular expression does not compile. */
export function compile(query: Query, limit: number): Matcher | undefined {
  const body = query.regex ? query.text : query.text.replace(SPECIAL, "\\$&");
  const source = query.wholeWord ? `(?<!${WORD})(?:${body})(?!${WORD})` : body;
  let pattern: RegExp;
  try {
    pattern = new RegExp(source, query.caseSensitive ? "gu" : "giu");
  } catch {
    return undefined;
  }
  const scan = (text: string, most: number): Range[] => {
    const found: Range[] = [];
    pattern.lastIndex = 0;
    for (let hit = pattern.exec(text); hit !== null && found.length < most;) {
      const end = hit.index + hit[0].length;
      if (end > hit.index) found.push([hit.index, end]);
      else pattern.lastIndex = end + 1;
      hit = pattern.exec(text);
    }
    return found;
  };
  let slow = false;
  let guarded = false;
  const guard = (work: () => void): boolean => {
    if (slow) return false;
    if (guarded || !query.regex) {
      work();
      return true;
    }
    guarded = true;
    try {
      // Only this timeout can interrupt an expression that backtracks without end.
      RUN.runInNewContext({ run: work }, { timeout: SLOW_MS });
    } catch (error) {
      if (!isTimeout(error)) throw error;
      slow = true;
    } finally {
      guarded = false;
    }
    return !slow;
  };
  const search = (text: string, most: number): Range[] => {
    let found: Range[] = [];
    const done = guard(() => {
      found = scan(text, most);
    });
    return done ? found : [];
  };
  return {
    has: (text) => search(text, 1).length > 0,
    ranges: (text) => search(text, limit),
    guard,
  };
}

/** The same query reading, ignoring what is typed. */
export const sameReading = (a: Query, b: Query): boolean =>
  a.caseSensitive === b.caseSensitive && a.regex === b.regex && a.wholeWord === b.wholeWord;

/** Whether `next` only finds text that already held `prev`: a rescan can skip texts without a `prev` match. */
export function narrows(prev: Query, next: Query): boolean {
  if (!sameReading(prev, next) || prev.regex || prev.wholeWord || prev.text === "") return false;
  return prev.caseSensitive
    ? next.text.includes(prev.text)
    : next.text.toLowerCase().includes(prev.text.toLowerCase());
}

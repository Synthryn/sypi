import { graphemes } from "../../text/graphemes.ts";

/** What `y`, `d` and `c` last took: `p` puts it back, a line at a time when `linewise`. */
export interface VimRegister {
  readonly text: string;
  readonly linewise: boolean;
}

/** One finished normal-mode command: the new draft, what it took into the register, whether typing resumes. */
export interface VimEdit {
  readonly draft: string;
  readonly register?: VimRegister;
  readonly insert?: boolean;
}

/** `pending` is the typed prefix still waiting for its target (`d`, `2d`, `c3`); empty when nothing waits. */
export interface VimStep {
  readonly pending: string;
  readonly edit?: VimEdit;
}

type Range = readonly [from: number, to: number];

const kind = (char: string | undefined): 0 | 1 | 2 =>
  char === undefined || /\s/u.test(char) ? 0 : /[\p{L}\p{N}_]/u.test(char) ? 1 : 2;

const lineStart = (text: string, at: number): number => text.lastIndexOf("\n", at - 1) + 1;
const lineEnd = (text: string, at: number): number => {
  const end = text.indexOf("\n", at);
  return end === -1 ? text.length : end;
};

/** The offset after the grapheme starting at `at`, never past the end of its line. */
const stepRight = (text: string, at: number): number => {
  const first = graphemes(text.slice(at, lineEnd(text, at)))[0];
  return at + (first?.length ?? 0);
};
/** The offset of the grapheme ending at `at`, never before the start of its line. */
const stepLeft = (text: string, at: number): number => {
  const last = graphemes(text.slice(lineStart(text, at), at)).at(-1);
  return at - (last?.length ?? 0);
};

function wordForward(text: string, from: number): number {
  let at = from;
  const here = kind(text[at]);
  if (here !== 0) while (at < text.length && kind(text[at]) === here) at++;
  while (at < text.length && kind(text[at]) === 0) at++;
  return at;
}

function wordEnd(text: string, from: number): number {
  let at = from + 1;
  while (at < text.length && kind(text[at]) === 0) at++;
  const here = kind(text[at]);
  if (here === 0) return Math.min(at, text.length);
  while (at < text.length && kind(text[at]) === here) at++;
  return at;
}

function wordBack(text: string, from: number): number {
  let at = from;
  while (at > 0 && kind(text[at - 1]) === 0) at--;
  const here = kind(text[at - 1]);
  if (here === 0) return at;
  while (at > 0 && kind(text[at - 1]) === here) at--;
  return at;
}

/** The characters `motion` crosses from `at`, `count` times; undefined for a key that is no motion. */
function motionRange(
  text: string,
  at: number,
  motion: string,
  count: number,
  change: boolean,
): Range | undefined {
  let to = at;
  const repeat = (move: (from: number) => number): number => {
    let next = at;
    for (let step = 0; step < count; step++) next = move(next);
    return next;
  };
  switch (motion) {
    case "w":
      // `cw` on a word acts like `ce`; neither crosses the end of the line.
      to = repeat((from) =>
        change && kind(text[from]) !== 0 ? wordEnd(text, from - 1) : wordForward(text, from),
      );
      return [at, Math.min(to, Math.max(lineEnd(text, at), at))];
    case "e":
      return [at, repeat((from) => wordEnd(text, from))];
    case "b":
      return [repeat((from) => wordBack(text, from)), at];
    case "0":
      return [lineStart(text, at), at];
    case "^": {
      const start = lineStart(text, at);
      let first = start;
      while (kind(text[first]) === 0 && text[first] !== "\n" && first < text.length) first++;
      return first <= at ? [first, at] : [at, first];
    }
    case "$":
      return [at, lineEnd(text, at)];
    case "l":
      return [at, repeat((from) => stepRight(text, from))];
    case "h":
      return [repeat((from) => stepLeft(text, from)), at];
    default:
      return undefined;
  }
}

/** The whole lines from `at`'s line, `count` of them, as `[start, end)` including one line break. */
function lineRange(text: string, at: number, count: number): Range {
  let end = lineEnd(text, at);
  for (let line = 1; line < count && end < text.length; line++) end = lineEnd(text, end + 1);
  const start = lineStart(text, at);
  if (end < text.length) return [start, end + 1];
  // The last line takes the break before it, so no empty line is left behind.
  return [start > 0 ? start - 1 : 0, end];
}

const cut = (text: string, [from, to]: Range): string => text.slice(0, from) + text.slice(to);
/** A line register holds the lines without the break that was cut along with them. */
const took = (text: string, [from, to]: Range, linewise: boolean): VimRegister => ({
  text: linewise ? text.slice(from, to).replace(/^\n|\n$/gu, "") : text.slice(from, to),
  linewise,
});
const edit = (draft: string, extra: Omit<VimEdit, "draft"> = {}): VimStep => ({
  pending: "",
  edit: { draft, ...extra },
});

/** `d`, `c` or `y` over `range`. */
function operate(text: string, op: string, range: Range, linewise: boolean): VimStep {
  const register = took(text, range, linewise);
  if (op === "y") return edit(text, { register });
  const lines = linewise && op === "c";
  // `cc` keeps the line itself and empties it.
  const gone: Range = lines ? [lineStart(text, range[0]), lineEnd(text, range[1] - 1)] : range;
  const body = lines ? { text: text.slice(...gone), linewise: true } : register;
  return edit(cut(text, gone), { register: body, ...(op === "c" ? { insert: true } : {}) });
}

/** `p` and `P`: the register's text `count` times, after or before the caret. */
function put(
  text: string,
  at: number,
  register: VimRegister,
  count: number,
  after: boolean,
): string {
  const body = register.text.repeat(count);
  if (!register.linewise) {
    const point = after && at < text.length && text[at] !== "\n" ? stepRight(text, at) : at;
    return text.slice(0, point) + body + text.slice(point);
  }
  const lines = register.text.replace(/\n$/u, "");
  const block = Array.from({ length: count }, () => lines).join("\n");
  if (after) {
    const end = lineEnd(text, at);
    return `${text.slice(0, end)}\n${block}${text.slice(end)}`;
  }
  const start = lineStart(text, at);
  return `${text.slice(0, start)}${block}\n${text.slice(start)}`;
}

/** `[count]` and the operator waiting in `pending`, e.g. `2d3`. */
const PENDING = /^(\d*)([dcy]?)(\d*)$/u;

/**
 * One key of vim normal mode over the draft, the caret at `at`: the motions w e b 0 ^ $ h l as
 * targets of the operators d c y (dd cc yy for lines), x X D C s S Y J r p P o O, and counts.
 * Keys that start nothing are left to the caller to swallow.
 */
export function vimStep(
  draft: string,
  at: number,
  key: string,
  pending: string,
  register: VimRegister,
): VimStep {
  const end = Math.min(at, draft.length);
  // The text field parks the caret after the last character; normal mode stands on it instead.
  const here =
    end > lineStart(draft, end) && end === lineEnd(draft, end) ? stepLeft(draft, end) : end;
  if (pending === "r") {
    if (key.length === 0 || here >= draft.length || draft[here] === "\n") return { pending: "" };
    return edit(draft.slice(0, here) + key + draft.slice(stepRight(draft, here)));
  }
  const [, first = "", op = "", second = ""] = PENDING.exec(pending) ?? [];
  if (/^\d$/u.test(key) && (key !== "0" || (op === "" ? first : second) !== "")) {
    return { pending: op === "" ? first + key : `${first}${op}${second}${key}` };
  }
  const count = Math.max(1, Number(first || 1) * Number(second || 1));
  if (op !== "") {
    if (key === op) {
      return operate(draft, op, lineRange(draft, here, count), true);
    }
    const range = motionRange(draft, here, key, count, op === "c");
    return range === undefined ? { pending: "" } : operate(draft, op, range, false);
  }
  const lineOf = (): Range => [here, lineEnd(draft, here)];
  switch (key) {
    case "d":
    case "c":
    case "y":
      return { pending: `${first}${key}` };
    case "r":
      return { pending: "r" };
    case "x":
    case "s": {
      const range = motionRange(draft, here, "l", count, false) ?? [here, here];
      return operate(draft, key === "s" ? "c" : "d", range, false);
    }
    case "X":
      return operate(
        draft,
        "d",
        motionRange(draft, here, "h", count, false) ?? [here, here],
        false,
      );
    case "D":
      return operate(draft, "d", lineOf(), false);
    case "C":
      return operate(draft, "c", lineOf(), false);
    case "S":
      return operate(draft, "c", lineRange(draft, here, count), true);
    case "Y":
      return operate(draft, "y", lineRange(draft, here, count), true);
    case "p":
    case "P":
      return register.text === ""
        ? { pending: "" }
        : edit(put(draft, here, register, count, key === "p"));
    case "J": {
      const eol = lineEnd(draft, here);
      if (eol >= draft.length) return { pending: "" };
      let next = eol + 1;
      while (draft[next] === " " || draft[next] === "\t") next++;
      const glue =
        next >= draft.length || draft[next] === "\n" || draft[eol - 1] === " " ? "" : " ";
      return edit(draft.slice(0, eol) + glue + draft.slice(next));
    }
    case "o": {
      const eol = lineEnd(draft, here);
      return edit(`${draft.slice(0, eol)}\n${draft.slice(eol)}`, { insert: true });
    }
    case "O": {
      const start = lineStart(draft, here);
      return edit(`${draft.slice(0, start)}\n${draft.slice(start)}`, { insert: true });
    }
    default:
      return { pending: "" };
  }
}

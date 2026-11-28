export type Kind =
  | "literal"
  | "escape"
  | "ref"
  | "class"
  | "anchor"
  | "any"
  | "open"
  | "close"
  | "alt"
  | "quant";

export interface Token {
  /** The pattern text of the token. */
  readonly text: string;
  readonly meaning: string;
  readonly kind: Kind;
  /** Offset in the pattern. */
  readonly at: number;
  /** How deeply the token sits inside groups. */
  readonly depth: number;
  /** A quantifier with no upper limit. */
  readonly unbounded?: boolean;
}

export interface Parsed {
  readonly tokens: readonly Token[];
  /** The capture groups in order: their name, or undefined for a numbered one. */
  readonly captures: readonly (string | undefined)[];
}

const ESCAPES: Readonly<Record<string, string>> = {
  d: "a digit (0-9)",
  D: "anything but a digit",
  w: "a word character (letter, digit or underscore)",
  W: "anything but a word character",
  s: "whitespace (space, tab, new line and the like)",
  S: "anything but whitespace",
  b: "a word boundary",
  B: "a place that is not a word boundary",
  t: "a tab",
  n: "a new line",
  r: "a carriage return",
  v: "a vertical tab",
  f: "a form feed",
  "0": "the null character",
};
const SHORT: Readonly<Record<string, string>> = {
  d: "digit",
  D: "non-digit",
  w: "word character",
  W: "non-word character",
  s: "whitespace",
  S: "non-whitespace",
  t: "tab",
  n: "new line",
  r: "carriage return",
  v: "vertical tab",
  f: "form feed",
  b: "backspace",
  "0": "null",
};
const QUANTIFIER = /(?:[*+?]|\{(\d+)(?:(,)(\d*))?\})\??/y;
const HEX = (digits: number) => new RegExp(`[0-9a-fA-F]{${digits}}`, "y");
const NAMED = /\(\?<([A-Za-z_$][\w$]*)>/y;
const MODIFIERS = /\(\?([a-z]*(?:-[a-z]*)?):/y;
/** Characters that end a run of plain text. */
const PLAIN = "\\[()|^$.*+?";

interface Quantifier {
  readonly text: string;
  readonly min: number;
  readonly max: number | undefined;
  readonly lazy: boolean;
}

function quantifierAt(pattern: string, at: number): Quantifier | undefined {
  QUANTIFIER.lastIndex = at;
  const found = QUANTIFIER.exec(pattern);
  if (found === null) return undefined;
  const text = found[0];
  const lazy = text.endsWith("?") && text.length > 1;
  const first = text[0];
  if (first === "*") return { text, min: 0, max: undefined, lazy };
  if (first === "+") return { text, min: 1, max: undefined, lazy };
  if (first === "?") return { text, min: 0, max: 1, lazy };
  const min = Number(found[1]);
  const max = found[2] === undefined ? min : found[3] === "" ? undefined : Number(found[3]);
  return { text, min, max, lazy };
}

const times = (n: number) => (n === 1 ? "once" : `${n} times`);
function quantifierMeaning({ min, max, lazy }: Quantifier): string {
  const how =
    max === undefined
      ? min === 0
        ? "zero or more times"
        : min === 1
          ? "one or more times"
          : `${min} or more times`
      : min === max
        ? `exactly ${times(min)}`
        : min === 0 && max === 1
          ? "optional (zero or one time)"
          : `between ${min} and ${max} times`;
  return `repeat the previous token ${how}${lazy ? ", as few as possible (lazy)" : ", as many as possible (greedy)"}`;
}

interface Escape {
  readonly length: number;
  readonly meaning: string;
  readonly kind: "escape" | "ref";
  /** How a character class lists it. */
  readonly short: string;
}

/** What the backslash sequence at `at` means. */
function escapeAt(pattern: string, at: number): Escape {
  const next = pattern[at + 1];
  const done = (length: number, meaning: string, kind: Escape["kind"] = "escape", short = "") => ({
    length,
    meaning,
    kind,
    short: short || pattern.slice(at, at + length),
  });
  if (next === undefined) return done(1, "a stray backslash");
  const known = ESCAPES[next];
  if (known !== undefined && !(next === "0" && /\d/u.test(pattern[at + 2] ?? "")))
    return done(2, known, "escape", `\\${next} (${SHORT[next] ?? known})`);
  if (next === "x" && HEX(2).test(pattern.slice(at + 2, at + 4)))
    return done(4, `the character U+00${pattern.slice(at + 2, at + 4).toUpperCase()}`);
  if (next === "u") {
    if (pattern[at + 2] === "{") {
      const close = pattern.indexOf("}", at + 3);
      if (close > 0)
        return done(
          close - at + 1,
          `the character U+${pattern.slice(at + 3, close).toUpperCase()}`,
        );
    } else if (HEX(4).test(pattern.slice(at + 2, at + 6)))
      return done(6, `the character U+${pattern.slice(at + 2, at + 6).toUpperCase()}`);
  }
  if ((next === "p" || next === "P") && pattern[at + 2] === "{") {
    const close = pattern.indexOf("}", at + 3);
    if (close > 0) {
      const property = pattern.slice(at + 3, close);
      return done(
        close - at + 1,
        next === "p"
          ? `a character with the Unicode property ${property}`
          : `a character without the Unicode property ${property}`,
      );
    }
  }
  if (next === "k" && pattern[at + 2] === "<") {
    const close = pattern.indexOf(">", at + 3);
    if (close > 0)
      return done(
        close - at + 1,
        `the same text the group named “${pattern.slice(at + 3, close)}” matched`,
        "ref",
      );
  }
  if (next === "c" && /[A-Za-z]/u.test(pattern[at + 2] ?? ""))
    return done(3, `the control character Ctrl-${(pattern[at + 2] ?? "").toUpperCase()}`);
  const digits = /^[1-9]\d*/u.exec(pattern.slice(at + 1))?.[0];
  if (digits !== undefined)
    return done(
      digits.length + 1,
      `the same text capture group ${digits} matched`,
      "ref",
      `\\${digits}`,
    );
  return done(2, `the character “${next}” itself`, "escape", `\\${next}`);
}

/** A class body such as `a-z\d_` as a list of its members. */
function classMembers(body: string): string {
  const items: string[] = [];
  let k = 0;
  while (k < body.length) {
    const first = body[k] ?? "";
    let item = first;
    if (first === "\\") {
      const escape = escapeAt(body, k);
      item = escape.short;
      k += escape.length;
    } else k += 1;
    if (body[k] === "-" && k + 1 < body.length && !item.includes(" ")) {
      const upper = body[k + 1] === "\\" ? escapeAt(body, k + 1) : undefined;
      const end = upper === undefined ? (body[k + 1] ?? "") : upper.short.split(" ")[0];
      items.push(`${item}-${end}`);
      k += 1 + (upper === undefined ? 1 : upper.length);
    } else items.push(item);
  }
  return items.join(", ");
}

/** Reads a character class starting at `[`; returns its full text. */
function classEnd(pattern: string, at: number, nested: boolean): number {
  let depth = 0;
  for (let k = at; k < pattern.length; k++) {
    const c = pattern[k];
    if (c === "\\") k += 1;
    else if (c === "[" && (nested || k === at)) depth += 1;
    else if (c === "]") {
      depth -= 1;
      if (depth === 0) return k + 1;
    }
  }
  return pattern.length;
}

const LOOKS: readonly (readonly [string, string, string])[] = [
  ["(?:", "start of a group that does not capture", "non-capturing group"],
  ["(?=", "start of a lookahead: what follows must match, but is not consumed", "lookahead"],
  ["(?!", "start of a negative lookahead: what follows must not match", "negative lookahead"],
  ["(?<=", "start of a lookbehind: what precedes must match", "lookbehind"],
  ["(?<!", "start of a negative lookbehind: what precedes must not match", "negative lookbehind"],
];

/** Splits a pattern into tokens, each with what it means; a syntax error is reported by the caller. */
export function parse(pattern: string, flags: string): Parsed {
  const tokens: Token[] = [];
  const captures: (string | undefined)[] = [];
  const open: string[] = [];
  const multiline = flags.includes("m");
  let at = 0;
  const add = (text: string, meaning: string, kind: Kind, extra: Partial<Token> = {}) => {
    tokens.push({ text, meaning, kind, at, depth: open.length, ...extra });
    at += text.length;
  };
  while (at < pattern.length) {
    const c = pattern[at] as string;
    if (c === "\\") {
      const escape = escapeAt(pattern, at);
      add(pattern.slice(at, at + escape.length), escape.meaning, escape.kind);
    } else if (c === "[") {
      const end = classEnd(pattern, at, flags.includes("v"));
      const text = pattern.slice(at, end);
      const negated = text[1] === "^";
      const body = text.slice(negated ? 2 : 1, text.endsWith("]") ? -1 : undefined);
      add(
        text,
        `any one character ${negated ? "not " : ""}in: ${classMembers(body) || "(nothing)"}`,
        "class",
      );
    } else if (c === "(") {
      const look = LOOKS.find(([head]) => pattern.startsWith(head, at));
      NAMED.lastIndex = at;
      MODIFIERS.lastIndex = at;
      const named = NAMED.exec(pattern);
      const modifiers = pattern.startsWith("(?", at) ? MODIFIERS.exec(pattern) : null;
      let label: string;
      let text: string;
      let meaning: string;
      if (look !== undefined) {
        [text, meaning, label] = look;
      } else if (named !== null) {
        captures.push(named[1]);
        label = `capture group ${captures.length}`;
        text = named[0];
        meaning = `start of ${label}, named “${named[1]}”`;
      } else if (modifiers !== null) {
        text = modifiers[0];
        label = "group with changed flags";
        meaning = `start of a group where the flags change (${modifiers[1] || "none"})`;
      } else {
        captures.push(undefined);
        label = `capture group ${captures.length}`;
        text = "(";
        meaning = `start of ${label}`;
      }
      add(text, meaning, "open");
      open.push(label);
    } else if (c === ")") {
      const label = open.pop();
      add(
        ")",
        label === undefined ? "a closing parenthesis with no group open" : `end of the ${label}`,
        "close",
      );
    } else if (c === "|") {
      add("|", "or: either what came before or what follows", "alt");
    } else if (c === "^" || c === "$") {
      add(
        c,
        `${c === "^" ? "the start" : "the end"} of ${multiline ? "a line" : "the input"}`,
        "anchor",
      );
    } else if (c === ".") {
      add(
        ".",
        flags.includes("s")
          ? "any character, new lines included"
          : "any character except a new line",
        "any",
      );
    } else {
      const quant = quantifierAt(pattern, at);
      if (quant !== undefined)
        add(quant.text, quantifierMeaning(quant), "quant", { unbounded: quant.max === undefined });
      else {
        let end = at + 1;
        while (end < pattern.length && !PLAIN.includes(pattern[end] as string)) {
          if (pattern[end] === "{" && quantifierAt(pattern, end) !== undefined) break;
          end += 1;
        }
        if (end - at > 1 && quantifierAt(pattern, end) !== undefined) end -= 1;
        const text = pattern.slice(at, end);
        add(
          text,
          `the text “${text}”${flags.includes("i") ? " (any letter case)" : ""}`,
          "literal",
        );
      }
    }
  }
  return { tokens, captures };
}

/** What each flag does. */
export const FLAG_MEANINGS: Readonly<Record<string, string>> = {
  d: "report the start and end of every group",
  g: "find every match, not just the first",
  i: "ignore letter case",
  m: "^ and $ match at every line",
  s: ". also matches a new line",
  u: "treat the text as Unicode code points",
  v: "Unicode sets: nested classes and set operations",
  y: "match only at the position where the last match ended",
};

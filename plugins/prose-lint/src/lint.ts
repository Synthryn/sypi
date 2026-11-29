import type { Rule } from "./config.ts";
import { WORDS } from "./words.ts";

export type Severity = "error" | "warning" | "info";
/** A change to the text: replace `start` to `end` with `text` (nothing deletes). */
export interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}
export interface Finding {
  readonly rule: Rule;
  readonly severity: Severity;
  readonly offset: number;
  readonly line: number;
  readonly column: number;
  /** The words the finding is about, on one line and shortened. */
  readonly excerpt: string;
  readonly message: string;
  readonly edit?: Edit;
}
export interface Options {
  readonly rules: ReadonlySet<Rule>;
  readonly sentenceWords: number;
  /** Avoided term (lower case) to the preferred one. */
  readonly glossary: ReadonlyMap<string, string>;
  /** Accepted words (lower case). */
  readonly dictionary: ReadonlySet<string>;
  readonly extraWeaselWords: readonly string[];
}
/** How a file is read: prose as it is, a commit message without its comments, code by its comments only. */
export type Kind = "prose" | "commit" | "code";

export const SEVERITY: Readonly<Record<Rule, Severity>> = {
  "repeated-word": "error",
  spelling: "error",
  weasel: "warning",
  "long-sentence": "warning",
  terminology: "warning",
  passive: "info",
  wordy: "info",
};

const CODE =
  /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|ya?ml|toml|sql|lua|css|scss)$/iu;
const HASH = /\.(?:py|rb|sh|bash|zsh|ya?ml|toml)$/iu;
const DASHES = /\.(?:sql|lua)$/iu;

export function kindOf(path: string): Kind {
  if (/(?:^|\/)(?:COMMIT_EDITMSG|MERGE_MSG|TAG_EDITMSG)$/u.test(path)) return "commit";
  return CODE.test(path) ? "code" : "prose";
}

const spaces = (text: string) => text.replace(/[^\n]/gu, " ");

/** The text with everything that is not prose replaced by spaces, so offsets stay the same. */
export function mask(text: string, kind: Kind, path = ""): string {
  const lines = text.split("\n");
  const out = text.split("");
  const blank = (from: number, to: number) => {
    for (let at = from; at < to; at++) if (text[at] !== "\n") out[at] = " ";
  };
  let at = 0;
  let fence = "";
  let block = false;
  let front = text.startsWith("---\n");
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n] ?? "";
    const end = at + line.length;
    if (kind === "code") {
      let from = -1;
      let to = end;
      if (block) {
        const close = line.indexOf("*/");
        to = close < 0 ? end : at + close;
        from = at + (/^\s*\*(?!\/)/u.exec(line)?.[0].length ?? 0);
        if (close >= 0) block = false;
      } else {
        const start = /\/\*|(?<!:)\/\/|(?<![\w$&])#(?![[!])|(?<![\w-])--(?=\s)/gu;
        for (let m = start.exec(line); m && from < 0; m = start.exec(line)) {
          if (m[0] === "#" && path !== "" && !HASH.test(path)) continue;
          if (m[0] === "--" && path !== "" && !DASHES.test(path)) continue;
          if (m[0] === "/*") {
            const close = line.indexOf("*/", m.index + 2);
            if (close < 0) block = true;
            else to = at + close;
          }
          from = at + m.index + m[0].length;
        }
      }
      if (from < 0) blank(at, end);
      else {
        blank(at, from);
        blank(to, end);
      }
    } else if (
      kind === "commit" &&
      (line.startsWith("#") || /^[A-Z][A-Za-z-]+: .*<.*@.*>$/u.test(line))
    )
      blank(at, end);
    else if (front) {
      blank(at, end);
      if (n > 0 && /^---\s*$/u.test(line)) front = false;
    } else if (fence !== "") {
      blank(at, end);
      if (line.trimStart().startsWith(fence)) fence = "";
    } else {
      const opening = /^\s*(`{3}|~{3})/u.exec(line);
      if (opening) {
        fence = opening[1] ?? "";
        blank(at, end);
      }
    }
    at = end + 1;
  }
  const joined = out.join("");
  if (kind === "code") return joined;
  // Spans inside a line: inline code, link targets, bare URLs, HTML tags, reference definitions.
  return joined
    .replace(/`[^`\n]*`/gu, spaces)
    .replace(/\]\([^)\n]*\)/gu, (m) => `]${spaces(m.slice(1))}`)
    .replace(/(?:https?|ftp):\/\/[^\s)>\]]+|<[^<>\n]+>|\bwww\.[^\s)>\]]+/gu, spaces)
    .replace(/^\s*\[[^\]\n]+\]:\s.*$/gmu, spaces);
}

const ABBREVIATIONS = new Set([
  "e.g",
  "i.e",
  "etc",
  "vs",
  "dr",
  "mr",
  "mrs",
  "ms",
  "approx",
  "cf",
  "fig",
  "inc",
]);
const TERMINATOR = /[.!?]+["')\]]*(?=\s|$)/gu;
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
const wordCount = (text: string) => text.match(WORD)?.length ?? 0;

/** Sentences of the masked text as [start, end) offsets: paragraphs, headings, list items and table rows end one. */
export function sentences(text: string): [number, number][] {
  const out: [number, number][] = [];
  const cut = (from: number, to: number) => {
    const body = text.slice(from, to);
    let start = from;
    for (let m = TERMINATOR.exec(body); m; m = TERMINATOR.exec(body)) {
      const word = /([A-Za-z.]+)$/u.exec(body.slice(0, m.index))?.[1]?.toLowerCase() ?? "";
      const next = body.slice(m.index + m[0].length).trimStart();
      if (m[0].startsWith(".") && (ABBREVIATIONS.has(word) || /^[a-z]/u.test(next))) continue;
      out.push([start, from + m.index + m[0].length]);
      start = to - next.length;
    }
    if (body.slice(start - from).trim() !== "") out.push([start, to]);
  };
  let from = -1;
  let to = -1;
  const flush = () => {
    if (from >= 0) cut(from, to);
    from = -1;
  };
  let at = 0;
  for (const line of text.split("\n")) {
    const lead = line.length - line.trimStart().length;
    const own = /^\s*(?:#{1,6}\s|\||[-=*_]{3,}\s*$)/u.test(line);
    if (line.trim() === "") flush();
    else if (own || /^\s*(?:[-*+]|\d+[.)])\s/u.test(line)) {
      flush();
      const marker = own ? 0 : (/^\s*(?:[-*+]|\d+[.)])\s+/u.exec(line)?.[0].length ?? lead);
      if (own) cut(at + lead, at + line.trimEnd().length);
      else {
        from = at + marker;
        to = at + line.trimEnd().length;
      }
    } else {
      if (from < 0) from = at + lead;
      to = at + line.trimEnd().length;
    }
    at += line.length + 1;
  }
  flush();
  return out;
}

const IRREGULAR = new Set(
  "awoken beaten become begun bent bitten blown broken brought built bought caught chosen come cut dealt done drawn driven drunk eaten fallen felt fought found flown forgotten forgiven frozen gotten given gone grown heard hidden held hurt kept known laid led left lent lost made meant met paid put read ridden risen run said seen sent set shaken shown shut sold spoken spent split spread stolen struck sung sunk taken taught thrown told thought torn understood won woken worn written".split(
    " ",
  ),
);
const NOT_PASSIVE = new Set(
  "need needed indeed speed feed seed breed bleed proceed exceed succeed embed shed bed weed greed freed agreed".split(
    " ",
  ),
);
const WEASEL =
  "very really quite fairly rather somewhat extremely basically actually simply obviously clearly easily arguably virtually essentially literally totally relatively mostly generally kind-of sort-of a-bit a-lot in-some-cases"
    .split(" ")
    .map((word) => word.replaceAll("-", " "));
const WORDY: Readonly<Record<string, string>> = {
  "in order to": "to",
  "due to the fact that": "because",
  "at this point in time": "now",
  "at the present time": "now",
  "in the event that": "if",
  "a large number of": "many",
  "a majority of": "most",
  "the vast majority of": "most",
  "for the purpose of": "for",
  "with regard to": "about",
  "with respect to": "about",
  "has the ability to": "can",
  "is able to": "can",
  "in spite of the fact that": "although",
  "prior to": "before",
  "subsequent to": "after",
  "make use of": "use",
  utilize: "use",
  utilise: "use",
  "on a regular basis": "regularly",
  "in the near future": "soon",
  "each and every": "every",
  "first and foremost": "first",
  "whether or not": "whether",
  "as of yet": "yet",
  "in close proximity to": "near",
};
const LEFT = "(?<![\\p{L}\\p{N}'’_-])";
const RIGHT = "(?![\\p{L}\\p{N}'’_-])";
const phrase = (term: string) => term.trim().split(/\s+/u).map(escape).join("\\s+");
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const alternation = (terms: readonly string[]) =>
  new RegExp(
    `${LEFT}(?:${terms
      .toSorted((a, b) => b.length - a.length)
      .map(phrase)
      .join("|")})${RIGHT}`,
    "giu",
  );
const fit = (given: string, replacement: string) =>
  /^\p{Lu}/u.test(given) && replacement !== ""
    ? replacement[0]?.toUpperCase() + replacement.slice(1)
    : replacement;
const flat = (text: string, max = 60) => {
  const one = text.replace(/\s+/gu, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

let words: Set<string> | undefined;
let list: string[] | undefined;
const base = () => {
  list ??= WORDS.split(" ");
  words ??= new Set(list);
  return { list, words };
};

function knownWord(word: string, extra: ReadonlySet<string>): boolean {
  const { words: set } = base();
  const has = (w: string) => w.length > 1 && (set.has(w) || extra.has(w));
  if (word.length < 3 || has(word)) return true;
  const w = word;
  const stem = (suffix: string, add = "") =>
    w.endsWith(suffix) && has(w.slice(0, -suffix.length) + add);
  return (
    stem("s") ||
    stem("es") ||
    stem("ies", "y") ||
    stem("ed") ||
    stem("d") ||
    stem("ied", "y") ||
    stem("ing") ||
    stem("ing", "e") ||
    stem("ly") ||
    stem("er") ||
    stem("est") ||
    stem("ers") ||
    (/(.)\1ing$|(.)\2ed$/u.test(w) && has(w.slice(0, -4)))
  );
}

/** 0 when `a` is not one edit from `b`; else 1 for a neighbour swap, 2 for a substitution, 3 for an insertion or deletion. */
function editKind(a: string, b: string): 0 | 1 | 2 | 3 {
  if (a === b || Math.abs(a.length - b.length) > 1) return 0;
  if (a.length === b.length) {
    const at: number[] = [];
    for (let i = 0; i < a.length && at.length < 3; i++) if (a[i] !== b[i]) at.push(i);
    const [i = 0, j = 0] = at;
    if (at.length === 1) return 2;
    return at.length === 2 && j === i + 1 && a[i] === b[j] && a[j] === b[i] ? 1 : 0;
  }
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < short.length && long[i] === short[i]) i++;
  return long.slice(i + 1) === short.slice(i) ? 3 : 0;
}

function near(word: string, extra: ReadonlySet<string>): string[] {
  const ranked = [...new Set([...base().list, ...extra])]
    .filter((w) => w.length > 2)
    .map((w) => [w, editKind(word, w)] as const)
    .filter(([, kind]) => kind !== 0)
    .toSorted((x, y) => x[1] - y[1]);
  return ranked.slice(0, 3).map(([w]) => w);
}

/** Every finding of the enabled rules in `text` (already masked), by position. */
export function lint(
  source: string,
  text: string,
  options: Options,
): { findings: Finding[]; words: number } {
  const starts = [0];
  for (let at = source.indexOf("\n"); at >= 0; at = source.indexOf("\n", at + 1))
    starts.push(at + 1);
  const where = (offset: number) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((starts[mid] ?? 0) <= offset) low = mid;
      else high = mid - 1;
    }
    return { line: low + 1, column: offset - (starts[low] ?? 0) + 1 };
  };
  const found: Finding[] = [];
  const add = (rule: Rule, offset: number, excerpt: string, message: string, edit?: Edit) =>
    found.push({
      rule,
      severity: SEVERITY[rule],
      offset,
      ...where(offset),
      excerpt: flat(excerpt),
      message,
      ...(edit ? { edit } : {}),
    });
  const on = (rule: Rule) => options.rules.has(rule);
  /** Deleting a word: its trailing blanks go too, but not at a sentence start (the next word would need a capital). */
  const removal = (start: number, end: number): Edit | undefined => {
    const before = text.slice(0, start).trimEnd();
    const prior = before.at(-1);
    if (
      prior === undefined ||
      /[.!?:\n#*>-]/u.test(prior) ||
      text.slice(before.length, start).includes("\n")
    )
      return undefined;
    return { start: before.length, end, text: "" };
  };

  if (on("passive"))
    for (const m of text.matchAll(
      /(?<![\p{L}'’])(?:am|are|is|was|were|be|been|being)\s+(?:(?:\w+ly|not|also|then|still|always|never)\s+)?([a-z]+)(?![\p{L}'’])/giu,
    )) {
      const w = (m[1] ?? "").toLowerCase();
      if ((IRREGULAR.has(w) || (w.length >= 5 && w.endsWith("ed"))) && !NOT_PASSIVE.has(w))
        add("passive", m.index, m[0], `Passive voice (“${flat(m[0])}”): say who or what does it.`);
    }
  if (on("weasel"))
    for (const m of text.matchAll(alternation([...WEASEL, ...options.extraWeaselWords])))
      add(
        "weasel",
        m.index,
        m[0],
        `“${flat(m[0])}” is vague: cut it or give the fact.`,
        removal(m.index, m.index + m[0].length),
      );
  if (on("wordy"))
    for (const m of text.matchAll(alternation(Object.keys(WORDY)))) {
      const use = WORDY[flat(m[0], 80).toLowerCase()] ?? "";
      add("wordy", m.index, m[0], `Wordy: “${use}” says the same.`, {
        start: m.index,
        end: m.index + m[0].length,
        text: fit(m[0], use),
      });
    }
  if (on("repeated-word"))
    for (const m of text.matchAll(
      /(?<![\p{L}\p{N}'’])([\p{L}']{2,})([ \t]+|[ \t]*\n[ \t]*)\1(?![\p{L}\p{N}'’])/giu,
    )) {
      const first = (m[1] ?? "").toLowerCase();
      if (first === "had" || first === "that") continue;
      const from = m.index + (m[1]?.length ?? 0);
      add("repeated-word", m.index, m[0], `Repeated word: “${m[1]}”.`, {
        start: from,
        end: m.index + m[0].length,
        text: "",
      });
    }
  if (on("terminology") && options.glossary.size > 0) {
    const preferred = [...new Set(options.glossary.values())];
    const spans = [...text.matchAll(alternation(preferred))].map(
      (m) => [m.index, m.index + m[0].length] as const,
    );
    for (const m of text.matchAll(alternation([...options.glossary.keys()]))) {
      if (spans.some(([from, to]) => from <= m.index && m.index + m[0].length <= to)) continue;
      const use = options.glossary.get(flat(m[0], 80).toLowerCase());
      if (use === undefined) continue;
      add(
        "terminology",
        m.index,
        m[0],
        `Use “${use}” instead of “${flat(m[0])}” (project glossary).`,
        { start: m.index, end: m.index + m[0].length, text: fit(m[0], use) },
      );
    }
  }
  if (on("spelling"))
    for (const m of text.matchAll(
      /(?<![\p{L}\p{N}_@#$\\/.])\p{L}{3,}(?![\p{L}\p{N}_'’/]|\.[\p{L}\p{N}])/gu,
    )) {
      if (/\p{Lu}/u.test(m[0]) || knownWord(m[0], options.dictionary)) continue;
      const guess = near(m[0], options.dictionary);
      add(
        "spelling",
        m.index,
        m[0],
        `Unknown word “${m[0]}”${guess.length > 0 ? `. Did you mean ${guess.map((g) => `“${g}”`).join(", ")}?` : "."}`,
        guess[0] === undefined
          ? undefined
          : { start: m.index, end: m.index + m[0].length, text: guess[0] },
      );
    }
  let total = 0;
  for (const [from, to] of sentences(text)) {
    const count = wordCount(text.slice(from, to));
    total += count;
    if (on("long-sentence") && count > options.sentenceWords)
      add(
        "long-sentence",
        from,
        text.slice(from, to),
        `${count} words in one sentence (the limit is ${options.sentenceWords}): split it.`,
      );
  }
  found.sort((a, b) => a.offset - b.offset || a.rule.localeCompare(b.rule));
  return { findings: found, words: total };
}

/** The text with the edits applied; an edit that overlaps an earlier one is left out. */
export function applyEdits(
  text: string,
  edits: readonly Edit[],
): { text: string; applied: number } {
  let out = "";
  let at = 0;
  let applied = 0;
  for (const edit of edits.toSorted((a, b) => a.start - b.start)) {
    if (edit.start < at) continue;
    out += text.slice(at, edit.start) + edit.text;
    at = edit.end;
    applied++;
  }
  return { text: out + text.slice(at), applied };
}

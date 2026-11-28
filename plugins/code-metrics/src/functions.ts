import type { Kind } from "./languages.ts";
import type { Tok } from "./lex.ts";

export interface Fn {
  readonly name: string;
  /** First and last line of the function. */
  readonly line: number;
  readonly end: number;
  /** Cyclomatic complexity: one path plus one for every decision point in its own body. */
  readonly complexity: number;
}

/** A named function's place in the token list: body tokens `from` up to (not including) `to`. */
interface Span {
  readonly name: string;
  readonly line: number;
  readonly end: number;
  readonly from: number;
  readonly to: number;
}

type Words = Readonly<Record<string, true>>;
const words = (list: string): Words =>
  Object.fromEntries(list.split(" ").map((word) => [word, true] as const));

/** Words that add a path, per language; `&&`, `||` and the like are operators, handled apart. */
const DECISIONS: Readonly<Record<Kind, Words>> = {
  js: words("if for while case catch"),
  py: words("if elif for while except case and or"),
  go: words("if for while case"),
  rs: words("if while for"),
};
const LOGIC: Words = words("&& || ?? &&= ||= ??=");
const PAIRS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };
/** A name before `(` that starts a statement, not a method. */
const NOT_METHOD = words(
  "if for while switch catch function return with typeof await yield new delete void super import else do in of case throw async",
);
/** A `{` after one of these, in a return type, opens a type, not the body. */
const TYPE_OPEN = [":", "|", "&", "<", ",", "=>"];
/** Go keywords that end a search for a function's body: the signature was only a type. */
const GO_STOP = words("for if switch select var const type return go defer package import");
/** Tokens that end the search back from `=>` for the name a function is bound to. */
const STOPS = [";", "{", "}", ",", "(", "[", "?"];

interface Pairs {
  readonly close: readonly number[];
  readonly open: readonly number[];
}

/** Where each bracket's partner is (-1 when it has none). */
function pairs(toks: readonly Tok[]): Pairs {
  const close = Array.from({ length: toks.length }, () => -1);
  const open = Array.from({ length: toks.length }, () => -1);
  const stack: number[] = [];
  toks.forEach((tok, at) => {
    if (tok.k !== "op") return;
    if (PAIRS[tok.s] !== undefined) stack.push(at);
    else if (tok.s === ")" || tok.s === "]" || tok.s === "}") {
      const top = stack.at(-1);
      if (top !== undefined && PAIRS[toks[top]?.s ?? ""] === tok.s) {
        stack.pop();
        close[top] = at;
        open[at] = top;
      }
    }
  });
  return { close, open };
}

const isId = (tok: Tok | undefined): tok is Tok => tok?.k === "id";

/** The `{` of a body after a parameter list closed at `k - 1`, skipping a return type annotation. */
function jsBody(toks: readonly Tok[], close: readonly number[], k: number): number | undefined {
  if (toks[k]?.s === "{") return k;
  if (toks[k]?.s !== ":") return undefined;
  let at = k + 1;
  for (let steps = 0; at < toks.length && steps < 200; steps += 1, at += 1) {
    const tok = toks[at];
    if (tok?.k !== "op") continue;
    if (
      tok.s === "(" ||
      tok.s === "[" ||
      (tok.s === "{" && TYPE_OPEN.includes(toks[at - 1]?.s ?? ""))
    ) {
      if ((close[at] ?? -1) < 0) return undefined;
      at = close[at] ?? at;
    } else if (tok.s === "{") return at;
    else if (tok.s === ";" || tok.s === "=" || tok.s === "}" || tok.s === ")") return undefined;
  }
  return undefined;
}

/** After `(` at `open`, the body's `{` for languages whose signatures end at it; `stop` ends a search. */
function bodyAfter(
  toks: readonly Tok[],
  close: readonly number[],
  from: number,
  stop: (tok: Tok) => boolean,
): number | undefined {
  for (let at = from, steps = 0; at < toks.length && steps < 300; steps += 1, at += 1) {
    const tok = toks[at];
    if (tok === undefined || stop(tok)) return undefined;
    if (tok.k !== "op") continue;
    if (tok.s === "(" || tok.s === "[") {
      if ((close[at] ?? -1) < 0) return undefined;
      at = close[at] ?? at;
    } else if (tok.s === "{") {
      const before = toks[at - 1]?.s;
      if (before !== "struct" && before !== "interface") return at;
      at = close[at] ?? at;
    }
  }
  return undefined;
}

/** `<...>` generics starting at `at`; the index after them. */
function skipGenerics(toks: readonly Tok[], at: number): number {
  if (toks[at]?.s !== "<") return at;
  let depth = 0;
  for (let i = at; i < toks.length && i < at + 200; i += 1) {
    const s = toks[i]?.s;
    if (s === "<") depth += 1;
    else if (s === ">") depth -= 1;
    else if (s === ">>") depth -= 2;
    else if (s === ";" || s === "{") return at;
    if (depth <= 0) return i + 1;
  }
  return at;
}

function span(
  toks: readonly Tok[],
  close: readonly number[],
  name: Tok,
  body: number | undefined,
): Span[] {
  const end = body === undefined ? -1 : (close[body] ?? -1);
  if (body === undefined || end < 0) return [];
  return [
    { name: name.s, line: name.line, end: toks[end]?.line ?? name.line, from: body + 1, to: end },
  ];
}

function jsSpans(toks: readonly Tok[], { close, open }: Pairs): Span[] {
  const out: Span[] = [];
  toks.forEach((tok, i) => {
    const prev = toks[i - 1];
    if (tok.k === "id" && tok.s === "function" && prev?.s !== ".") {
      let at = i + 1;
      if (toks[at]?.s === "*") at += 1;
      const name = toks[at];
      if (!isId(name)) return;
      at = skipGenerics(toks, at + 1);
      if (toks[at]?.s !== "(") return;
      out.push(...span(toks, close, name, jsBody(toks, close, (close[at] ?? -2) + 1)));
    } else if (
      tok.k === "id" &&
      NOT_METHOD[tok.s] !== true &&
      toks[i + 1]?.s === "(" &&
      prev?.s !== "." &&
      prev?.s !== "?." &&
      prev?.s !== "function" &&
      prev?.s !== "new" &&
      prev?.s !== "extends"
    ) {
      out.push(...span(toks, close, tok, jsBody(toks, close, (close[i + 1] ?? -2) + 1)));
    } else if (tok.s === "=>" && tok.k === "op" && toks[i + 1]?.s === "{") {
      // A function bound to a name; a callback has no name of its own and stays in its caller.
      for (let p = i - 1, steps = 0; p > 0 && steps < 80; steps += 1, p -= 1) {
        const before = toks[p];
        if (before?.k !== "op") continue;
        if (before.s === ")" || before.s === "]") {
          if ((open[p] ?? -1) < 0) break;
          p = open[p] ?? p;
        } else if (before.s === "=") {
          const typed = toks[p - 2]?.s === ":";
          const name = toks[typed ? p - 3 : p - 1];
          if (isId(name)) out.push(...span(toks, close, name, i + 1));
          break;
        } else if (before.s === ":") {
          const key = toks[p - 1];
          if (isId(key) && (toks[p - 2]?.s === "{" || toks[p - 2]?.s === ",")) {
            out.push(...span(toks, close, key, i + 1));
            break;
          }
        } else if (STOPS.includes(before.s)) break;
      }
    }
  });
  return out;
}

function goSpans(toks: readonly Tok[], { close }: Pairs): Span[] {
  const out: Span[] = [];
  toks.forEach((tok, i) => {
    if (tok.k !== "id" || tok.s !== "func") return;
    let at = i + 1;
    if (toks[at]?.s === "(") {
      // A receiver, or the parameters of a function literal: only a name after it makes a method.
      at = (close[at] ?? -2) + 1;
      if (!isId(toks[at]) || (toks[at + 1]?.s !== "(" && toks[at + 1]?.s !== "[")) return;
    } else if (!isId(toks[at]) || (toks[at + 1]?.s !== "(" && toks[at + 1]?.s !== "[")) return;
    const name = toks[at];
    if (name === undefined) return;
    let params = at + 1;
    if (toks[params]?.s === "[") params = (close[params] ?? -2) + 1;
    if (toks[params]?.s !== "(" || (close[params] ?? -1) < 0) return;
    const body = bodyAfter(
      toks,
      close,
      (close[params] ?? 0) + 1,
      (t) => GO_STOP[t.s] === true || t.s === "=" || t.s === ":=" || t.s === ";" || t.s === "}",
    );
    out.push(...span(toks, close, name, body));
  });
  return out;
}

function rustSpans(toks: readonly Tok[], { close }: Pairs): Span[] {
  const out: Span[] = [];
  toks.forEach((tok, i) => {
    const name = toks[i + 1];
    if (tok.k !== "id" || tok.s !== "fn" || !isId(name)) return;
    const params = skipGenerics(toks, i + 2);
    if (toks[params]?.s !== "(" || (close[params] ?? -1) < 0) return;
    const body = bodyAfter(
      toks,
      close,
      (close[params] ?? 0) + 1,
      (t) => t.s === ";" || t.s === "}",
    );
    out.push(...span(toks, close, name, body));
  });
  return out;
}

function pythonSpans(toks: readonly Tok[]): Span[] {
  const out: Span[] = [];
  toks.forEach((tok, i) => {
    const name = toks[i + 1];
    if (tok.k !== "id" || tok.s !== "def" || !isId(name)) return;
    const prev = toks[i - 1];
    const lead = prev?.s === "async" && prev.bol ? prev : tok;
    if (!lead.bol) return;
    let to = i + 2;
    while (to < toks.length && !(toks[to]?.bol === true && (toks[to]?.col ?? 0) <= lead.col))
      to += 1;
    out.push({ name: name.s, line: tok.line, end: toks[to - 1]?.end ?? tok.line, from: i, to });
  });
  return out;
}

function valueEnds(prev: Tok | undefined): boolean {
  if (prev === undefined) return false;
  if (prev.k === "num" || prev.k === "str") return true;
  if (prev.k === "id") return !["move", "return", "in", "async", "else"].includes(prev.s);
  return prev.s === ")" || prev.s === "]";
}

/** How many paths token `i` adds to the function that holds it. */
function weight(toks: readonly Tok[], i: number, kind: Kind): number {
  const tok = toks[i];
  if (tok === undefined) return 0;
  const prev = toks[i - 1];
  const next = toks[i + 1];
  if (tok.k === "op") {
    if (LOGIC[tok.s] === true) return kind === "rs" && tok.s === "||" && !valueEnds(prev) ? 0 : 1;
    if (tok.s === "?" && kind === "js") return next?.s === "," || next?.s === ")" ? 0 : 1;
    return tok.s === "=>" && kind === "rs" ? 1 : 0;
  }
  if (tok.k !== "id" || prev?.s === "." || prev?.s === "?." || DECISIONS[kind][tok.s] !== true)
    return 0;
  if (kind === "rs" && tok.s === "for") return next?.s === "<" ? 0 : 1;
  if (kind === "py" && tok.s === "case") return tok.bol ? 1 : 0;
  return 1;
}

/** The named functions of a file with the cyclomatic complexity of each, nested ones counted apart. */
export function functionsOf(toks: readonly Tok[], kind: Kind): Fn[] {
  const found = pairs(toks);
  const spans =
    kind === "py"
      ? pythonSpans(toks)
      : kind === "js"
        ? jsSpans(toks, found)
        : kind === "go"
          ? goSpans(toks, found)
          : rustSpans(toks, found);
  const counts = spans.map(() => 1);
  const order = spans
    .map((_, at) => at)
    .filter((at) => (spans[at]?.to ?? 0) > (spans[at]?.from ?? 0))
    .toSorted(
      (a, b) =>
        (spans[a]?.from ?? 0) - (spans[b]?.from ?? 0) || (spans[b]?.to ?? 0) - (spans[a]?.to ?? 0),
    );
  const stack: number[] = [];
  let next = 0;
  for (let i = 0; i < toks.length; i += 1) {
    while (stack.length > 0 && (spans[stack[stack.length - 1] ?? 0]?.to ?? 0) <= i) stack.pop();
    while (next < order.length && (spans[order[next] ?? 0]?.from ?? 0) <= i) {
      stack.push(order[next] ?? 0);
      next += 1;
    }
    const top = stack.at(-1);
    if (top !== undefined) counts[top] = (counts[top] ?? 1) + weight(toks, i, kind);
  }
  return spans.map((one, at) => ({
    name: one.name,
    line: one.line,
    end: one.end,
    complexity: counts[at] ?? 1,
  }));
}

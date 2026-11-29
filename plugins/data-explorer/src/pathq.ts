import { Refusal } from "./infer.ts";

export interface Hit {
  readonly path: string;
  readonly value: unknown;
}

type Test = (value: unknown) => boolean;
type Step =
  | { kind: "key"; key: string; deep: boolean }
  | { kind: "index"; at: number }
  | { kind: "slice"; from: number | undefined; to: number | undefined }
  | { kind: "all"; deep: boolean }
  | { kind: "filter"; test: Test };

const IDENT = /[A-Za-z0-9_$-]/u;
const MAX_RESULTS = 2000;
export const MAX_DEPTH = 64;

export const isContainer = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

/** The text a key takes inside a path: `.name` when plain, else `["…"]`. */
export const keyPath = (parent: string, key: string | number) =>
  typeof key === "number"
    ? `${parent}[${key}]`
    : /^[A-Za-z_][A-Za-z0-9_]*$/u.test(key)
      ? `${parent}.${key}`
      : `${parent}[${JSON.stringify(key)}]`;

function literal(text: string): unknown {
  const t = text.trim();
  if (/^(["']).*\1$/su.test(t)) return t.slice(1, -1);
  if (t === "true") return true;
  if (t === "false") return false;
  if (t === "null") return null;
  return t !== "" && Number.isFinite(Number(t)) ? Number(t) : t;
}

const OPS = /^(@[^\s=!<>~]*)\s*(==|=|!=|>=|<=|>|<|~)?\s*(.*)$/su;

/** `@.price > 10`, `@.name ~ ann` or `@.flag` (present and not false/null/empty). */
function predicate(source: string): Test {
  const m = OPS.exec(source.trim());
  if (!m) throw new Refusal(`Cannot read the filter "${source}".`);
  const [, target = "@", op, rest = ""] = m;
  const inner = parseSteps(target.replace(/^@/u, "$"));
  const want = literal(rest);
  const pick = (value: unknown) => evaluate(value, inner, 20).map((hit) => hit.value);
  return (value) =>
    pick(value).some((got) => {
      if (!op) return got !== undefined && got !== null && got !== false && got !== "";
      if (op === "~") return String(got).toLowerCase().includes(String(want).toLowerCase());
      const numeric = typeof got === "number" && typeof want === "number";
      const x = numeric ? got : String(got);
      const y = numeric ? want : String(want);
      if (op === "=" || op === "==") return x === y;
      if (op === "!=") return x !== y;
      if (op === ">") return x > y;
      if (op === ">=") return x >= y;
      return op === "<" ? x < y : x <= y;
    });
}

function parseSteps(source: string): Step[] {
  const steps: Step[] = [];
  let i = 0;
  const text = source.trim();
  if (text.startsWith("$")) i = 1;
  const bad = (why: string) => new Refusal(`Path error at ${i + 1}: ${why}.`);
  const ident = () => {
    const from = i;
    while (i < text.length && IDENT.test(text.charAt(i))) i++;
    return text.slice(from, i);
  };
  if (i === 0 && text !== "" && !/^[.[]/u.test(text)) {
    const first = ident();
    if (first === "") throw bad("expected a key, $ or [");
    steps.push({ kind: "key", key: first, deep: false });
  }
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === ".") {
      const deep = text.charAt(i + 1) === ".";
      i += deep ? 2 : 1;
      if (text.charAt(i) === "*") {
        i++;
        steps.push({ kind: "all", deep });
      } else if (text.charAt(i) === "[" && deep) steps.push({ kind: "all", deep });
      else {
        const key = ident();
        if (key === "") throw bad("expected a key after the dot");
        steps.push({ kind: "key", key, deep });
      }
    } else if (ch === "[") {
      let depth = 0;
      let j = i;
      let quote = "";
      for (; j < text.length; j++) {
        const c = text.charAt(j);
        if (quote) {
          if (c === quote) quote = "";
        } else if (c === '"' || c === "'") quote = c;
        else if (c === "[") depth++;
        else if (c === "]" && --depth === 0) break;
      }
      if (j >= text.length) throw bad("missing ]");
      const body = text.slice(i + 1, j).trim();
      i = j + 1;
      if (body === "*") steps.push({ kind: "all", deep: false });
      else if (/^-?\d+$/u.test(body)) steps.push({ kind: "index", at: Number(body) });
      else if (/^(-?\d*)\s*:\s*(-?\d*)$/u.test(body)) {
        const [a = "", b = ""] = body.split(":").map((part) => part.trim());
        steps.push({
          kind: "slice",
          from: a === "" ? undefined : Number(a),
          to: b === "" ? undefined : Number(b),
        });
      } else if (body.startsWith("?"))
        steps.push({
          kind: "filter",
          test: predicate(body.slice(1).replace(/^\((.*)\)$/su, "$1")),
        });
      else if (/^(["']).*\1$/su.test(body))
        steps.push({ kind: "key", key: body.slice(1, -1), deep: false });
      else throw bad(`cannot read [${body}]`);
    } else throw bad(`unexpected "${ch}"`);
  }
  return steps;
}

const children = (value: unknown): [string | number, unknown][] =>
  Array.isArray(value)
    ? value.map((item, i) => [i, item])
    : isContainer(value)
      ? Object.entries(value)
      : [];

const own = (value: unknown, key: string) =>
  isContainer(value) && !Array.isArray(value) && Object.hasOwn(value, key);

function evaluate(root: unknown, steps: readonly Step[], limit: number, base = "$"): Hit[] {
  let level: Hit[] = [{ path: base, value: root }];
  for (const step of steps) {
    const next: Hit[] = [];
    const push = (path: string, value: unknown) => {
      if (next.length < limit) next.push({ path, value });
    };
    const walk = (hit: Hit, depth: number, onEach: (found: Hit) => void) => {
      onEach(hit);
      if (depth >= MAX_DEPTH) return;
      for (const [key, value] of children(hit.value))
        walk({ path: keyPath(hit.path, key), value }, depth + 1, onEach);
    };
    for (const hit of level) {
      const { value } = hit;
      if (step.kind === "key") {
        const sources: Hit[] = [];
        if (step.deep) walk(hit, 0, (found) => sources.push(found));
        else sources.push(hit);
        for (const found of sources)
          if (own(found.value, step.key))
            push(keyPath(found.path, step.key), (found.value as Record<string, unknown>)[step.key]);
      } else if (step.kind === "all") {
        const sources: Hit[] = [];
        if (step.deep) walk(hit, 0, (found) => sources.push(found));
        else sources.push(hit);
        for (const found of sources)
          for (const [key, item] of children(found.value)) push(keyPath(found.path, key), item);
      } else if (step.kind === "index" && Array.isArray(value)) {
        const at = step.at < 0 ? value.length + step.at : step.at;
        if (at >= 0 && at < value.length) push(keyPath(hit.path, at), value[at]);
      } else if (step.kind === "slice" && Array.isArray(value)) {
        const norm = (n: number | undefined, d: number) =>
          n === undefined ? d : Math.min(value.length, Math.max(0, n < 0 ? value.length + n : n));
        for (let at = norm(step.from, 0); at < norm(step.to, value.length); at++)
          push(keyPath(hit.path, at), value[at]);
      } else if (step.kind === "filter")
        for (const [key, item] of children(value))
          if (step.test(item)) push(keyPath(hit.path, key), item);
    }
    level = next;
  }
  return level;
}

/** The values a path selects (`$.items[*].name`, `..id`, `[0:3]`, `[?(@.price > 10)]`), at most `limit`. */
export function query(root: unknown, source: string, limit = MAX_RESULTS): Hit[] {
  return evaluate(root, parseSteps(source), Math.min(limit, MAX_RESULTS));
}

/** One value for a node's table row: scalars as text, containers as their size. */
export function preview(value: unknown, chars: number): string {
  if (Array.isArray(value)) return `[${value.length}]`;
  if (isContainer(value)) return `{${Object.keys(value).length}}`;
  const text = typeof value === "string" ? JSON.stringify(value) : String(value);
  return text.length > chars ? `${text.slice(0, chars - 1)}…` : text;
}

export const typeName = (value: unknown) =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

import { table, typeError } from "./lib-array.ts";
import { checkItems, checkString, toNum, toStr, type Ctx, type Value } from "./values.ts";

const str = (value: Value): string => toStr(value);
const pos = (value: Value, fallback: number): number =>
  value === undefined ? fallback : Math.trunc(toNum(value)) || 0;
const regex = (value: Value, flags = ""): RegExp | undefined =>
  value instanceof RegExp
    ? flags && !value.flags.includes(flags)
      ? new RegExp(value.source, value.flags + flags)
      : value
    : undefined;

/** `$1`, `$&` and `$<name>` in a replacement text, as String.prototype.replace reads them. */
const expand = (
  template: string,
  match: RegExpMatchArray | string[],
  index: number,
  input: string,
): string =>
  template.replace(/\$(\$|&|`|'|\d{1,2}|<[^>]*>)/gu, (whole, code: string) => {
    if (code === "$") return "$";
    if (code === "&") return match[0] ?? "";
    if (code === "`") return input.slice(0, index);
    if (code === "'") return input.slice(index + (match[0] ?? "").length);
    if (code.startsWith("<")) return (match as RegExpMatchArray).groups?.[code.slice(1, -1)] ?? "";
    const n = Number(code);
    return n >= 1 && n < match.length ? (match[n] ?? "") : whole;
  });

async function replace(
  ctx: Ctx,
  text: string,
  pattern: Value,
  replacement: Value,
  all: boolean,
): Promise<string> {
  const re = regex(pattern);
  if (re && all && !re.global) throw typeError("replaceAll must be called with a global RegExp");
  const matches: { match: string[]; index: number }[] = [];
  if (re) {
    if (re.global)
      for (const m of text.matchAll(re)) matches.push({ match: [...m], index: m.index });
    else {
      const m = re.exec(text);
      if (m) matches.push({ match: [...m], index: m.index });
    }
  } else {
    const needle = str(pattern);
    for (
      let at = text.indexOf(needle);
      at >= 0;
      at = all ? text.indexOf(needle, at + Math.max(1, needle.length)) : -1
    ) {
      matches.push({ match: [needle], index: at });
      if (!all) break;
    }
  }
  let out = "",
    last = 0;
  for (const { match, index } of matches) {
    const withGroups = match as RegExpMatchArray;
    const piece =
      typeof replacement === "string"
        ? expand(replacement, withGroups, index, text)
        : str(await ctx.call(replacement, undefined, [...match, index, text]));
    out = checkString(out + text.slice(last, index) + piece);
    last = index + (match[0] ?? "").length;
  }
  return checkString(out + text.slice(last));
}

const matched = (m: RegExpMatchArray | null): Value => {
  if (!m) return null;
  const out: Value[] = [...m];
  return out;
};

export const STRING = table({
  at: (_c, s, [i]) => {
    const text = str(s),
      n = pos(i, 0);
    return text[n < 0 ? text.length + n : n];
  },
  charAt: (_c, s, [i]) => str(s).charAt(pos(i, 0)),
  charCodeAt: (_c, s, [i]) => str(s).charCodeAt(pos(i, 0)),
  codePointAt: (_c, s, [i]) => str(s).codePointAt(pos(i, 0)),
  concat: (_c, s, args) => checkString(str(s) + args.map(str).join("")),
  endsWith: (_c, s, [x, end]) =>
    str(s).endsWith(str(x), end === undefined ? undefined : pos(end, 0)),
  startsWith: (_c, s, [x, from]) => str(s).startsWith(str(x), pos(from, 0)),
  includes: (_c, s, [x, from]) => str(s).includes(str(x), pos(from, 0)),
  indexOf: (_c, s, [x, from]) => str(s).indexOf(str(x), pos(from, 0)),
  lastIndexOf: (_c, s, [x]) => str(s).lastIndexOf(str(x)),
  localeCompare: (_c, s, [x]) => str(s).localeCompare(str(x)),
  normalize: (_c, s, [form]) =>
    str(s).normalize(form === undefined ? undefined : (str(form) as "NFC")),
  padEnd: (_c, s, [n, fill]) =>
    str(s).padEnd(checkItems(pos(n, 0)), fill === undefined ? " " : str(fill)),
  padStart: (_c, s, [n, fill]) =>
    str(s).padStart(checkItems(pos(n, 0)), fill === undefined ? " " : str(fill)),
  repeat: (_c, s, [n]) => {
    const count = pos(n, 0);
    if (count < 0 || str(s).length * count > 4_000_000) throw typeError("Invalid repeat count");
    return str(s).repeat(count);
  },
  slice: (_c, s, [a, b]) => str(s).slice(pos(a, 0), b === undefined ? undefined : pos(b, 0)),
  substring: (_c, s, [a, b]) =>
    str(s).substring(pos(a, 0), b === undefined ? undefined : pos(b, 0)),
  split: (_c, s, [sep, limit]) => {
    const text = str(s);
    const parts =
      sep === undefined ? [text] : sep instanceof RegExp ? text.split(sep) : text.split(str(sep));
    return limit === undefined ? parts : parts.slice(0, pos(limit, 0));
  },
  toLowerCase: (_c, s) => str(s).toLowerCase(),
  toUpperCase: (_c, s) => str(s).toUpperCase(),
  trim: (_c, s) => str(s).trim(),
  trimStart: (_c, s) => str(s).trimStart(),
  trimEnd: (_c, s) => str(s).trimEnd(),
  toString: (_c: Ctx, s: Value) => str(s),
  valueOf: (_c: Ctx, s: Value) => str(s),
  search: (_c, s, [re]) => str(s).search(regex(re) ?? new RegExp(str(re))),
  match: (_c, s, [re]) => matched(str(s).match(regex(re) ?? new RegExp(str(re)))),
  matchAll: (_c, s, [re]) =>
    [...str(s).matchAll(regex(re, "g") ?? new RegExp(str(re), "g"))].map((m) => [...m]),
  replace: (ctx, s, [p, r]) => replace(ctx, str(s), p, r, false),
  replaceAll: (ctx, s, [p, r]) => replace(ctx, str(s), p, r, true),
});

export const NUMBER = table({
  toFixed: (_c, n, [d]) => (n as number).toFixed(Math.min(100, Math.max(0, pos(d, 0)))),
  toPrecision: (_c, n, [d]) =>
    (n as number).toPrecision(d === undefined ? undefined : Math.min(100, Math.max(1, pos(d, 1)))),
  toString: (_c: Ctx, n: Value, [radix]: Value[]) =>
    (n as number).toString(radix === undefined ? 10 : Math.min(36, Math.max(2, pos(radix, 10)))),
  valueOf: (_c: Ctx, n: Value) => n,
});
export const BOOLEAN = table({
  toString: (_c: Ctx, b: Value) => String(b),
  valueOf: (_c: Ctx, b: Value) => b,
});

export const REGEXP = table({
  test: (_c, r, [x]) => (r as RegExp).test(str(x)),
  exec: (_c, r, [x]) => matched((r as RegExp).exec(str(x))),
  toString: (_c: Ctx, r: Value) => String(r),
});

const dateGetters = [
  "getTime",
  "getFullYear",
  "getMonth",
  "getDate",
  "getDay",
  "getHours",
  "getMinutes",
  "getSeconds",
  "getMilliseconds",
  "getUTCFullYear",
  "getUTCMonth",
  "getUTCDate",
  "getUTCDay",
  "getUTCHours",
  "getUTCMinutes",
  "getUTCSeconds",
  "getUTCMilliseconds",
  "getTimezoneOffset",
  "toISOString",
  "toJSON",
  "valueOf",
  "toString",
  "toDateString",
  "toTimeString",
  "toUTCString",
] as const;
export const DATE = table({
  ...Object.fromEntries(
    dateGetters.map((name) => [
      name,
      (_c: Ctx, d: Value) => {
        const date = d as Date;
        if (Number.isNaN(date.getTime()) && name === "toISOString")
          throw typeError("Invalid time value");
        return date[name]();
      },
    ]),
  ),
  setTime: (_c, d, [t]) => (d as Date).setTime(toNum(t)),
});

export const MAP = table({
  get: (_c, m, [k]) => (m as Map<Value, Value>).get(k),
  has: (_c, m, [k]) => (m as Map<Value, Value>).has(k),
  set: (_c, m, [k, v]) => {
    checkItems((m as Map<Value, Value>).size + 1);
    return (m as Map<Value, Value>).set(k, v);
  },
  delete: (_c, m, [k]) => (m as Map<Value, Value>).delete(k),
  clear: (_c, m) => {
    (m as Map<Value, Value>).clear();
  },
  keys: (_c, m) => [...(m as Map<Value, Value>).keys()],
  values: (_c, m) => [...(m as Map<Value, Value>).values()],
  entries: (_c, m) => [...(m as Map<Value, Value>)].map(([k, v]) => [k, v]),
  forEach: async (ctx, m, [fn]) => {
    for (const [k, v] of Array.from(m as Map<Value, Value>))
      await ctx.call(fn, undefined, [v, k, m]);
  },
});
export const SET = table({
  has: (_c, m, [k]) => (m as Set<Value>).has(k),
  add: (_c, m, [k]) => {
    checkItems((m as Set<Value>).size + 1);
    return (m as Set<Value>).add(k);
  },
  delete: (_c, m, [k]) => (m as Set<Value>).delete(k),
  clear: (_c, m) => {
    (m as Set<Value>).clear();
  },
  keys: (_c, m) => [...(m as Set<Value>)],
  values: (_c, m) => [...(m as Set<Value>)],
  entries: (_c, m) => [...(m as Set<Value>)].map((v) => [v, v]),
  forEach: async (ctx, m, [fn]) => {
    for (const v of Array.from(m as Set<Value>)) await ctx.call(fn, undefined, [v, v, m]);
  },
});

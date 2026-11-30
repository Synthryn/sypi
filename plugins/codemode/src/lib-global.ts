import { ARRAY_STATICS, table, typeError, type Methods } from "./lib-array.ts";
import {
  checkString,
  Closure,
  fromPlain,
  isPlainObject,
  makeError,
  NativeFn,
  newObject,
  PromiseValue,
  Thrown,
  toNum,
  toPlain,
  toStr,
  truthy,
  type Ctx,
  type Value,
} from "./values.ts";

const fn = (
  name: string,
  impl: NativeFn["impl"],
  statics?: Record<string, Value>,
  construct?: NativeFn["impl"],
) => new NativeFn(name, impl, statics, construct);
const obj = (entries: Record<string, Value>): Record<string, Value> =>
  Object.assign(newObject(), entries);
const num = (name: keyof Math) => (_c: Ctx, _s: Value, args: Value[]) =>
  (Math[name] as (...numbers: number[]) => number)(...args.map(toNum));

const keysOf = (value: Value): string[] =>
  typeof value === "string"
    ? Array.from(value, (_c, i) => String(i))
    : Array.isArray(value)
      ? value.map((_x, i) => String(i))
      : isPlainObject(value)
        ? Object.keys(value)
        : [];
const valueAt = (holder: Value, key: string): Value =>
  typeof holder === "string" ? holder[Number(key)] : (holder as Record<string, Value>)[key];

const display = (value: Value): string => {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(toPlain(value, "invalid-output")) ?? "undefined";
  } catch {
    return toStr(value);
  }
};

const errorType = (name: string) =>
  fn(
    name,
    (_c, _s, [message]) => makeError(name, message === undefined ? "" : toStr(message)),
    undefined,
    (_c, _s, [message]) => makeError(name, message === undefined ? "" : toStr(message)),
  );

const settle = (ctx: Ctx, items: Value): Promise<Value>[] => {
  if (!Array.isArray(items)) throw typeError("Promise combinator needs an array");
  return items.map((item) => {
    ctx.consumed(item);
    return item instanceof PromiseValue ? item.promise : Promise.resolve(item);
  });
};
const reason = (error: unknown): Value => {
  if (error instanceof Thrown) return error.value;
  throw error;
};

const makeDate = (args: Value[]) =>
  new Date(
    ...(args.map((a) =>
      typeof a === "string" || typeof a === "number" || a instanceof Date ? a : toNum(a),
    ) as [number]),
  );
const iterable = (v: Value): Value[] =>
  v === undefined
    ? []
    : typeof v === "string" || Array.isArray(v) || v instanceof Set
      ? Array.from(v as Iterable<Value>)
      : v instanceof Map
        ? Array.from(v, ([k, x]) => [k, x])
        : [];
const arrayOf = (args: Value[]): Value[] =>
  args.length === 1 && typeof args[0] === "number"
    ? Array.from({ length: args[0] }, () => undefined)
    : args;

export function buildGlobals(tools: Record<string, Value>): Map<string, Value> {
  const globals = new Map<string, Value>();
  const set = (name: string, value: Value) => globals.set(name, value);
  set("undefined", undefined);
  set("NaN", NaN);
  set("Infinity", Infinity);
  set("tools", tools);
  set(
    "$codemode",
    obj({
      search: fn("search", (c, _s, [query, options]) => {
        const o = isPlainObject(options) ? options : {};
        return c.search(
          toStr(query),
          Math.min(50, toNum(o["limit"] ?? 10) || 10),
          Math.max(0, toNum(o["offset"] ?? 0) || 0),
        );
      }),
    }),
  );
  set(
    "console",
    obj(
      Object.fromEntries(
        ["log", "info", "warn", "error", "debug"].map((level) => [
          level,
          fn(level, (c, _s, args) => {
            c.log(args.map(display).join(" "));
          }),
        ]),
      ),
    ),
  );
  set(
    "Math",
    obj({
      PI: Math.PI,
      E: Math.E,
      LN2: Math.LN2,
      LN10: Math.LN10,
      SQRT2: Math.SQRT2,
      ...Object.fromEntries(
        [
          "abs",
          "ceil",
          "floor",
          "round",
          "trunc",
          "sign",
          "sqrt",
          "cbrt",
          "pow",
          "min",
          "max",
          "random",
          "log",
          "log2",
          "log10",
          "exp",
          "sin",
          "cos",
          "tan",
          "atan",
          "atan2",
          "hypot",
        ].map((n) => [n, fn(n, num(n as keyof Math))]),
      ),
    }),
  );
  set(
    "JSON",
    obj({
      parse: fn("parse", (_c, _s, [text]) => {
        try {
          return fromPlain(JSON.parse(toStr(text)));
        } catch (error) {
          if (error instanceof SyntaxError)
            throw new Thrown(makeError("SyntaxError", error.message));
          throw error;
        }
      }),
      stringify: fn("stringify", (_c, _s, [value, _replacer, space]) => {
        const plain = toPlain(value, "invalid-output");
        return plain === undefined
          ? undefined
          : checkString(
              JSON.stringify(
                plain,
                null,
                typeof space === "number" ? Math.min(10, space) : undefined,
              ),
            );
      }),
    }),
  );
  set(
    "Object",
    fn(
      "Object",
      (_c, _s, [v]) => v ?? newObject(),
      obj({
        keys: fn("keys", (_c, _s, [v]) => keysOf(v)),
        values: fn("values", (_c, _s, [v]) => keysOf(v).map((k) => valueAt(v, k))),
        entries: fn("entries", (_c, _s, [v]) => keysOf(v).map((k) => [k, valueAt(v, k)])),
        assign: fn("assign", (_c, _s, [target, ...sources]) => {
          for (const source of sources)
            for (const k of keysOf(source))
              (target as Record<string, Value>)[k] = valueAt(source, k);
          return target;
        }),
        fromEntries: fn("fromEntries", (_c, _s, [entries]) => {
          const out = newObject();
          for (const entry of entries as Value[][]) out[toStr(entry[0])] = entry[1];
          return out;
        }),
        hasOwn: fn("hasOwn", (_c, _s, [v, key]) => keysOf(v).includes(toStr(key))),
        freeze: fn("freeze", (_c, _s, [v]) => v),
      }),
    ),
  );
  set(
    "Array",
    fn(
      "Array",
      (_c, _s, args) => arrayOf(args),
      ARRAY_STATICS(),
      (_c, _s, args) => arrayOf(args),
    ),
  );
  set(
    "String",
    fn(
      "String",
      (_c, _s, [v]) => (v === undefined ? "" : toStr(v)),
      obj({
        fromCharCode: fn("fromCharCode", (_c, _s, codes) =>
          String.fromCharCode(...codes.map(toNum)),
        ),
      }),
    ),
  );
  set(
    "Number",
    fn(
      "Number",
      (_c, _s, [v]) => (v === undefined ? 0 : toNum(v)),
      obj({
        isInteger: fn("isInteger", (_c, _s, [v]) => Number.isInteger(v)),
        isFinite: fn("isFinite", (_c, _s, [v]) => Number.isFinite(v)),
        isNaN: fn("isNaN", (_c, _s, [v]) => Number.isNaN(v)),
        isSafeInteger: fn("isSafeInteger", (_c, _s, [v]) => Number.isSafeInteger(v)),
        parseFloat: fn("parseFloat", (_c, _s, [v]) => Number.parseFloat(toStr(v))),
        parseInt: fn("parseInt", (_c, _s, [v, r]) =>
          Number.parseInt(toStr(v), r === undefined ? 10 : toNum(r)),
        ),
        MAX_SAFE_INTEGER: Number.MAX_SAFE_INTEGER,
        MIN_SAFE_INTEGER: Number.MIN_SAFE_INTEGER,
        EPSILON: Number.EPSILON,
        MAX_VALUE: Number.MAX_VALUE,
        MIN_VALUE: Number.MIN_VALUE,
        POSITIVE_INFINITY: Infinity,
        NEGATIVE_INFINITY: -Infinity,
        NaN,
      }),
    ),
  );
  set(
    "Boolean",
    fn("Boolean", (_c, _s, [v]) => truthy(v)),
  );
  set(
    "parseInt",
    fn("parseInt", (_c, _s, [v, r]) => Number.parseInt(toStr(v), r === undefined ? 10 : toNum(r))),
  );
  set(
    "parseFloat",
    fn("parseFloat", (_c, _s, [v]) => Number.parseFloat(toStr(v))),
  );
  set(
    "isNaN",
    fn("isNaN", (_c, _s, [v]) => Number.isNaN(toNum(v))),
  );
  set(
    "isFinite",
    fn("isFinite", (_c, _s, [v]) => Number.isFinite(toNum(v))),
  );
  for (const name of ["Error", "TypeError", "RangeError", "SyntaxError"])
    set(name, errorType(name));
  set(
    "Date",
    fn(
      "Date",
      () => new Date().toString(),
      obj({
        now: fn("now", () => Date.now()),
        parse: fn("parse", (_c, _s, [v]) => Date.parse(toStr(v))),
        UTC: fn("UTC", (_c, _s, args) => Date.UTC(...(args.map(toNum) as [number]))),
      }),
      (_c, _s, args) => makeDate(args),
    ),
  );
  set(
    "RegExp",
    fn(
      "RegExp",
      (_c, _s, [p, f]) =>
        new RegExp(
          p instanceof RegExp ? p.source : toStr(p),
          f === undefined ? undefined : toStr(f),
        ),
      undefined,
      (_c, _s, [p, f]) =>
        new RegExp(
          p instanceof RegExp ? p.source : toStr(p),
          f === undefined ? undefined : toStr(f),
        ),
    ),
  );
  set(
    "Map",
    fn(
      "Map",
      () => {
        throw typeError("Constructor Map requires 'new'");
      },
      undefined,
      (_c, _s, [v]) => new Map(iterable(v).map((e) => [(e as Value[])[0], (e as Value[])[1]])),
    ),
  );
  set(
    "Set",
    fn(
      "Set",
      () => {
        throw typeError("Constructor Set requires 'new'");
      },
      undefined,
      (_c, _s, [v]) => new Set(iterable(v)),
    ),
  );
  set(
    "Promise",
    fn(
      "Promise",
      () => {
        throw typeError("Constructor Promise requires 'new'");
      },
      obj({
        resolve: fn("resolve", (c, _s, [v]) =>
          v instanceof PromiseValue ? v : c.track(Promise.resolve(v)),
        ),
        reject: fn("reject", (c, _s, [v]) => c.track(Promise.reject(new Thrown(v)))),
        all: fn("all", (c, _s, [items]) => c.track(Promise.all(settle(c, items)))),
        race: fn("race", (c, _s, [items]) => c.track(Promise.race(settle(c, items)))),
        any: fn("any", (c, _s, [items]) =>
          c.track(
            Promise.any(settle(c, items)).catch((e: AggregateError) => {
              throw new Thrown(
                makeError("AggregateError", "All promises were rejected", {
                  errors: e.errors.map(reason),
                }),
              );
            }),
          ),
        ),
        allSettled: fn("allSettled", (c, _s, [items]) =>
          c.track(
            Promise.all(
              settle(c, items).map((p) =>
                p.then(
                  (value) => obj({ status: "fulfilled", value }),
                  (error: unknown) => obj({ status: "rejected", reason: reason(error) }),
                ),
              ),
            ),
          ),
        ),
      }),
      (c, _s, [executor]) => {
        let resolve!: (v: Value) => void, reject!: (e: unknown) => void;
        const promise = c.track(
          new Promise<Value>((a, b) => {
            resolve = a;
            reject = b;
          }),
        );
        void Promise.resolve(
          c.call(executor, undefined, [
            fn("resolve", (_r, _t, [v]) => {
              resolve(v);
            }),
            fn("reject", (_r, _t, [v]) => {
              reject(new Thrown(v));
            }),
          ]),
        ).catch(reject);
        return promise;
      },
    ),
  );
  return globals;
}
/** The method behind a program's `.then`, kept under another name so no host object here is a thenable. */
export const CHAIN = "then chain";
const PROMISE_METHODS = {
  [CHAIN]: (ctx, p, [ok, bad]) => {
    ctx.consumed(p);
    return ctx.track(
      p.promise.then(
        (v) => (ok instanceof Closure || ok instanceof NativeFn ? ctx.call(ok, undefined, [v]) : v),
        (e: unknown) => {
          if (bad instanceof Closure || bad instanceof NativeFn)
            return ctx.call(bad, undefined, [reason(e)]);
          throw e;
        },
      ),
    );
  },
  catch: (ctx, p, [bad]) => {
    ctx.consumed(p);
    return ctx.track(p.promise.catch((e: unknown) => ctx.call(bad, undefined, [reason(e)])));
  },
  finally: (ctx, p, [after]) => {
    ctx.consumed(p);
    return ctx.track(
      p.promise.then(
        async (v) => {
          await ctx.call(after, undefined, []);
          return v;
        },
        async (e: unknown) => {
          await ctx.call(after, undefined, []);
          throw e;
        },
      ),
    );
  },
} satisfies Methods<PromiseValue>;
export const PROMISE = table(PROMISE_METHODS);

import {
  Closure,
  checkItems,
  checkString,
  Fatal,
  Thrown,
  makeError,
  newObject,
  toNum,
  toStr,
  type Ctx,
  type Value,
  NativeFn,
} from "./values.ts";

type Impl = (ctx: Ctx, self: Value, args: Value[]) => Value;
type ArrImpl = (ctx: Ctx, self: Value[], args: Value[]) => Value;
export type Methods<S> = Record<string, (ctx: Ctx, self: S, args: Value[]) => Value>;
const nil = (value: Value): boolean => value === null || value === undefined;
/** Methods are written against their own receiver type (`satisfies Methods<T>`); the interpreter checks the receiver before calling. */
export const table = (methods: Methods<never>): Record<string, NativeFn> => {
  const out = Object.create(null) as Record<string, NativeFn>;
  for (const [name, impl] of Object.entries(methods)) out[name] = new NativeFn(name, impl as Impl);
  return out;
};
const typeError = (message: string) => new Thrown(makeError("TypeError", message));
const needFn = (fn: Value, what: string): Value => {
  if (!(fn instanceof NativeFn) && !(fn instanceof Closure))
    throw typeError(`${what} is not a function`);
  return fn;
};
const tick = async (ctx: Ctx) => {
  const wait = ctx.tick();
  if (wait) await wait;
};
const index = (value: Value, length: number, fallback: number): number => {
  if (value === undefined) return fallback;
  const n = Math.trunc(toNum(value)) || 0;
  return n < 0 ? Math.max(0, length + n) : Math.min(n, length);
};

/** Stable merge sort whose comparator may be a program function (and so may wait). */
export async function sortValues(ctx: Ctx, items: Value[], compare: Value): Promise<Value[]> {
  const cmp = async (a: Value, b: Value): Promise<number> => {
    if (a === undefined) return b === undefined ? 0 : 1;
    if (b === undefined) return -1;
    if (compare === undefined) {
      const x = toStr(a),
        y = toStr(b);
      return x < y ? -1 : x > y ? 1 : 0;
    }
    return toNum(await ctx.call(compare, undefined, [a, b])) || 0;
  };
  const sort = async (list: Value[]): Promise<Value[]> => {
    if (list.length < 2) return list;
    const mid = list.length >> 1;
    const left = await sort(list.slice(0, mid)),
      right = await sort(list.slice(mid));
    const out: Value[] = [];
    let i = 0,
      j = 0;
    while (i < left.length && j < right.length) {
      await tick(ctx);
      out.push((await cmp(left[i], right[j])) <= 0 ? left[i++] : right[j++]);
    }
    return out.concat(left.slice(i), right.slice(j));
  };
  return sort(items);
}
const flat = (items: Value[], depth: number, out: Value[] = []): Value[] => {
  for (const item of items) {
    if (Array.isArray(item) && depth > 0) flat(item, depth - 1, out);
    else out.push(item);
  }
  checkItems(out.length);
  return out;
};
const each =
  (step: (ctx: Ctx, list: Value[], fn: Value, args: Value[]) => Promise<Value>): ArrImpl =>
  (ctx, list, args) =>
    step(ctx, list, needFn(args[0], "callback"), args);
const walk = async (
  ctx: Ctx,
  list: Value[],
  fn: Value,
  visit: (value: Value, i: number, result: Value) => boolean | void,
  from = 0,
  to = list.length,
  back = false,
) => {
  for (let n = from; n < to; n++) {
    const i = back ? list.length - 1 - n : n;
    await tick(ctx);
    if (visit(list[i], i, await ctx.call(fn, undefined, [list[i], i, list])) === false) return;
  }
};

const ARRAY_METHODS = {
  at: (_c, a, [i]) =>
    a[
      (Math.trunc(toNum(i)) || 0) < 0
        ? a.length + (Math.trunc(toNum(i)) || 0)
        : Math.trunc(toNum(i)) || 0
    ],
  concat: (_c, a, args) => {
    const out = [...a];
    for (const x of args) {
      if (Array.isArray(x)) out.push(...x);
      else out.push(x);
    }
    checkItems(out.length);
    return out;
  },
  includes: (_c, a, [x]) => a.includes(x),
  indexOf: (_c, a, [x, from]) => a.indexOf(x, from === undefined ? 0 : toNum(from)),
  lastIndexOf: (_c, a, [x]) => a.lastIndexOf(x),
  join: (_c, a, [sep]) =>
    checkString(a.map((x) => (nil(x) ? "" : toStr(x))).join(sep === undefined ? "," : toStr(sep))),
  slice: (_c, a, [s, e]) => a.slice(index(s, a.length, 0), index(e, a.length, a.length)),
  reverse: (_c, a) => a.reverse(),
  toReversed: (_c, a) => a.toReversed(),
  push: (_c, a, args) => {
    checkItems(a.length + args.length);
    return a.push(...args);
  },
  pop: (_c, a) => a.pop(),
  shift: (_c, a) => a.shift(),
  unshift: (_c, a, args) => {
    checkItems(a.length + args.length);
    return a.unshift(...args);
  },
  splice: (_c, a, [s, n, ...add]) =>
    a.splice(
      index(s, a.length, 0),
      n === undefined ? a.length : Math.max(0, toNum(n) || 0),
      ...add,
    ),
  fill: (_c, a, [v, s, e]) => a.fill(v, index(s, a.length, 0), index(e, a.length, a.length)),
  flat: (_c, a, [d]) => flat(a, d === undefined ? 1 : toNum(d)),
  keys: (_c, a) => a.map((_x, i) => i),
  values: (_c, a) => [...a],
  entries: (_c, a) => a.map((x, i) => [i, x]),
  forEach: each(async (ctx, a, fn) => {
    await walk(ctx, a, fn, () => {});
    return undefined;
  }),
  map: each(async (ctx, a, fn) => {
    const out: Value[] = [];
    await walk(ctx, a, fn, (_v, _i, r) => void out.push(r));
    return out;
  }),
  filter: each(async (ctx, a, fn) => {
    const out: Value[] = [];
    await walk(ctx, a, fn, (v, _i, r) => void (r && out.push(v)));
    return out;
  }),
  flatMap: each(async (ctx, a, fn) => {
    const out: Value[] = [];
    await walk(ctx, a, fn, (_v, _i, r) => void (Array.isArray(r) ? out.push(...r) : out.push(r)));
    checkItems(out.length);
    return out;
  }),
  find: each(async (ctx, a, fn) => {
    let found: Value;
    await walk(ctx, a, fn, (v, _i, r) => (r ? ((found = v), false) : true));
    return found;
  }),
  findIndex: each(async (ctx, a, fn) => {
    let found = -1;
    await walk(ctx, a, fn, (_v, i, r) => (r ? ((found = i), false) : true));
    return found;
  }),
  findLast: each(async (ctx, a, fn) => {
    let found: Value;
    await walk(ctx, a, fn, (v, _i, r) => (r ? ((found = v), false) : true), 0, a.length, true);
    return found;
  }),
  findLastIndex: each(async (ctx, a, fn) => {
    let found = -1;
    await walk(ctx, a, fn, (_v, i, r) => (r ? ((found = i), false) : true), 0, a.length, true);
    return found;
  }),
  some: each(async (ctx, a, fn) => {
    let hit = false;
    await walk(ctx, a, fn, (_v, _i, r) => (r ? ((hit = true), false) : true));
    return hit;
  }),
  every: each(async (ctx, a, fn) => {
    let all = true;
    await walk(ctx, a, fn, (_v, _i, r) => (r ? true : ((all = false), false)));
    return all;
  }),
  reduce: each(async (ctx, a, fn, args) => {
    let i = 0,
      acc: Value;
    if (args.length > 1) acc = args[1];
    else if (a.length) acc = a[i++];
    else throw typeError("Reduce of empty array with no initial value");
    for (; i < a.length; i++) {
      await tick(ctx);
      acc = await ctx.call(fn, undefined, [acc, a[i], i, a]);
    }
    return acc;
  }),
  reduceRight: each(async (ctx, a, fn, args) => {
    let i = a.length - 1,
      acc: Value;
    if (args.length > 1) acc = args[1];
    else if (a.length) acc = a[i--];
    else throw typeError("Reduce of empty array with no initial value");
    for (; i >= 0; i--) {
      await tick(ctx);
      acc = await ctx.call(fn, undefined, [acc, a[i], i, a]);
    }
    return acc;
  }),
  sort: async (ctx, a, [cmp]) => {
    const sorted = await sortValues(ctx, a, cmp);
    sorted.forEach((x, i) => (a[i] = x));
    return a;
  },
  toSorted: (ctx, a, [cmp]) => sortValues(ctx, [...a], cmp),
} satisfies Methods<Value[]>;
export const ARRAY = table(ARRAY_METHODS);

export const ARRAY_STATICS = (): Record<string, Value> => {
  const out = newObject();
  out["isArray"] = new NativeFn("isArray", (_c, _s, [x]) => Array.isArray(x));
  out["of"] = new NativeFn("of", (_c, _s, args) => args);
  out["from"] = new NativeFn("from", async (ctx, _s, [source, mapFn]) => {
    let items: Value[];
    if (typeof source === "string" || Array.isArray(source) || source instanceof Set)
      items = Array.from(source as Iterable<Value>);
    else if (source instanceof Map) items = Array.from(source, ([k, v]) => [k, v]);
    else if (typeof source === "object" && source !== null && "length" in source)
      items = Array.from(
        { length: checkItems(Math.max(0, toNum((source as { length: unknown }).length) || 0)) },
        (_x, i) => (source as Record<number, Value>)[i],
      );
    else if (nil(source)) throw typeError("undefined is not iterable");
    else items = [];
    if (mapFn === undefined) return items;
    const mapped: Value[] = [];
    for (const [i, x] of items.entries()) {
      await tick(ctx);
      mapped.push(await ctx.call(mapFn, undefined, [x, i]));
    }
    return mapped;
  });
  return out;
};
export { typeError, Fatal };

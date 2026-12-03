import { AddressError } from "./types.ts";

/**
 * A jq subset for `?q=` on JSON files: paths (`.a`, `."a b"`, `.[0]`, `.[-1]`, `.[2:5]`, `.[]`, `?`),
 * pipes and commas, `//`, `and`/`or`/`not`, comparisons, `+ - * / %`, array and object
 * construction, and the functions listed in `FUNCTIONS`. No variables, assignment or user functions.
 */
type Filter = (input: unknown) => Generator;
type Token = { readonly t: "num" | "str" | "id" | "field" | "op" | "end"; readonly v: string };

const MAX_STEPS = 2_000_000;
const MAX_OUTPUTS = 100_000;
const FUNCTIONS =
  "length, keys, type, first, last, not, add, reverse, sort, unique, tostring, empty, has(k), map(f), select(f)";

/** The query budget ran out; `?` and `//` must not swallow it. */
class BudgetError extends AddressError {}

const fail = (message: string): never => {
  throw new AddressError(message);
};

const typeOf = (value: unknown): string =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
const truthy = (value: unknown): boolean => value !== null && value !== false;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const RANK = ["null", "boolean", "number", "string", "array", "object"];
/** jq's total order: null < false < true < numbers < strings < arrays < objects. */
function compare(a: unknown, b: unknown): number {
  const [ta, tb] = [typeOf(a), typeOf(b)];
  if (ta !== tb) return RANK.indexOf(ta) - RANK.indexOf(tb);
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const order = compare(a[i], b[i]);
      if (order !== 0) return order;
    }
    return a.length - b.length;
  }
  if (isObject(a) && isObject(b)) {
    const [ka, kb] = [Object.keys(a).toSorted(), Object.keys(b).toSorted()];
    const keys = compare(ka, kb);
    if (keys !== 0) return keys;
    for (const key of ka) {
      const order = compare(a[key], b[key]);
      if (order !== 0) return order;
    }
  }
  return 0;
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  const take = (pattern: RegExp): string | undefined => {
    pattern.lastIndex = at;
    const found = pattern.exec(text);
    if (found === null) return undefined;
    at += found[0].length;
    return found[0];
  };
  while (at < text.length) {
    if (take(/\s+/uy) !== undefined) continue;
    let found: string | undefined;
    if ((found = take(/"(?:[^"\\]|\\.)*"/uy)) !== undefined) {
      try {
        tokens.push({ t: "str", v: JSON.parse(found) as string });
      } catch {
        fail(`bad string ${found}`);
      }
    } else if ((found = take(/\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/uy)) !== undefined)
      tokens.push({ t: "num", v: found });
    else if ((found = take(/\.[A-Za-z_][A-Za-z0-9_]*/uy)) !== undefined)
      tokens.push({ t: "field", v: found.slice(1) });
    else if ((found = take(/[A-Za-z_][A-Za-z0-9_]*/uy)) !== undefined)
      tokens.push({ t: "id", v: found });
    else if ((found = take(/\/\/|\.\.|==|!=|<=|>=|[|,()[\]{}:.?<>+\-*/%]/uy)) !== undefined)
      tokens.push({ t: "op", v: found });
    else fail(`cannot read the query at "${text.slice(at, at + 12)}"`);
  }
  tokens.push({ t: "end", v: "" });
  return tokens;
}

function index(value: unknown, key: unknown): unknown {
  if (typeof key === "string") {
    if (value === null) return null;
    if (isObject(value)) return Object.hasOwn(value, key) ? value[key] : null;
    return fail(`cannot index ${typeOf(value)} with "${key}"`);
  }
  if (typeof key === "number") {
    if (value === null) return null;
    if (Array.isArray(value)) return value.at(Math.trunc(key)) ?? null;
    return fail(`cannot index ${typeOf(value)} with a number`);
  }
  return fail(`cannot index with ${typeOf(key)}`);
}

function slice(value: unknown, from: unknown, to: unknown): unknown {
  if (value === null) return null;
  if (!Array.isArray(value) && typeof value !== "string")
    return fail(`cannot slice ${typeOf(value)}`);
  for (const bound of [from, to])
    if (bound !== null && typeof bound !== "number") fail("slice bounds must be numbers");
  return value.slice(
    from === null ? 0 : Math.trunc(from as number),
    to === null ? undefined : Math.trunc(to as number),
  );
}

/** `spend` charges the query budget for the elements an operation copies or compares. */
function arithmetic(op: string, a: unknown, b: unknown, spend: (n: number) => void): unknown {
  if (op === "+") {
    if (a === null) return b;
    if (b === null) return a;
    if (typeof a === "number" && typeof b === "number") return a + b;
    if (typeof a === "string" && typeof b === "string") return a + b;
    if (Array.isArray(a) && Array.isArray(b)) {
      spend(a.length + b.length);
      return [...a, ...b];
    }
    if (isObject(a) && isObject(b)) {
      spend(Object.keys(a).length + Object.keys(b).length);
      return { ...a, ...b };
    }
  } else if (typeof a === "number" && typeof b === "number") {
    if (op === "-") return a - b;
    if (op === "*") return a * b;
    if (b === 0) return fail("division by zero");
    return op === "/" ? a / b : Math.trunc(a) % Math.trunc(b);
  } else if (op === "-" && Array.isArray(a) && Array.isArray(b)) {
    spend(a.length * b.length);
    return a.filter((item) => !b.some((other) => compare(item, other) === 0));
  }
  return fail(`${typeOf(a)} and ${typeOf(b)} cannot be combined with ${op}`);
}

const COMPARES: Record<string, (order: number) => boolean> = {
  "==": (o) => o === 0,
  "!=": (o) => o !== 0,
  "<": (o) => o < 0,
  "<=": (o) => o <= 0,
  ">": (o) => o > 0,
  ">=": (o) => o >= 0,
};

function lengthOf(value: unknown): number {
  if (value === null) return 0;
  if (typeof value === "number") return Math.abs(value);
  if (typeof value === "string") return Array.from(value).length;
  if (Array.isArray(value)) return value.length;
  if (isObject(value)) return Object.keys(value).length;
  return fail("boolean has no length");
}

function iterate(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (isObject(value)) return Object.values(value);
  return fail(`cannot iterate over ${typeOf(value)}`);
}

function array(value: unknown, name: string): unknown[] {
  return Array.isArray(value) ? value : fail(`${name} is not defined for ${typeOf(value)}`);
}

/** Functions with no arguments, one result each. */
const PLAIN: Record<string, (input: unknown, spend: (n: number) => void) => unknown> = {
  length: lengthOf,
  type: typeOf,
  not: (v) => !truthy(v),
  keys: (v) =>
    Array.isArray(v)
      ? v.map((_, i) => i)
      : isObject(v)
        ? Object.keys(v).toSorted()
        : fail(`keys is not defined for ${typeOf(v)}`),
  first: (v) => index(v, 0),
  last: (v) => index(v, -1),
  reverse: (v) => array(v, "reverse").toReversed(),
  sort: (v) => array(v, "sort").toSorted(compare),
  unique: (v) =>
    array(v, "unique")
      .toSorted(compare)
      .filter((item, i, all) => i === 0 || compare(all[i - 1], item) !== 0),
  add: (v, spend) =>
    iterate(v).reduce<unknown>((sum, item) => arithmetic("+", sum, item, spend), null),
  tostring: (v) => (typeof v === "string" ? v : JSON.stringify(v)),
};

function compile(program: string): Filter {
  const tokens = tokenize(program);
  let at = 0;
  let steps = 0;
  const peek = (): Token => tokens[at] ?? { t: "end", v: "" };
  const is = (v: string, t: Token["t"] = "op"): boolean => peek().t === t && peek().v === v;
  const accept = (v: string, t: Token["t"] = "op"): boolean => (is(v, t) ? (at++, true) : false);
  const expect = (v: string): void => {
    if (!accept(v))
      fail(`expected ${v} but found ${peek().v === "" ? "the end" : `"${peek().v}"`}`);
  };
  const spend = (n: number): void => {
    steps += n;
    if (steps > MAX_STEPS) throw new BudgetError("the query is too expensive");
  };
  const step = (): void => spend(1);
  /** Wraps a generator-producing function so every evaluation and every value it yields count against the budget. */
  const node = (run: Filter): Filter =>
    function* (input) {
      step();
      for (const value of run(input)) {
        step();
        yield value;
      }
    };

  const pipe = (): Filter => {
    const left = comma();
    if (!accept("|")) return left;
    const right = pipe();
    return node(function* (input) {
      for (const value of left(input)) yield* right(value);
    });
  };
  const comma = (): Filter => {
    const left = alternative();
    if (!accept(",")) return left;
    const right = comma();
    return node(function* (input) {
      yield* left(input);
      yield* right(input);
    });
  };
  const alternative = (): Filter => {
    const left = or();
    if (!accept("//")) return left;
    const right = alternative();
    return node(function* (input) {
      let any = false;
      try {
        for (const value of left(input))
          if (truthy(value)) {
            any = true;
            yield value;
          }
      } catch (error) {
        if (!(error instanceof AddressError) || error instanceof BudgetError) throw error;
      }
      if (!any) yield* right(input);
    });
  };
  const logic = (
    word: string,
    next: () => Filter,
    join: (a: boolean, b: boolean) => boolean,
    stop: boolean,
  ): Filter => {
    let left = next();
    while (accept(word, "id")) {
      const a = left;
      const b = next();
      left = node(function* (input) {
        for (const x of a(input)) {
          if (truthy(x) === stop) yield stop;
          else for (const y of b(input)) yield join(truthy(x), truthy(y));
        }
      });
    }
    return left;
  };
  const or = (): Filter => logic("or", and, (a, b) => a || b, true);
  const and = (): Filter => logic("and", comparison, (a, b) => a && b, false);
  const comparison = (): Filter => {
    const left = additive();
    const op = peek().t === "op" ? peek().v : "";
    const test = COMPARES[op];
    if (test === undefined) return left;
    at++;
    const right = additive();
    return node(function* (input) {
      for (const b of right(input)) for (const a of left(input)) yield test(compare(a, b));
    });
  };
  const binary = (ops: string, next: () => Filter): Filter => {
    let left = next();
    while (peek().t === "op" && ops.includes(peek().v)) {
      const op = peek().v;
      at++;
      const a = left;
      const b = next();
      left = node(function* (input) {
        for (const y of b(input)) for (const x of a(input)) yield arithmetic(op, x, y, spend);
      });
    }
    return left;
  };
  const additive = (): Filter => binary("+-", multiplicative);
  const multiplicative = (): Filter => binary("*/%", unary);
  const unary = (): Filter => {
    if (!accept("-")) return postfix();
    const inner = postfix();
    return node(function* (input) {
      for (const value of inner(input))
        yield typeof value === "number" ? -value : fail(`${typeOf(value)} cannot be negated`);
    });
  };

  /** `[]`, `[expr]` or `[from:to]` after a term. */
  const bracket = (term: Filter): Filter => {
    if (accept("]") || (accept("*") && (expect("]"), true)))
      return node(function* (input) {
        for (const value of term(input)) yield* iterate(value);
      });
    const from = is(":") ? undefined : pipe();
    if (accept(":")) {
      const to = is("]") ? undefined : pipe();
      expect("]");
      return node(function* (input) {
        for (const value of term(input))
          for (const hi of to ? to(input) : [null])
            for (const lo of from ? from(input) : [null]) yield slice(value, lo, hi);
      });
    }
    expect("]");
    const key = from as Filter;
    return node(function* (input) {
      for (const value of term(input)) for (const k of key(input)) yield index(value, k);
    });
  };
  const postfix = (): Filter => {
    let term = primary();
    for (;;) {
      const token = peek();
      if (token.t === "field") {
        at++;
        const [prev, name] = [term, token.v];
        term = node(function* (input) {
          for (const value of prev(input)) yield index(value, name);
        });
      } else if (token.t === "op" && token.v === "." && tokens[at + 1]?.t === "str") {
        const name = tokens[at + 1]?.v ?? "";
        at += 2;
        const prev = term;
        term = node(function* (input) {
          for (const value of prev(input)) yield index(value, name);
        });
      } else if (token.t === "op" && token.v === "." && tokens[at + 1]?.v === "[") at++;
      else if (accept("[")) term = bracket(term);
      else if (accept("?")) {
        const prev = term;
        term = node(function* (input) {
          try {
            yield* prev(input);
          } catch (error) {
            if (!(error instanceof AddressError) || error instanceof BudgetError) throw error;
          }
        });
      } else return term;
    }
  };

  const constant = (value: unknown): Filter =>
    node(function* () {
      yield value;
    });
  const objectLiteral = (): Filter => {
    const entries: { key: Filter; value: Filter }[] = [];
    while (!accept("}")) {
      if (entries.length > 0) expect(",");
      const token = peek();
      let key: Filter;
      let shorthand: string | undefined;
      if (accept("(")) {
        key = pipe();
        expect(")");
      } else if (token.t === "id" || token.t === "str") {
        at++;
        shorthand = token.v;
        key = constant(token.v);
      } else return fail(`an object key is a name, a string or (expression), not "${token.v}"`);
      let value: Filter;
      if (accept(":")) value = alternative();
      else if (shorthand !== undefined) {
        const name = shorthand;
        value = node(function* (input) {
          yield index(input, name);
        });
      } else return fail("expected : after an object key");
      entries.push({ key, value });
    }
    const build = function* (
      input: unknown,
      from: number,
      made: Record<string, unknown>,
    ): Generator {
      const entry = entries[from];
      if (entry === undefined) return void (yield made);
      for (const k of entry.key(input)) {
        if (typeof k !== "string") fail("an object key must be a string");
        for (const v of entry.value(input))
          yield* build(input, from + 1, { ...made, [k as string]: v });
      }
    };
    return node((input) => build(input, 0, {}));
  };
  const call = (name: string): Filter => {
    const argument = (): Filter => {
      expect("(");
      const inner = pipe();
      expect(")");
      return inner;
    };
    if (name === "empty") return node(function* () {});
    if (name === "select" || name === "map" || name === "has") {
      const inner = argument();
      if (name === "select")
        return node(function* (input) {
          for (const keep of inner(input)) if (truthy(keep)) yield input;
        });
      if (name === "map")
        return node(function* (input) {
          const out: unknown[] = [];
          for (const value of iterate(input)) for (const mapped of inner(value)) out.push(mapped);
          yield out;
        });
      return node(function* (input) {
        for (const key of inner(input)) {
          if (isObject(input) && typeof key === "string") yield Object.hasOwn(input, key);
          else if (Array.isArray(input) && typeof key === "number")
            yield key >= 0 && key < input.length;
          else fail(`cannot check ${typeOf(key)} key in ${typeOf(input)}`);
        }
      });
    }
    const plain = Object.hasOwn(PLAIN, name) ? PLAIN[name] : undefined;
    if (plain === undefined) return fail(`unsupported function ${name}; use ${FUNCTIONS}`);
    return node(function* (input) {
      yield plain(input, spend);
    });
  };
  const primary = (): Filter => {
    const token = peek();
    at++;
    if (token.t === "num") return constant(Number(token.v));
    if (token.t === "str") return constant(token.v);
    if (token.t === "field") {
      const name = token.v;
      return node(function* (input) {
        yield index(input, name);
      });
    }
    if (token.t === "id") {
      if (token.v === "true") return constant(true);
      if (token.v === "false") return constant(false);
      if (token.v === "null") return constant(null);
      return call(token.v);
    }
    if (token.t === "op") {
      if (token.v === "." && tokens[at]?.t === "str") {
        const name = tokens[at]?.v ?? "";
        at++;
        return node(function* (input) {
          yield index(input, name);
        });
      }
      if (token.v === ".")
        return node(function* (input) {
          yield input;
        });
      if (token.v === "..")
        return node(function* (input) {
          const walk = function* (value: unknown): Generator {
            step();
            yield value;
            if (typeof value === "object" && value !== null)
              for (const child of iterate(value)) yield* walk(child);
          };
          yield* walk(input);
        });
      if (token.v === "(") {
        const inner = pipe();
        expect(")");
        return inner;
      }
      if (token.v === "[") {
        if (accept("]")) return constant([]);
        const inner = pipe();
        expect("]");
        return node(function* (input) {
          yield [...inner(input)];
        });
      }
      if (token.v === "{") return objectLiteral();
    }
    return fail(
      token.t === "end" ? "the query ends too soon" : `cannot read the query at "${token.v}"`,
    );
  };

  const whole = pipe();
  if (peek().t !== "end") fail(`cannot read the query at "${peek().v}"`);
  return whole;
}

/** Every output of the jq-style `program` on `input`; `""` is `.`. */
export function runJq(input: unknown, program: string): unknown[] {
  const filter = compile(program.trim() === "" ? "." : program);
  const outputs: unknown[] = [];
  for (const value of filter(input)) {
    if (outputs.length >= MAX_OUTPUTS) fail(`the query gives more than ${MAX_OUTPUTS} results`);
    outputs.push(value);
  }
  return outputs;
}

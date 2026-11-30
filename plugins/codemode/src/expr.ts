import { getMember, hasMember, keyOf, setMember } from "./access.ts";
import { typeError } from "./lib-array.ts";
import type { Interp } from "./interp.ts";
import {
  checkItems,
  checkString,
  Closure,
  Fatal,
  makeError,
  NativeFn,
  newObject,
  PromiseValue,
  Thrown,
  toNum,
  toStr,
  typeOf,
  type N,
  type Scope,
  type Value,
} from "./values.ts";

/** What an optional chain such as `a?.b.c` yields once a link is null; the chain turns it into undefined. */
const SHORT = Symbol("short");
type Mode = "let" | "const" | "assign" | "param";

const refError = (name: string) =>
  new Thrown(makeError("ReferenceError", `${name} is not defined`));

/** Catch clauses see program throws as they were thrown and interpreter faults as errors; limits pass through. */
export function caught(error: unknown): { value: Value } | undefined {
  if (error instanceof Thrown) return { value: error.value };
  if (error instanceof Fatal) return undefined;
  if (error instanceof RangeError || error instanceof TypeError || error instanceof SyntaxError)
    return { value: makeError(error.name, error.message) };
  return undefined;
}

export function assignVar(scope: Scope, name: string, value: Value): void {
  const binding = scope.lookup(name);
  if (!binding) throw refError(name);
  if (!binding.mutable) throw typeError("Assignment to constant variable.");
  binding.value = value;
}

export async function bindPattern(
  it: Interp,
  node: N,
  value: Value,
  scope: Scope,
  mode: Mode,
): Promise<void> {
  switch (node.type) {
    case "Identifier":
      if (mode === "assign") assignVar(scope, node["name"] as string, value);
      else scope.declare(node["name"] as string, value, mode !== "const");
      return;
    case "MemberExpression":
      setMember(
        await evalExpr(it, node["object"] as N, scope),
        await memberKey(it, node, scope),
        value,
      );
      return;
    case "AssignmentPattern":
      return bindPattern(
        it,
        node["left"] as N,
        value === undefined ? await evalExpr(it, node["right"] as N, scope) : value,
        scope,
        mode,
      );
    case "ArrayPattern": {
      if (!Array.isArray(value) && typeof value !== "string" && !(value instanceof Set))
        throw typeError("Value is not iterable");
      const items = [...(value as Iterable<Value>)];
      for (const [i, element] of (node["elements"] as (N | null)[]).entries()) {
        if (!element) continue;
        if (element.type === "RestElement")
          await bindPattern(it, element["argument"] as N, items.slice(i), scope, mode);
        else await bindPattern(it, element, items[i], scope, mode);
      }
      return;
    }
    case "ObjectPattern": {
      if (value === null || value === undefined)
        throw typeError(`Cannot destructure '${String(value)}'`);
      const used: string[] = [];
      for (const prop of node["properties"] as N[]) {
        if (prop.type === "RestElement") {
          const rest = newObject();
          if (typeof value === "object")
            for (const k of Object.keys(value))
              if (!used.includes(k)) rest[k] = (value as Record<string, Value>)[k];
          await bindPattern(it, prop["argument"] as N, rest, scope, mode);
          continue;
        }
        const key = prop["computed"]
          ? keyOf(await evalExpr(it, prop["key"] as N, scope))
          : keyOf((prop["key"] as N)["name"] ?? (prop["key"] as N)["value"]);
        used.push(key);
        await bindPattern(it, prop["value"] as N, getMember(value, key), scope, mode);
      }
      return;
    }
    default:
      throw new Fatal("unsupported-syntax", `Cannot assign to ${node.type}`);
  }
}

async function memberKey(it: Interp, node: N, scope: Scope): Promise<Value> {
  return node["computed"]
    ? evalExpr(it, node["property"] as N, scope)
    : (node["property"] as N)["name"];
}

async function args(it: Interp, nodes: N[], scope: Scope): Promise<Value[]> {
  const out: Value[] = [];
  for (const node of nodes) {
    if (node.type === "SpreadElement") out.push(...(await spread(it, node, scope)));
    else out.push(await evalExpr(it, node, scope));
    checkItems(out.length);
  }
  return out;
}
async function spread(it: Interp, node: N, scope: Scope): Promise<Value[]> {
  const value = await evalExpr(it, node["argument"] as N, scope);
  if (Array.isArray(value) || typeof value === "string" || value instanceof Set)
    return Array.from(value as Iterable<Value>);
  if (value instanceof Map) return [...value].map(([k, v]) => [k, v]);
  throw typeError("Spread syntax needs a list, string, set or map");
}

/** `==` as the language defines it, without running code for a program object: an object compares as its text. */
function looseEquals(a: Value, b: Value): boolean {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined)
    return (a ?? null) === (b ?? null);
  const objectA = typeof a === "object";
  const objectB = typeof b === "object";
  if (objectA && objectB) return false;
  const left = objectA ? toStr(a) : a;
  const right = objectB ? toStr(b) : b;
  return typeof left === typeof right ? left === right : toNum(left) === toNum(right);
}
const arith: Record<string, (a: never, b: never) => Value> = {
  "-": (a, b) => (a as number) - (b as number),
  "*": (a, b) => (a as number) * (b as number),
  "/": (a, b) => (a as number) / (b as number),
  "%": (a, b) => (a as number) % (b as number),
  "**": (a, b) => (a as number) ** (b as number),
  "<": (a, b) => a < b,
  ">": (a, b) => a > b,
  "<=": (a, b) => a <= b,
  ">=": (a, b) => a >= b,
  "&": (a, b) => (a as number) & (b as number),
  "|": (a, b) => (a as number) | (b as number),
  "^": (a, b) => (a as number) ^ (b as number),
  "<<": (a, b) => (a as number) << (b as number),
  ">>": (a, b) => (a as number) >> (b as number),
  ">>>": (a, b) => (a as number) >>> (b as number),
};
export function binary(op: string, a: Value, b: Value): Value {
  switch (op) {
    case "+":
      if (typeof a === "number" && typeof b === "number") return a + b;
      return typeof a === "string" ||
        typeof b === "string" ||
        typeof a === "object" ||
        typeof b === "object"
        ? checkString(toStr(a) + toStr(b))
        : (a as number) + (b as number);
    case "===":
      return a === b;
    case "!==":
      return a !== b;
    case "==":
      return looseEquals(a, b);
    case "!=":
      return !looseEquals(a, b);
    case "in":
      return hasMember(b, a);
    default: {
      const fn = arith[op];
      if (!fn) throw new Fatal("unsupported-syntax", `Operator ${op} is not available`);
      for (const side of [a, b])
        if (typeof side === "object" && side !== null && !(side instanceof Date))
          throw typeError("Cannot convert an object to a primitive value");
      return fn(a as never, b as never);
    }
  }
}

async function evalChain(it: Interp, node: N, scope: Scope): Promise<Value> {
  if (node.type === "MemberExpression") {
    const object = await evalChain(it, node["object"] as N, scope);
    if (object === SHORT || (node["optional"] && (object === null || object === undefined)))
      return SHORT;
    return getMember(object, await memberKey(it, node, scope));
  }
  if (node.type === "CallExpression") {
    const callee = node["callee"] as N;
    let self: Value, fn: Value;
    if (callee.type === "MemberExpression") {
      self = await evalChain(it, callee["object"] as N, scope);
      if (self === SHORT || (callee["optional"] && (self === null || self === undefined)))
        return SHORT;
      fn = getMember(self, await memberKey(it, callee, scope));
    } else fn = await evalChain(it, callee, scope);
    if (fn === SHORT || (node["optional"] && (fn === null || fn === undefined))) return SHORT;
    return it.call(fn, self, await args(it, node["arguments"] as N[], scope), callee);
  }
  return evalExpr(it, node, scope);
}

export async function evalExpr(it: Interp, node: N, scope: Scope): Promise<Value> {
  const wait = it.tick();
  if (wait) await wait;
  switch (node.type) {
    case "Literal": {
      const regex = node["regex"] as { pattern: string; flags: string } | undefined;
      if (regex) return new RegExp(regex.pattern, regex.flags);
      if (typeof node["value"] === "bigint")
        throw new Fatal("unsupported-syntax", "BigInt is not available");
      return node["value"];
    }
    case "Identifier": {
      const name = node["name"] as string;
      const found = scope.lookup(name);
      if (found) return found.value;
      if (it.globals.has(name)) return it.globals.get(name);
      throw refError(name);
    }
    case "TemplateLiteral": {
      let out = "";
      const quasis = node["quasis"] as { value: { cooked: string } }[];
      for (const [i, quasi] of quasis.entries()) {
        out += quasi.value.cooked;
        const expression = (node["expressions"] as N[])[i];
        if (expression) out = checkString(out + toStr(await evalExpr(it, expression, scope)));
      }
      return out;
    }
    case "ArrayExpression": {
      const out: Value[] = [];
      for (const element of node["elements"] as (N | null)[]) {
        if (!element) out.push(undefined);
        else if (element.type === "SpreadElement") out.push(...(await spread(it, element, scope)));
        else out.push(await evalExpr(it, element, scope));
        checkItems(out.length);
      }
      return out;
    }
    case "ObjectExpression": {
      const out = newObject();
      for (const prop of node["properties"] as N[]) {
        if (prop.type === "SpreadElement") {
          const source = await evalExpr(it, prop["argument"] as N, scope);
          if (Array.isArray(source)) source.forEach((v, i) => (out[String(i)] = v));
          else if (typeof source === "object" && source !== null)
            for (const [k, v] of Object.entries(source as object))
              if (k !== "__proto__") out[k] = v;
          continue;
        }
        const key = prop["computed"]
          ? keyOf(await evalExpr(it, prop["key"] as N, scope))
          : keyOf((prop["key"] as N)["name"] ?? (prop["key"] as N)["value"]);
        out[key] = await evalExpr(it, prop["value"] as N, scope);
      }
      return out;
    }
    case "FunctionExpression":
    case "ArrowFunctionExpression":
      return new Closure(node, scope);
    case "UnaryExpression": {
      const op = node["operator"] as string;
      const argument = node["argument"] as N;
      if (op === "typeof") {
        if (
          argument.type === "Identifier" &&
          !scope.lookup(argument["name"] as string) &&
          !it.globals.has(argument["name"] as string)
        )
          return "undefined";
        return typeOf(await evalExpr(it, argument, scope));
      }
      const value = await evalExpr(it, argument, scope);
      switch (op) {
        case "!":
          return !value;
        case "-":
          return -toNum(value);
        case "+":
          return toNum(value);
        case "~":
          return ~toNum(value);
        case "void":
          return undefined;
      }
      throw new Fatal("unsupported-syntax", `Operator ${op} is not available`);
    }
    case "BinaryExpression":
      return binary(
        node["operator"] as string,
        await evalExpr(it, node["left"] as N, scope),
        await evalExpr(it, node["right"] as N, scope),
      );
    case "LogicalExpression": {
      const left = await evalExpr(it, node["left"] as N, scope);
      const op = node["operator"] as string;
      if (op === "&&") return left ? evalExpr(it, node["right"] as N, scope) : left;
      if (op === "||") return left ? left : evalExpr(it, node["right"] as N, scope);
      return left === null || left === undefined ? evalExpr(it, node["right"] as N, scope) : left;
    }
    case "ConditionalExpression":
      return (await evalExpr(it, node["test"] as N, scope))
        ? evalExpr(it, node["consequent"] as N, scope)
        : evalExpr(it, node["alternate"] as N, scope);
    case "SequenceExpression": {
      let last: Value;
      for (const part of node["expressions"] as N[]) last = await evalExpr(it, part, scope);
      return last;
    }
    case "AssignmentExpression": {
      const op = node["operator"] as string;
      const target = node["left"] as N;
      if (op === "=") {
        const value = await evalExpr(it, node["right"] as N, scope);
        await bindPattern(it, target, value, scope, "assign");
        return value;
      }
      const current = await evalExpr(it, target, scope);
      const logical = op === "&&=" || op === "||=" || op === "??=";
      if (
        logical &&
        (op === "&&="
          ? !current
          : op === "||="
            ? current
            : current !== null && current !== undefined)
      )
        return current;
      const right = await evalExpr(it, node["right"] as N, scope);
      const value = logical ? right : binary(op.slice(0, -1), current, right);
      await bindPattern(it, target, value, scope, "assign");
      return value;
    }
    case "UpdateExpression": {
      const target = node["argument"] as N;
      const before = toNum(await evalExpr(it, target, scope));
      const after = node["operator"] === "++" ? before + 1 : before - 1;
      await bindPattern(it, target, after, scope, "assign");
      return node["prefix"] ? after : before;
    }
    case "AwaitExpression": {
      const value = await evalExpr(it, node["argument"] as N, scope);
      it.consumed(value);
      return value instanceof PromiseValue ? await value.promise : value;
    }
    case "NewExpression": {
      const ctor = await evalExpr(it, node["callee"] as N, scope);
      if (!(ctor instanceof NativeFn) || !ctor.construct) throw typeError("Not a constructor");
      const list = await args(it, node["arguments"] as N[], scope);
      return ctor.construct(it, undefined, list);
    }
    case "ChainExpression": {
      const value = await evalChain(it, node["expression"] as N, scope);
      return value === SHORT ? undefined : value;
    }
    case "MemberExpression":
    case "CallExpression": {
      const value = await evalChain(it, node, scope);
      return value === SHORT ? undefined : value;
    }
    case "SpreadElement":
      throw new Fatal("unsupported-syntax", "Spread is only available in lists, calls and objects");
    default:
      throw new Fatal("unsupported-syntax", `${node.type} is not available`);
  }
}

import { bindPattern, evalExpr } from "./expr.ts";
import { buildGlobals } from "./lib-global.ts";
import { typeError } from "./lib-array.ts";
import { execBlock } from "./stmt.ts";
import {
  Closure,
  Fatal,
  NativeFn,
  newObject,
  PromiseValue,
  Scope,
  Thrown,
  toPlain,
  makeError,
  type Ctx,
  type N,
  type Plain,
  type Value,
} from "./values.ts";

export interface Hooks {
  /** Epoch milliseconds after which the run stops with a limit diagnostic. */
  readonly deadline: number;
  readonly cancelled: () => boolean;
  /** Tool names the program may call, each with the schema check for its input. */
  readonly tools: readonly string[];
  readonly callTool: (name: string, args: Plain) => Promise<Value>;
  readonly search: Ctx["search"];
  readonly maxLogLines?: number;
}
const MAX_CALL_DEPTH = 150;
const YIELD_EVERY = 2048;

export class Interp implements Ctx {
  readonly globals: Map<string, Value>;
  readonly logs: string[] = [];
  private steps = 0;
  private depth = 0;
  private readonly hooks: Hooks;
  private readonly settled = new Set<Promise<unknown>>();
  private readonly seen = new WeakSet<object>();
  private readonly failed = new Map<PromiseValue, unknown>();

  constructor(hooks: Hooks) {
    this.hooks = hooks;
    const tools = newObject();
    for (const name of hooks.tools)
      tools[name] = new NativeFn(name, (_c, _s, [input]) => this.callTool(name, input as Plain));
    this.globals = buildGlobals(tools);
  }

  tick(): Promise<void> | undefined {
    if (++this.steps % YIELD_EVERY !== 0) return undefined;
    return this.yieldNow();
  }
  private async yieldNow(): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (this.hooks.cancelled()) throw new Fatal("execution-failure", "The run was cancelled");
    if (Date.now() > this.hooks.deadline)
      throw new Fatal("limit", "The program ran past its time limit", { limit: "timeout" });
  }

  track(promise: Promise<Value>, drain = false): PromiseValue {
    const boxed = new PromiseValue(promise);
    if (drain) this.settled.add(promise);
    // A rejection nobody has awaited yet is held, so the run can report it if the program never does.
    promise.catch((error: unknown) => {
      this.failed.set(boxed, error);
    });
    return boxed;
  }
  consumed(value: Value): void {
    if (value instanceof PromiseValue) this.seen.add(value);
  }
  log(line: string): void {
    if (this.logs.length < (this.hooks.maxLogLines ?? 50)) this.logs.push(line.slice(0, 500));
  }
  search(query: string, limit: number, offset: number): Value {
    return this.hooks.search(query, limit, offset);
  }
  callTool(name: string, input: Value): PromiseValue {
    // Argument problems are the program's mistake and end the run; the call itself reports its own.
    const args = toPlain(input === undefined ? Object.create(null) : input, "invalid-input");
    return this.track(this.hooks.callTool(name, args ?? {}), true);
  }

  async call(fn: Value, self: Value, args: Value[], callee?: N): Promise<Value> {
    if (fn instanceof NativeFn) {
      const result = fn.impl(this, self, args);
      return result instanceof Promise ? await result : result;
    }
    if (!(fn instanceof Closure)) {
      const unknown = callee && unknownTool(callee, this.hooks.tools);
      if (unknown) throw unknown;
      const label = callee ? describe(callee) : "value";
      throw typeError(`${label} is not a function`);
    }
    if (this.depth >= MAX_CALL_DEPTH)
      throw new Thrown(makeError("RangeError", "Maximum call depth exceeded"));
    const run = async (): Promise<Value> => {
      this.depth++;
      try {
        const scope = new Scope(fn.scope);
        const node = fn.node;
        if (node.type === "FunctionExpression" && node["id"])
          scope.declare((node["id"] as N)["name"] as string, fn, false);
        for (const [i, param] of (node["params"] as N[]).entries()) {
          if (param.type === "RestElement")
            await bindPattern(this, param["argument"] as N, args.slice(i), scope, "param");
          else await bindPattern(this, param, args[i], scope, "param");
        }
        const body = node["body"] as N;
        if (body.type !== "BlockStatement") return await evalExpr(this, body, scope);
        const done = await execBlock(this, body["body"] as N[], scope);
        return done?.kind === "return" ? done.value : undefined;
      } finally {
        this.depth--;
      }
    };
    return fn.node["async"] ? this.track(run(), true) : run();
  }

  /** Runs the program; its `return` value comes back. Unfinished calls are awaited before success. */
  async run(body: N[]): Promise<Value> {
    const scope = new Scope();
    const done = await execBlock(this, body, scope);
    const value = done?.kind === "return" ? done.value : undefined;
    // Calls started but never awaited still finish, and one that failed unseen is the run's failure.
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), Math.max(0, this.hooks.deadline - Date.now()));
    });
    try {
      for (let known = -1; known !== this.settled.size;) {
        known = this.settled.size;
        const first = await Promise.race([
          Promise.allSettled(this.settled).then(() => "done" as const),
          late,
        ]);
        if (first === "late")
          throw new Fatal("limit", "The program ran past its time limit", { limit: "timeout" });
      }
    } finally {
      clearTimeout(timer);
    }
    for (const [promise, error] of this.failed)
      if (!this.seen.has(promise)) {
        if (error instanceof Fatal) throw error;
        const text =
          error instanceof Thrown
            ? (error.value as { message?: string } | null)?.message
            : String(error);
        throw new Fatal(
          "execution-failure",
          `A call failed and its result was never awaited: ${text ?? "unknown failure"}`,
        );
      }
    return value;
  }
}

function describe(node: N): string {
  if (node.type === "Identifier") return String(node["name"]);
  if (node.type === "MemberExpression" && !node["computed"])
    return `${describe(node["object"] as N)}.${String((node["property"] as N)["name"])}`;
  return "value";
}

/** `tools.name(...)` for a name that is not offered: the fault names the closest tools. */
function unknownTool(callee: N, names: readonly string[]): Fatal | undefined {
  const object = callee["object"] as N | undefined;
  if (
    callee.type !== "MemberExpression" ||
    object?.type !== "Identifier" ||
    object["name"] !== "tools"
  )
    return undefined;
  const property = callee["property"] as N;
  const name = String(callee["computed"] ? property["value"] : property["name"]);
  const query = name.toLowerCase();
  const score = (candidate: string) => {
    const lower = candidate.toLowerCase();
    let prefix = 0;
    while (prefix < Math.min(lower.length, query.length) && lower[prefix] === query[prefix])
      prefix++;
    return prefix + (lower.includes(query) || query.includes(lower) ? 5 : 0);
  };
  const close = names
    .filter((candidate) => score(candidate) > 2)
    .toSorted((a, b) => score(b) - score(a))
    .slice(0, 3);
  return new Fatal("unknown-tool", `Unknown tool "${name}"`, {
    tool: name,
    hint: close.length
      ? `did you mean ${close.map((c) => `tools.${c}`).join(", ")}?`
      : 'search the catalog with $codemode.search("words")',
  });
}

import { search, type ToolEntry } from "./catalog.ts";
import { checkInput, withNullDefaults } from "./schema.ts";
import { Interp } from "./interp.ts";
import { parseProgram } from "./parse.ts";
import {
  diagnostic,
  type CallRecord,
  type Diagnostic,
  type Outcome,
  type ToolOutcome,
} from "./outcome.ts";
import { Fatal, fromPlain, makeError, Thrown, toPlain, type Plain, type Value } from "./values.ts";

export interface RunOptions {
  readonly code: string;
  readonly tools: readonly ToolEntry[];
  readonly deadline: number;
  readonly cancelled: () => boolean;
  readonly maxToolCalls: number;
  readonly maxOutputBytes: number;
  /** How many calls run at once; the rest wait their turn. */
  readonly concurrency?: number;
  readonly callTool: (name: string, input: Plain) => Promise<ToolOutcome>;
}

/** The diagnostic an uncaught throw becomes: a failed call names its tool, a bad call its input. */
function diagnose(error: unknown): Diagnostic {
  if (error instanceof Fatal) return diagnostic(error.kind, error.message, error.extra);
  if (error instanceof Thrown) {
    const value = (error.value ?? {}) as Record<string, Value>;
    const name = typeof value["name"] === "string" ? value["name"] : "Error";
    const message =
      typeof value["message"] === "string"
        ? `${name}: ${value["message"]}`
        : "The program threw a value that is not an error";
    const kind = value["status"] === "invalid" ? "invalid-input" : "execution-failure";
    return diagnostic(kind, message, { tool: value["tool"] });
  }
  return diagnostic("execution-failure", error instanceof Error ? error.message : String(error));
}

/** Runs one program against the given tools. Never throws: every outcome is data. */
export async function runProgram(options: RunOptions): Promise<Outcome> {
  const names = options.tools.map((tool) => tool.name);
  const byName = new Map(options.tools.map((tool) => [tool.name, tool]));
  const calls: CallRecord[] = [];
  let started = 0,
    running = 0;
  const waiting: (() => void)[] = [];
  const cap = options.concurrency ?? 8;

  const gate = async <T>(work: () => Promise<T>): Promise<T> => {
    if (running >= cap) await new Promise<void>((resolve) => waiting.push(resolve));
    running++;
    try {
      return await work();
    } finally {
      running--;
      waiting.shift()?.();
    }
  };
  const interp = new Interp({
    deadline: options.deadline,
    cancelled: options.cancelled,
    tools: names,
    search: (query, limit, offset) => fromPlain(search(options.tools, query, limit, offset)),
    callTool: async (name, given) => {
      const input = withNullDefaults(byName.get(name)?.schema, given) as Plain;
      if (++started > options.maxToolCalls)
        throw new Fatal("limit", `The program made more than ${options.maxToolCalls} tool calls`, {
          limit: "toolCalls",
        });
      const rejection = checkInput(byName.get(name)?.schema, input);
      const first = Date.now();
      const fail = (status: ToolOutcome["status"], message: string): never => {
        calls.push({ tool: name, status, ms: Date.now() - first });
        throw new Thrown(makeError("ToolError", message, { tool: name, status }));
      };
      if (rejection) return fail("invalid", `${name}: ${rejection}`);
      const outcome = await gate(() => options.callTool(name, input));
      calls.push({ tool: name, status: outcome.status, ms: Date.now() - first });
      if (outcome.status !== "completed")
        throw new Thrown(
          makeError(
            "ToolError",
            `${name}: ${outcome.status === "denied" ? "the call was not allowed" : outcome.text}`,
            { tool: name, status: outcome.status },
          ),
        );
      try {
        return fromPlain(JSON.parse(outcome.text));
      } catch {
        throw new Fatal("invalid-output", `${name} returned data that is not JSON`, { tool: name });
      }
    },
  });
  try {
    const value = await interp.run(parseProgram(options.code));
    const plain = toPlain(value, "invalid-output");
    const result = plain === undefined ? "null" : JSON.stringify(plain);
    if (Buffer.byteLength(result) > options.maxOutputBytes)
      return {
        ok: false,
        result: "",
        logs: interp.logs,
        calls,
        diagnostics: [
          diagnostic(
            "limit",
            `The result is ${Buffer.byteLength(result)} bytes, over the ${options.maxOutputBytes} byte limit`,
            {
              hint: `return less (filter, count or slice). It begins: ${result.slice(0, 200)}`,
            },
          ),
        ],
      };
    return { ok: true, result, diagnostics: [], logs: interp.logs, calls };
  } catch (error) {
    return { ok: false, result: "", diagnostics: [diagnose(error)], logs: interp.logs, calls };
  }
}

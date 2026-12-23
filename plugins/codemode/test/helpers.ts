import { runProgram } from "../src/execute.ts";
import type { Outcome, ToolOutcome } from "../src/outcome.ts";
import type { ToolEntry } from "../src/catalog.ts";
import type { Plain } from "../src/values.ts";

export const TOOLS: readonly ToolEntry[] = [
  {
    name: "echo",
    description: "Return the input",
    schema: {
      type: "object",
      properties: { value: { type: "number" } },
      required: ["value"],
      additionalProperties: false,
    },
  },
  {
    name: "files__list",
    description: "List files",
    schema: { type: "object", properties: { dir: { type: "string" } }, required: ["dir"] },
  },
  { name: "fail", description: "Always fails", schema: { type: "object", properties: {} } },
];
export type Handler = (name: string, input: Plain) => ToolOutcome | Promise<ToolOutcome>;
export const ok = (value: unknown): ToolOutcome => ({
  status: "completed",
  text: JSON.stringify(value),
});

/** Runs a program in-process (the interpreter, without its thread) against a fake host. */
export function run(
  code: string,
  handler: Handler = (name, input) => ok({ name, input }),
  over: Partial<Parameters<typeof runProgram>[0]> = {},
): Promise<Outcome> {
  return runProgram({
    code,
    tools: TOOLS,
    deadline: Date.now() + 60_000,
    cancelled: () => false,
    maxToolCalls: 20,
    maxOutputBytes: 4000,
    callTool: async (name, input) => handler(name, input),
    ...over,
  });
}
export const value = async (code: string, handler?: Handler): Promise<unknown> => {
  const outcome = await run(code, handler);
  if (!outcome.ok) throw new Error(JSON.stringify(outcome.diagnostics));
  return JSON.parse(outcome.result);
};
export const kinds = async (code: string, handler?: Handler): Promise<string[]> =>
  (await run(code, handler)).diagnostics.map((d) => d.kind);

import type { Usage } from "@synthryn/sypi-ai";
import { type Static, Type } from "typebox";
import type { AgentTool, AgentToolResult } from "../../src/types.ts";

export interface CalculateResult extends AgentToolResult<undefined> {
  content: Array<{ type: "text"; text: string }>;
  details: undefined;
}

export function calculate(expression: string): CalculateResult {
  try {
    // oxlint-disable-next-line typescript/no-implied-eval -- fixture calculator deliberately evaluates expressions
    const result = new Function(`return ${expression}`)();
    return { content: [{ type: "text", text: `${expression} = ${result}` }], details: undefined };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message, { cause: error });
  }
}

const calculateSchema = Type.Object({
  expression: Type.String({ description: "The mathematical expression to evaluate" }),
});

type CalculateParams = Static<typeof calculateSchema>;

export const calculateTool: AgentTool<typeof calculateSchema, undefined> = {
  label: "Calculator",
  name: "calculate",
  description: "Evaluate mathematical expressions",
  parameters: calculateSchema,
  execute: async (_toolCallId: string, args: CalculateParams) => {
    return calculate(args.expression);
  },
};

export function createCalculateToolWithUsage(
  usage: Usage,
): AgentTool<typeof calculateSchema, undefined> {
  return {
    ...calculateTool,
    execute: async (_toolCallId: string, args: CalculateParams) => ({
      ...calculate(args.expression),
      usage,
    }),
  };
}

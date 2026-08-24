import type { TerminalAppRenderOutput, TerminalAppRenderResult } from "./app.ts";

export function describeCause(cause: unknown): string {
  if (cause instanceof Error) {
    const details = cause as Error & {
      readonly code?: unknown;
      readonly expected?: unknown;
      readonly received?: unknown;
    };
    if (
      typeof details.code === "string" &&
      typeof details.expected === "string" &&
      typeof details.received === "string"
    ) {
      return `${details.code}: expected ${details.expected}; received ${details.received}`;
    }
    return cause.message;
  }
  return "terminal app boundary failed without an Error cause";
}

export const isTerminalAppRenderOutput = (
  rendered: TerminalAppRenderResult,
): rendered is TerminalAppRenderOutput =>
  typeof rendered === "object" && rendered !== null && "frame" in rendered;

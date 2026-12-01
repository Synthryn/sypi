import type { FileToolCall } from "../agent/file-tool-prepare.ts";

const MAX_REFUSALS = 20;
const MAX_LINE = 160;
const refusals = new Map<string, string[]>();

function describe(call: FileToolCall): string {
  if (call.kind === "command") return `command ${[call.executable, ...call.argv].join(" ")}`;
  if (call.kind === "mcp-tool") return `tool ${call.binding.alias}`;
  if ("path" in call) return `${call.kind} ${call.path}`;
  return call.kind;
}

/** Remembers an action an unattended run was refused, for the run's result to show. */
export function noteRefusal(submissionId: string, call: FileToolCall, why: string): void {
  const lines = refusals.get(submissionId) ?? [];
  const what = describe(call);
  const line = `refused: ${what.length > MAX_LINE ? `${what.slice(0, MAX_LINE)}...` : what} (${why})`;
  if (lines.length < MAX_REFUSALS && !lines.includes(line)) lines.push(line);
  refusals.set(submissionId, lines);
}

/** What the run was refused, one line each; asking clears it. */
export function takeRefusals(submissionId: string): readonly string[] {
  const lines = refusals.get(submissionId) ?? [];
  refusals.delete(submissionId);
  return lines;
}

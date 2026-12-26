import type { PluginHostEffectSpec } from "../../../protocol/src/plugin-host-contract.ts";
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

/** Runs (by execution run id) whose refusals are recorded, with the submission they belong to. */
const runs = new Map<string, { submissionId: string; why: string }>();

/** Marks an unattended run so refusals raised by its plugin effects are recorded too. */
export function watchUnattendedRun(runId: string, submissionId: string, why: string): () => void {
  runs.set(runId, { submissionId, why });
  return () => void runs.delete(runId);
}

function record(submissionId: string, what: string, why: string): void {
  const lines = refusals.get(submissionId) ?? [];
  const line = `refused: ${what.length > MAX_LINE ? `${what.slice(0, MAX_LINE)}...` : what} (${why})`;
  if (lines.length < MAX_REFUSALS && !lines.includes(line)) lines.push(line);
  refusals.set(submissionId, lines);
}

/** Remembers an action an unattended run was refused, for the run's result to show. */
export function noteRefusal(submissionId: string, call: FileToolCall, why: string): void {
  record(submissionId, describe(call), why);
}

/** Remembers a plugin effect an unattended run was refused; nothing for runs not watched. */
export function noteEffectRefusal(runId: string | null, effect: PluginHostEffectSpec): void {
  const run = runId === null ? undefined : runs.get(runId);
  if (!run) return;
  const target =
    effect.kind === "workspace.write"
      ? effect.path
      : effect.kind === "command.prepare"
        ? effect.argv.join(" ")
        : effect.kind === "url.open"
          ? effect.url
          : effect.kind === "network.request"
            ? `${effect.method} ${effect.destinationId}`
            : "key" in effect
              ? effect.key
              : "";
  record(run.submissionId, `effect ${effect.kind}${target ? ` ${target}` : ""}`, run.why);
}

/** What the run was refused, one line each; asking clears it. */
export function takeRefusals(submissionId: string): readonly string[] {
  const lines = refusals.get(submissionId) ?? [];
  refusals.delete(submissionId);
  return lines;
}

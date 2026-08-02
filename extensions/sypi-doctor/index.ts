/**
 * sypi-doctor — `/doctor`, a read-only health aggregator: one command that
 * surfaces failure classes which otherwise fail silent (auth/OAuth, background-LLM
 * reachability, rtk, MCP, profile/config, gate, scratch, codegraph).
 * Deterministic and read-only: never mutates, never calls an LLM.
 */
import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import { realSeams } from "./collect.ts";
import type { DoctorSeams } from "./probes.ts";
import { openDiagnosticsWorkspace } from "./settings-board.ts";

/** Host tool registry is read at command time, after every extension registered. */
function liveToolNames(pi: ExtensionAPI): readonly string[] | undefined {
  try {
    return pi
      .getAllTools()
      .map((tool) => tool.name)
      .filter((name) => name !== "")
      .toSorted();
  } catch {
    return undefined;
  }
}

/**
 * Wire `/doctor` onto `pi`. `seamsFor` is the single injection seam — it
 * defaults to the real filesystem/core readers and is overridden in tests to
 * drive the report deterministically.
 */
export function registerDoctor(
  pi: ExtensionAPI,
  seamsFor: (cwd: string, toolNames?: readonly string[]) => DoctorSeams = realSeams,
): void {
  pi.registerCommand("doctor", {
    description:
      "Open Settings Diagnostics: read-only health facts for auth, runtime, workspace, and optional features",
    handler: (_args: string, ctx: ExtensionCommandContext): Promise<void> =>
      openDiagnosticsWorkspace(ctx, seamsFor, liveToolNames(pi)),
  });
}

export default function (pi: ExtensionAPI): void {
  registerDoctor(pi);
}

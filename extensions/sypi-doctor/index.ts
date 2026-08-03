/**
 * sypi-doctor — `/doctor`, a read-only health aggregator: one command that
 * surfaces failure classes which otherwise fail silent (auth/OAuth, background-LLM
 * reachability, rtk, MCP, profile/config, gate, scratch, codegraph).
 * Deterministic and read-only: never mutates, never calls an LLM.
 */
import {
  diagnosticsWorkspace,
  openDiagnosticsWorkspace,
  type ExtensionAPI,
  type ExtensionCommandContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import { realSeams } from "./collect.ts";
import { buildReport, type DoctorSeams, type Health } from "./probes.ts";
import { renderReport } from "./render.ts";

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
 * Wire `/doctor` onto SyPi. `seamsFor` is the single injection seam — it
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
    handler: (_args: string, ctx: ExtensionCommandContext): Promise<void> => {
      const toolNames = liveToolNames(pi);
      const readReport = () => buildReport(seamsFor(ctx.cwd, toolNames));
      return openDiagnosticsWorkspace(ctx, {
        readWorkspace: () => diagnosticsWorkspace(readReport()),
        showReport: async (): Promise<void> => {
          const report = readReport();
          ctx.ui.notify(renderReport(report), notifyLevel(report.overall));
        },
      });
    },
  });
}

function notifyLevel(overall: Health): "info" | "warning" | "error" {
  if (overall === "fail") return "error";
  if (overall === "warn") return "warning";
  return "info";
}

export default function (pi: ExtensionAPI): void {
  registerDoctor(pi);
}

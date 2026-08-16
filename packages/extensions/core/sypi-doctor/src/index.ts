/**
 * `/doctor` read-only health aggregator.
 *
 * It reports auth and OAuth state, background-model reachability, rtk, MCP,
 * profile configuration, the verification gate, scratch, and codegraph state.
 * Probes are deterministic. The command does not mutate or call an LLM.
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
function liveToolNames(api: ExtensionAPI): readonly string[] | undefined {
  try {
    return api
      .getAllTools()
      .map((tool) => tool.name)
      .filter((name) => name !== "")
      .toSorted();
  } catch {
    return undefined;
  }
}

/**
 * Register `/doctor` with SyPi. `seamsFor` defaults to real filesystem and core
 * readers and is replaced in tests to drive the report deterministically.
 */
export function registerDoctor(
  api: ExtensionAPI,
  seamsFor: (
    cwd: string,
    toolNames?: readonly string[],
    promptCacheAudit?: DoctorSeams["promptCacheAudit"],
  ) => DoctorSeams = realSeams,
): void {
  api.registerCommand("doctor", {
    description:
      "open settings diagnostics: read-only health facts for auth, runtime, workspace, and optional features",
    handler: (_args: string, ctx: ExtensionCommandContext): Promise<void> => {
      const toolNames = liveToolNames(api);
      const readReport = () =>
        buildReport(
          seamsFor(ctx.cwd, toolNames, ctx.getContextRuntimeSnapshot()?.promptCacheAudit),
        );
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

export default function (api: ExtensionAPI): void {
  registerDoctor(api);
}

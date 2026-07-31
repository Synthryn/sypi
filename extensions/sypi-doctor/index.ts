/**
 * sypi-doctor — `/doctor`, a read-only health aggregator: one command that
 * surfaces failure classes which otherwise fail silent (auth/OAuth, background-LLM
 * reachability, rtk, MCP, profile/config, gate, scratch, codegraph).
 * Deterministic and read-only: never mutates, never calls an LLM.
 */
import type { ExtensionAPI, ExtensionCommandContext } from "@synthryn/sypi-coding-agent";
import { realSeams } from "./collect.ts";
import { buildReport, type DoctorSeams, type Health } from "./probes.ts";
import { renderReport } from "./render.ts";

function notifyLevel(overall: Health): "info" | "warning" | "error" {
  if (overall === "fail") return "error";
  if (overall === "warn") return "warning";
  return "info";
}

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
      "Read-only health check: auth, background-LLM reachability, rtk, MCP, profiles, config, sandbox coverage, gate, scratch",
    handler: (_args: string, ctx: ExtensionCommandContext): Promise<void> => {
      const report = buildReport(seamsFor(ctx.cwd, liveToolNames(pi)));
      ctx.ui.notify(renderReport(report), notifyLevel(report.overall));
      return Promise.resolve();
    },
  });
}

export default function (pi: ExtensionAPI): void {
  registerDoctor(pi);
}

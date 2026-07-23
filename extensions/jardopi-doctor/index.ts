/**
 * jardopi-doctor — `/doctor`, a read-only health aggregator: one command that
 * surfaces the failure classes which otherwise fail silent on a box (auth/OAuth,
 * background-LLM reachability, rtk, MCP, profile/config health, gate, scratch,
 * codegraph). Deterministic, bounded, READ-ONLY — never mutates, never issues an
 * LLM call, so it costs zero standing tokens and only runs when invoked.
 *
 * L1: imports only jardopi-core. L2: registers no model-facing tool. L3: reads
 * `~/.pi` and the cwd's config; writes nowhere.
 */
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { realSeams } from "./collect.ts";
import { buildReport, type DoctorSeams, type Health } from "./probes.ts";
import { renderReport } from "./render.ts";

function notifyLevel(overall: Health): "info" | "warning" | "error" {
  if (overall === "fail") return "error";
  if (overall === "warn") return "warning";
  return "info";
}

/**
 * Wire `/doctor` onto `pi`. `seamsFor` is the single injection seam — it
 * defaults to the real filesystem/core readers and is overridden in tests to
 * drive the report deterministically.
 */
export function registerDoctor(
  pi: ExtensionAPI,
  seamsFor: (cwd: string) => DoctorSeams = realSeams,
): void {
  pi.registerCommand("doctor", {
    description:
      "Read-only health check: auth, background-LLM reachability, rtk, MCP, profiles, config, gate, scratch",
    handler: (_args: string, ctx: ExtensionCommandContext): Promise<void> => {
      const report = buildReport(seamsFor(ctx.cwd));
      ctx.ui.notify(renderReport(report), notifyLevel(report.overall));
      return Promise.resolve();
    },
  });
}

export default function (pi: ExtensionAPI): void {
  registerDoctor(pi);
}

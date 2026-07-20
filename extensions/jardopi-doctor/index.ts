/**
 * jardopi-doctor — `/doctor`, a read-only health aggregator (T-238).
 *
 * One command that surfaces the failure classes which otherwise fail silent on
 * a given box: provider auth reality + OAuth expiry (T-234), whether a cheap
 * background provider is reachable (T-198) and the recent failure ring when it
 * wasn't (T-203), the forced rtk proxy's missing-binary degradation (T-204),
 * MCP server reachability, profile/state parse health (the silent self-heal
 * fragility, T-202/T-161), active-profile config validation — bad values,
 * unknown keys, dangling resource references (T-278) — the discovered
 * verification gate (T-217), and scratch growth. All probes are deterministic,
 * bounded, and strictly READ-ONLY
 * — /doctor never mutates and never issues an LLM call, so it costs zero
 * standing tokens and only runs when invoked.
 *
 * L1: imports only jardopi-core. L2: registers no model-facing tool (a human
 * command adds nothing to the model's surface). L3: reads `~/.pi` and the cwd's
 * config; writes nowhere.
 */
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { realSeams } from "./collect.ts";
import { buildReport, type DoctorSeams, type Health } from "./probes.ts";
import { renderReport } from "./render.ts";

/** Notification severity for a rolled-up health. */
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

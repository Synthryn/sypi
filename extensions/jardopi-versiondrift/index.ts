/**
 * jardopi-versiondrift — make Pi host-version drift VISIBLE (T-235).
 *
 * Pi versions differ across machines, and a named import of an export a given Pi
 * lacks silently becomes `undefined` under jiti — a jardopi extension's call
 * then no-ops with no error. This extension probes the live `pi.*` surface the
 * jardopi extensions rely on, caches the probe per-machine under `~/.pi` (L3),
 * and on `session_start` surfaces a single-line banner when the running Pi
 * version or capability set has drifted from what this box last saw — loudest
 * (a `warning`) when an expected capability is absent. Deterministic, no LLM, no
 * per-turn cost, no tool on the model surface (L2); the standing cost is one
 * banner line only when something actually moved.
 *
 * `probe.ts` holds the reusable {@link HostProbe} contract; `drift.ts` the
 * decision + cache. T-236's identity self-test builds on the probe.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { runDrift } from "./drift.ts";

export default function (pi: ExtensionAPI): void {
  let ran = false;
  pi.on("session_start", async (_event, ctx): Promise<void> => {
    if (ran) return; // one Pi session fires session_start once; guard re-entry anyway
    ran = true;
    try {
      await runDrift(pi, ctx);
    } catch {
      // Best-effort: a drift check never interrupts session start.
    }
  });
}

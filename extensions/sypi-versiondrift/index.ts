/**
 * Makes Pi host-version drift VISIBLE. A named import of an export a given Pi
 * lacks silently becomes `undefined` under jiti, so probe the live `pi.*`
 * surface jardopi relies on, cache it per-machine under `~/.pi`, and on
 * `session_start` surface a single-line banner (`warning` when a capability
 * is absent) when it has drifted from what this box last saw.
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

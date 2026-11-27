// Surfaces that need a scripted runtime scenario rather than a scripted model: the client starts its
// own runtime with `--fixture-provider --fixture-scenario <name>` in a private home and one message is
// typed. `subagents`: three children in the tray (and one opened); `ask`: the question dock; `jobs`:
// background jobs in the tray (and one opened).
import { join } from "node:path";
import { capture } from "./lib.mjs";

export const scripts = {};

const SCENARIOS = {
  // Alt+O allows the waiting call once.
  subagents: [{ name: "tray", keys: ["hello\r", "\x1bo"], settle: 1.2 }],
  ask: [{ name: "dock", keys: ["hello\r"], settle: 3 }],
  jobs: [{ name: "tray", keys: ["hello\r", "\x1bo", "\x1bo"], settle: 1.2 }],
};

export async function fixtureSurfaces({ run, out, log }) {
  for (const [scenario, shots] of Object.entries(SCENARIOS)) {
    for (const { name, keys, settle } of shots) {
      for (const [cols, rows] of [
        [150, 44],
        [80, 36],
      ]) {
        const home = join(out, "fixture-homes", `${scenario}-${name}-${cols}`);
        log(
          capture(run, join(out, `${scenario}-${name}-${cols}.png`), {
            home,
            cols,
            rows,
            settle,
            keys,
            cellsOnly: true,
            args: ["--fixture-provider", "--fixture-scenario", scenario],
          }),
        );
      }
    }
  }
}

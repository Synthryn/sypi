// Surfaces that need a scripted runtime scenario rather than a scripted model: the client starts its
// own runtime with `--fixture-provider --fixture-scenario <name>` in a private home and one message is
// typed. `subagents`: three children in the tray (and one opened); `ask`: the question dock; `jobs`:
// background jobs in the tray (and one opened).
import { join } from "node:path";
import { capture } from "./lib.mjs";

export const scripts = {};

const WIDE = [
  [150, 44],
  [80, 36],
];
const SCENARIOS = {
  // Alt+O allows the waiting call once; Alt+A opens the live view of a subagent.
  subagents: [
    { name: "tray", keys: ["hello\r", "\x1bo"], settle: 1.2 },
    { name: "child", keys: ["hello\r", "\x1bo", "\x1ba"], settle: 1.2 },
  ],
  // The dock is also taken at 80x30, where the composer must give way to the question.
  ask: [{ name: "dock", keys: ["hello\r"], settle: 3, sizes: [...WIDE, [80, 30]] }],
  jobs: [
    { name: "tray", keys: ["hello\r", "\x1bo", "\x1bo"], settle: 1.2 },
    { name: "viewer", keys: ["hello\r", "\x1bo", "\x1bo", "/jobs\r"], settle: 1.2 },
  ],
  // Rows of buttons that must fit 80 columns: the profile editor and the settings page.
  profile: [{ name: "editor", keys: ["/profile\r"], settle: 3, sizes: [[80, 36]], plain: true }],
  settings: [
    { name: "page", keys: ["\x10", "Settings", "\r"], settle: 3, sizes: [[80, 36]], plain: true },
  ],
};

export async function fixtureSurfaces({ run, out, log }) {
  // SURFACES=ask,jobs limits the run to those scenarios (each capture takes about half a minute).
  const only = process.env.SURFACES?.split(",");
  for (const [scenario, shots] of Object.entries(SCENARIOS)) {
    if (only !== undefined && !only.includes(scenario)) continue;
    for (const { name, keys, settle, sizes = WIDE, plain = false } of shots) {
      for (const [cols, rows] of sizes) {
        const home = join(out, "fixture-homes", `${scenario}-${name}-${cols}`);
        log(
          capture(run, join(out, `${scenario}-${name}-${cols}x${rows}.png`), {
            home,
            cols,
            rows,
            settle,
            keys,
            cellsOnly: true,
            args: plain
              ? ["--fixture-provider"]
              : ["--fixture-provider", "--fixture-scenario", scenario],
          }),
        );
      }
    }
  }
}

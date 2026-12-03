import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { createToolSwitches } from "../../../../../apps/sypi/src/features/grants/tool-switches.ts";

/** Tool switches over real settings in a throwaway home. */
export function toolSwitches(overrides?: ReadonlyMap<string, unknown>) {
  const home = mkdtempSync(join(tmpdir(), "sypi-tools-"));
  const settings = new Settings({
    registry: SETTINGS,
    home,
    workspace: join(home, "work"),
    ...(overrides === undefined ? {} : { overrides }),
  });
  return { settings, tools: createToolSwitches(settings) };
}

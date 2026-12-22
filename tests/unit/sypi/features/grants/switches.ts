import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { createToolSwitches } from "../../../../../apps/sypi/src/features/grants/tool-switches.ts";

const homes: string[] = [];
afterAll(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** Tool switches over real settings in a throwaway home. */
export function toolSwitches(overrides?: ReadonlyMap<string, unknown>) {
  const home = mkdtempSync(join(tmpdir(), "sypi-tools-"));
  homes.push(home);
  const settings = new Settings({
    registry: SETTINGS,
    home,
    workspace: join(home, "work"),
    ...(overrides === undefined ? {} : { overrides }),
  });
  return { settings, tools: createToolSwitches(settings) };
}

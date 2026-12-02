import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import {
  subagentsShowElapsed,
  subagentsTickMs,
} from "../../../../apps/sypi/src/config/domains/subagents.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const LIB = new URL("../../../../scripts/qualify/lib.mjs", import.meta.url).href;

it("the settings a headless capture runs with are all valid and stop the timers that redraw", async () => {
  const { CAPTURE_SETTINGS } = (await import(LIB)) as { CAPTURE_SETTINGS: string };
  const root = mkdtempSync(join(tmpdir(), "sypi-capture-"));
  roots.push(root);
  const home = join(root, "home");
  mkdirSync(join(home, "config"), { recursive: true });
  mkdirSync(join(root, "work"), { recursive: true });
  writeFileSync(join(home, "config", "settings.toml"), CAPTURE_SETTINGS);
  const settings = new Settings({ registry: SETTINGS, home, workspace: join(root, "work") });
  expect(settings.problems).toEqual([]);
  expect(settings.get(subagentsShowElapsed)).toBe(false);
  expect(settings.get(subagentsTickMs)).toBe(60000);
  settings.close();
});

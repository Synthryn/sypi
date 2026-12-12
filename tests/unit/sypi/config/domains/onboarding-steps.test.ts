import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { onboardingConfig } from "../../../../../apps/sypi/src/config/domains/onboarding.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import type { SettingDefinition } from "../../../../../apps/sypi/src/config/registry.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const steps = SETTINGS.definitions.find(
  (d) => d.id === "onboarding.steps",
) as SettingDefinition<string>;

function open(saved: string) {
  const root = mkdtempSync(join(tmpdir(), "sypi-steps-"));
  roots.push(root);
  const global = join(root, "home", "config");
  mkdirSync(global, { recursive: true });
  mkdirSync(join(root, "work"), { recursive: true });
  writeFileSync(join(global, "a.toml"), saved);
  const settings = new Settings({
    registry: SETTINGS,
    home: join(root, "home"),
    workspace: join(root, "work"),
  });
  const files = () =>
    readdirSync(global)
      // a.toml is the person's own file; the store writes its own beside it.
      .filter((name) => name.endsWith(".toml") && name !== "a.toml")
      .map((name) => readFileSync(join(global, name), "utf8"))
      .join("\n");
  return { settings, files };
}

it("the permissions step is named permissions in the default and the format hint", () => {
  expect(steps.default).toMatch(/,permissions,/u);
  expect(`${steps.default} ${steps.description}`).not.toMatch(/\bgrants\b/u);
  expect(steps.parse("welcome,permissions")).toEqual({ value: "welcome,permissions" });
  const refused = steps.parse("welcome,grant");
  expect("error" in refused && refused.error).toMatch(/permissions/u);
  expect(refused).not.toHaveProperty("error", expect.stringMatching(/\bgrants\b/u));
});

it("a config saved with grants loads as permissions, runs that step, and is written back as permissions", () => {
  const { settings, files } = open('[onboarding]\nsteps = "welcome, grants,done"\n');
  const handle = settings.handle(steps);
  expect(handle.get()).toBe("welcome, permissions,done");
  // The flow still shows the permissions step for it, with that step's own text.
  const config = onboardingConfig((d) => settings.get(d));
  expect(config.steps).toEqual(["welcome", "grants", "done"]);
  expect(config.text["grantsTitle"]).toBe("Permissions");

  expect(handle.set("grants,done", "global")).toEqual({ ok: true });
  expect(handle.get()).toBe("permissions,done");
  expect(files()).toMatch(/steps = "permissions,done"/u);
  expect(files()).not.toMatch(/\bgrants\b/u);
  settings.close();
});

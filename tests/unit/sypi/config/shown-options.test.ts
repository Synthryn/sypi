import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { tourConfig } from "../../../../apps/sypi/src/config/domains/tour.ts";
import type { SettingDefinition } from "../../../../apps/sypi/src/config/registry.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";
import { shownText } from "../../../../apps/sypi/src/features/settings/model.ts";

/** An HTTP header name such as `X-API-Key`: it is typed literally, so its hyphens stay. */
const HEADER = /^[A-Z][A-Za-z]*(-[A-Za-z]+)+$/u;

it("every enum option reads as words: no underscore, no camelCase, header names kept", () => {
  const bad = SETTINGS.definitions.flatMap((d) =>
    d.type !== "enum"
      ? []
      : (d.options ?? []).flatMap((option) => {
          const shown = shownText(d, option);
          // An authored label may keep a brand's casing (OpenAI); a raw option may not.
          const camel = d.labels?.[option] === undefined && /[a-z][A-Z]/u.test(shown);
          const wrong = shown.includes("_") || camel || (HEADER.test(option) && shown !== option);
          return wrong ? [`${d.id}: ${option} -> ${shown}`] : [];
        }),
  );
  expect(bad).toEqual([]);
});

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("tour steps saved as sidebarLeft load and are written back as sidebar-left", () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-tour-"));
  roots.push(root);
  const global = join(root, "home", "config");
  mkdirSync(global, { recursive: true });
  mkdirSync(join(root, "work"), { recursive: true });
  writeFileSync(join(global, "a.toml"), '[tour]\nsteps = "welcome, sidebarLeft,sidebarRight"\n');
  const settings = new Settings({
    registry: SETTINGS,
    home: join(root, "home"),
    workspace: join(root, "work"),
  });
  const steps = SETTINGS.definitions.find(
    (d) => d.id === "tour.steps",
  ) as SettingDefinition<string>;
  expect(steps.default).toMatch(/,sidebar-left,sidebar-right,/u);
  expect(steps.default).not.toMatch(/[a-z][A-Z]/u);

  const handle = settings.handle(steps);
  expect(handle.get()).toBe("welcome, sidebar-left,sidebar-right");
  // Both spellings open the same callouts.
  expect(tourConfig((d) => settings.get(d)).steps).toEqual([
    "welcome",
    "sidebarLeft",
    "sidebarRight",
  ]);

  expect(handle.set("sidebarRight,composer", "global")).toEqual({ ok: true });
  const written = readdirSync(global)
    // a.toml is the person's own file; the store writes its own beside it.
    .filter((name) => name.endsWith(".toml") && name !== "a.toml")
    .map((name) => readFileSync(join(global, name), "utf8"))
    .join("\n");
  expect(written).toMatch(/steps = "sidebar-right,composer"/u);
  expect(written).not.toMatch(/sidebarRight/u);
  settings.close();
});

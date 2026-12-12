import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { profileEditorConfig } from "../../../../apps/sypi/src/config/domains/profile-editor.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";
import type { SettingDefinition } from "../../../../apps/sypi/src/config/registry.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const rows = SETTINGS.definitions.find(
  (d) => d.id === "profileEditor.rows",
) as SettingDefinition<string>;

function open(saved?: string) {
  const root = mkdtempSync(join(tmpdir(), "sypi-rows-"));
  roots.push(root);
  const global = join(root, "home", "config");
  mkdirSync(global, { recursive: true });
  mkdirSync(join(root, "work"), { recursive: true });
  if (saved !== undefined) writeFileSync(join(global, "a.toml"), saved);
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

it("the Permissions row is named permissions in the default and the format hint", () => {
  expect(rows.default).toMatch(/,permissions,/u);
  expect(`${String(rows.default)} ${rows.description}`).not.toMatch(/\bgrants\b/u);
  expect(rows.parse("name,permissions")).toEqual({ value: "name,permissions" });
  const refused = rows.parse("name,grant");
  expect("error" in refused && refused.error).toMatch(/permissions/u);
  expect(refused).not.toHaveProperty("error", expect.stringMatching(/\bgrants\b/u));
});

it("a config saved with grants loads as permissions and is written back as permissions", () => {
  const { settings, files } = open('[profileEditor]\nrows = "name, grants,transfer"\n');
  const handle = settings.handle(rows);
  expect(handle.get()).toBe("name, permissions,transfer");
  expect(profileEditorConfig((d) => settings.get(d)).rows).toEqual([
    "name",
    "permissions",
    "transfer",
  ]);

  expect(handle.set("grants,name", "global")).toEqual({ ok: true });
  expect(handle.get()).toBe("permissions,name");
  expect(files()).toMatch(/rows = "permissions,name"/u);
  expect(files()).not.toMatch(/\bgrants\b/u);
  settings.close();
});

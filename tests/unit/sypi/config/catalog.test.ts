import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { settingRefusal } from "../../../../packages/protocol/src/setting-protection.ts";
import { settingCatalog } from "../../../../apps/sypi/src/config/catalog.ts";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { createRegistry, intSetting } from "../../../../apps/sypi/src/config/registry.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

function open(registry = SETTINGS) {
  root = mkdtempSync(join(tmpdir(), "sypi-catalog-"));
  const home = join(root, "home");
  mkdirSync(join(home, "config"), { recursive: true });
  return new Settings({ registry, home });
}

it("lists a setting registered later, with its range and live value, without any catalog code", () => {
  const added = intSetting({
    id: "later.knob",
    default: 3,
    min: 1,
    max: 8,
    description: "A knob added after the catalog existed.",
    ui: { tab: "Interface", group: "Later", label: "Knob" },
  });
  const registry = createRegistry([...SETTINGS.definitions, added]);
  const settings = open(registry);
  settings.set(added, 5);
  expect(settingCatalog(registry, settings).find((entry) => entry.id === "later.knob")).toEqual({
    id: "later.knob",
    type: "integer",
    description: "A knob added after the catalog existed.",
    sensitive: false,
    value: "5",
    min: 1,
    max: 8,
    live: true,
    global: true,
  });
});

it("describes every registered setting once", () => {
  const catalog = settingCatalog(SETTINGS, open());
  expect(catalog.map((entry) => entry.id)).toEqual(SETTINGS.definitions.map((d) => d.id));
});

it("gives no value, and a refusal, for every sensitive or protected setting, so none can become writable", () => {
  const catalog = settingCatalog(SETTINGS, open());
  const refused = SETTINGS.definitions.filter(
    (definition) => settingRefusal(definition.id, definition.sensitive) !== undefined,
  );
  expect(refused.length).toBeGreaterThan(0);
  for (const definition of SETTINGS.definitions.filter((d) => d.sensitive))
    expect(refused, definition.id).toContain(definition);
  for (const definition of refused)
    expect(
      catalog.find((entry) => entry.id === definition.id)?.value,
      definition.id,
    ).toBeUndefined();
});

it("keeps every authority-widening setting out of an agent's reach", () => {
  for (const id of [
    "addresses.modelWrites",
    "addresses.settingsWrites",
    "approvals.unattendedMinutes",
    "runtime.allowFiles",
    "runtime.allowFileWrites",
    "runtime.allowCommands",
    "runtime.commandApproval",
  ]) {
    const definition = SETTINGS.get(id);
    expect(definition, id).toBeDefined();
    expect(settingRefusal(id, definition?.sensitive === true), id).toBeDefined();
  }
});

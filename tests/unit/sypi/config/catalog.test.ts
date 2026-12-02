import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  MAX_CATALOG_TEXT,
  settingRefusal,
} from "../../../../packages/protocol/src/setting-protection.ts";
import { MAX_CONTROL_FRAME_BYTES } from "../../../../packages/protocol/src/session-contract.ts";
import { catalogSettings } from "../../../../packages/runtime/src/addresses/setting-catalog.ts";
import { CATALOG_BUDGET_BYTES, settingCatalog } from "../../../../apps/sypi/src/config/catalog.ts";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import {
  createRegistry,
  intSetting,
  textSetting,
} from "../../../../apps/sypi/src/config/registry.ts";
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

it("leaves out a value too long to send and cuts a long description, so the push stays small", () => {
  const long = textSetting({
    id: "later.long",
    default: "x".repeat(MAX_CATALOG_TEXT + 1),
    description: "d".repeat(MAX_CATALOG_TEXT + 50),
    ui: { tab: "Interface", group: "Later", label: "Long" },
  });
  const registry = createRegistry([...SETTINGS.definitions, long]);
  const entry = settingCatalog(registry, open(registry)).find((row) => row.id === "later.long");
  expect(entry?.value).toBeUndefined();
  expect(entry?.valueOmitted).toBe(true);
  expect(entry?.description).toHaveLength(MAX_CATALOG_TEXT);
});

it("stops listing before the push could overflow the control frame", () => {
  const many = Array.from({ length: 3000 }, (_, i) =>
    textSetting({
      id: `bulk.s${i}`,
      default: "v".repeat(2000),
      description: "d".repeat(2000),
      ui: { tab: "Interface", group: "Bulk", label: `S${i}` },
    }),
  );
  const registry = createRegistry([...SETTINGS.definitions, ...many]);
  const catalog = settingCatalog(registry, open(registry));
  expect(catalog.length).toBeLessThan(registry.definitions.length);
  expect(Buffer.byteLength(JSON.stringify(catalog))).toBeLessThanOrEqual(CATALOG_BUDGET_BYTES);
  expect(CATALOG_BUDGET_BYTES).toBeLessThan(MAX_CONTROL_FRAME_BYTES);
});

it("lists the whole real registry", () => {
  expect(settingCatalog(SETTINGS, open())).toHaveLength(SETTINGS.definitions.length);
});

it("keeps the settings that bound the approval card, and every path setting, out of an agent's reach", () => {
  for (const id of [
    "ask.settingGuardMillis",
    "addresses.settingApprovalSeconds",
    "addresses.settingMaxValueChars",
    "jobs.stopWithRun",
    "handoff.directory",
    "handoff.saveToDisk",
    "theme.directory",
    "hero.file",
    "composer.skillRoots",
    "runtime.commandTimeoutSeconds",
    "runtime.backgroundCommands",
  ]) {
    const definition = SETTINGS.get(id);
    expect(definition, id).toBeDefined();
    expect(settingRefusal(id, definition?.sensitive === true), id).toBeDefined();
  }
});

const names = (n: number) => Array.from({ length: n }, (_, i) => `V${i}`).join(",");

it("refuses a list of inherited variables longer than the runtime takes", () => {
  const pass = SETTINGS.get("runtime.commandEnvPass");
  expect(pass?.parse(names(64))).toMatchObject({ value: names(64) });
  expect(pass?.parse(names(65))).toHaveProperty("error");
});

it("reaches the agent whole, in the runtime's reading, with a very long setting in it", () => {
  const long = textSetting({
    id: "later.longText",
    default: "x".repeat(20_000),
    description: "d".repeat(20_000),
    ui: { tab: "Interface", group: "Later", label: "Long" },
  });
  const registry = createRegistry([...SETTINGS.definitions, long]);
  const rows = catalogSettings(settingCatalog(registry, open(registry)));
  expect(rows).toHaveLength(registry.definitions.length);
  expect(rows?.find((row) => row.key === "later.longText")?.value).toBe("(too long to show)");
});

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePluginSettings } from "../../../../packages/protocol/src/schemas/plugin-settings.ts";
import { afterEach, expect, it } from "vitest";
import {
  MAX_CATALOG_TEXT,
  settingRefusal,
} from "../../../../packages/protocol/src/setting-protection.ts";
import { MAX_CONTROL_FRAME_BYTES } from "../../../../packages/protocol/src/session-contract.ts";
import { catalogSettings } from "../../../../packages/runtime/src/addresses/setting-catalog.ts";
import {
  CATALOG_BUDGET_BYTES,
  catalogRevision,
  pluginCatalog,
  settingCatalog,
  toWire,
  withinBudget,
} from "../../../../apps/sypi/src/config/catalog.ts";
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
    default: "3",
    source: "live",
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
  const sensitive = SETTINGS.definitions.filter((d) => d.sensitive);
  expect(sensitive.length).toBeGreaterThan(0);
  for (const definition of sensitive) expect(refused, definition.id).toContain(definition);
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
  expect(Buffer.byteLength(JSON.stringify(catalog.map(toWire)))).toBeLessThanOrEqual(
    CATALOG_BUDGET_BYTES,
  );
  expect(CATALOG_BUDGET_BYTES).toBeLessThan(MAX_CONTROL_FRAME_BYTES);
});

it("meters the catalog as pushed, so fields the wire leaves out do not crowd settings off it", () => {
  const entries = Array.from({ length: 4000 }, (_, i) => ({
    id: `e.s${i}`,
    type: "string" as const,
    description: "d".repeat(100),
    sensitive: false,
    value: "v",
    live: true,
    global: true,
  }));
  const pushed = entries.map(({ sensitive: _s, live: _l, global: _g, ...rest }) => rest);
  expect(Buffer.byteLength(JSON.stringify(entries))).toBeGreaterThan(CATALOG_BUDGET_BYTES);
  expect(Buffer.byteLength(JSON.stringify(pushed))).toBeLessThan(CATALOG_BUDGET_BYTES);
  expect(withinBudget(entries)).toEqual(entries);
});

it("keeps the settings that bound the approval card, and every path setting, out of an agent's reach", () => {
  for (const id of [
    "ask.settingGuardMillis",
    "ask.permissionGuardMillis",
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
  const entries = settingCatalog(registry, open(registry));
  const rows = catalogSettings({
    revision: "r",
    entries: entries.map(toWire),
  })?.rows;
  expect(rows).toHaveLength(registry.definitions.length);
  expect(rows?.find((row) => row.key === "later.longText")?.value).toBe("(too long to show)");
});

it("sends the whole real catalog in a fraction of its full size, and the runtime reads it back unchanged", () => {
  const entries = settingCatalog(SETTINGS, open());
  const wire = entries.map(toWire);
  expect(JSON.stringify(wire).length).toBeLessThan(JSON.stringify(entries).length);
  const rows = catalogSettings({ revision: "r", entries: wire })?.rows ?? [];
  // What the wire leaves out is implied: no source is the default layer, no default is the value.
  expect(rows.map((row) => row.catalog)).toEqual(
    entries.map((entry) => ({
      ...entry,
      source: entry.source ?? "default",
      ...(entry.default !== undefined ||
      (entry.source ?? "default") !== "default" ||
      entry.value === undefined
        ? {}
        : { default: entry.value }),
    })),
  );
});

it("names the static catalog alone: a value change keeps the revision, a description change does not", () => {
  const entries = settingCatalog(SETTINGS, open());
  const first = entries[0];
  if (first === undefined) throw new Error("no settings");
  expect(catalogRevision([{ ...first, value: "changed" }, ...entries.slice(1)])).toBe(
    catalogRevision(entries),
  );
  expect(catalogRevision([{ ...first, description: "other" }, ...entries.slice(1)])).not.toBe(
    catalogRevision(entries),
  );
});

const pack = {
  packageId: "notes",
  name: "Notes",
  saved: { limit: 7 },
  fields: [
    {
      id: "limit",
      kind: "integer",
      label: "Limit",
      min: 1,
      max: 9,
      sensitive: false,
    },
    {
      id: "mode",
      kind: "choice",
      label: "Mode",
      choices: ["a", "b"],
      default: "a",
    },
    { id: "baseUrl", kind: "url", label: "Address", sensitive: false },
  ],
} as const;

it("lists package settings hidden unless the manifest says otherwise, and offers no change", () => {
  const [limit, mode, address] = pluginCatalog([pack]);
  expect(limit).toMatchObject({
    id: "plugins.notes.limit",
    type: "integer",
    value: "7",
    sensitive: false,
    min: 1,
    max: 9,
    live: false,
    global: false,
  });
  expect(mode).toMatchObject({
    id: "plugins.notes.mode",
    type: "enum",
    sensitive: true,
    options: ["a", "b"],
  });
  expect(mode?.value).toBeUndefined();
  for (const entry of [limit, mode, address]) {
    expect(entry?.live).toBe(false);
    expect(entry?.global).toBe(false);
  }
  expect(settingRefusal("plugins.notes.mode", true)).toBeDefined();
  expect(settingRefusal("plugins.notes.baseUrl", false)).toBeDefined();
});

it("leaves out a package value too long to send, as it does for a registry setting", () => {
  const [long] = pluginCatalog([
    {
      packageId: "notes",
      name: "Notes",
      saved: { text: "x".repeat(MAX_CATALOG_TEXT + 1) },
      fields: [{ id: "text", kind: "text", label: "Text", sensitive: false }],
    },
  ]);
  expect(long?.value).toBeUndefined();
  expect(long?.valueOmitted).toBe(true);
});

it("holds package entries to the same byte budget as the registry's", () => {
  const entries = pluginCatalog([
    {
      packageId: "bulk",
      name: "Bulk",
      saved: {},
      fields: Array.from({ length: 32 }, (_, i) => ({
        id: `f${i}`,
        kind: "text" as const,
        label: "L",
        sensitive: false,
      })),
    },
  ]).map((entry) => ({
    ...entry,
    description: "d".repeat(MAX_CATALOG_TEXT),
    value: "v".repeat(MAX_CATALOG_TEXT),
  }));
  const many = Array.from({ length: 400 }, () => entries)
    .flat()
    .map((e, i) => ({ ...e, id: `${e.id}.${i}` }));
  const fitted = withinBudget(many);
  expect(fitted.length).toBeLessThan(many.length);
  expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(CATALOG_BUDGET_BYTES);
});

it("reads a manifest's sensitive mark on a package setting, and refuses one that is not a boolean", () => {
  const field = { id: "limit", kind: "boolean", label: "Limit" };
  expect(parsePluginSettings([{ ...field, sensitive: false }])?.[0]?.sensitive).toBe(false);
  expect(parsePluginSettings([field])?.[0]?.sensitive).toBeUndefined();
  expect(parsePluginSettings([{ ...field, sensitive: "no" }])).toBeUndefined();
});

it("the command tool's programs may be named by a Windows path, never by a relative one", () => {
  const programs = SETTINGS.get("runtime.allowCommands");
  const windows = "/bin/sh,C:\\Program Files\\nodejs\\node.exe,D:/tools/rg.exe";
  expect(programs?.parse(windows)).toEqual({ value: windows });
  for (const relative of ["node", "C:node.exe", "/bin/sh,node"])
    expect(programs?.parse(relative)).toHaveProperty("error");
});

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { configFrom } from "../../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import type { SettingDefinition } from "../../../../../apps/sypi/src/config/registry.ts";
import {
  editTextOf,
  parseText,
  show,
  shownText,
  stepValue,
  tabsOf,
  visibleSettings,
} from "../../../../../apps/sypi/src/features/settings/model.ts";

const definition = (id: string): SettingDefinition => {
  const found = SETTINGS.get(id);
  if (found === undefined) throw new Error(id);
  return found;
};

/** A valid value different from the default, or `undefined` when none is known. */
function another(d: SettingDefinition): unknown {
  if (d.id === "redaction.patterns") return ["x"];
  if (d.type === "boolean") return !d.default;
  if (d.type === "enum") return d.options?.find((o) => o !== d.default);
  if (d.type === "integer") return stepValue(d, d.default, d.default === d.max ? -1 : 1);
  if (d.type === "string") {
    return [`${String(d.default)}x`, "x", "ctrl+z", "#abcdef"].find(
      (candidate) => candidate !== d.default && !("error" in d.parse(candidate)),
    );
  }
  return undefined;
}

describe("settings model", () => {
  it("round-trips structured values as TOML and reports TOML and schema errors", () => {
    const patterns = definition("redaction.patterns");
    const text = editTextOf(patterns, ["a", "b"]);
    expect(parseText(patterns, text)).toEqual({ value: ["a", "b"] });
    expect(parseText(patterns, "value = [")).toMatchObject({
      error: expect.stringContaining("line 1"),
    });
    expect(parseText(patterns, "other = 1")).toMatchObject({ error: "write it as value = ..." });
    expect(parseText(patterns, "value = 3")).toHaveProperty("error");
  });

  it("steps booleans, enums and bounded integers", () => {
    expect(stepValue(definition("palette.sessions"), true, 1)).toBe(false);
    expect(stepValue(definition("layout.density"), "comfortable", 1)).toBe("compact");
    const max = definition("palette.maxResults");
    expect(stepValue(max, 500, 1)).toBe(500);
    expect(stepValue(max, 1, -1)).toBe(1);
    expect(stepValue(definition("palette.title"), "x", 1)).toBeUndefined();
  });

  it("shows enum options by a readable label, never the raw id", () => {
    const approval = definition("runtime.commandApproval");
    expect(approval.options?.map((o) => shownText(approval, o))).toEqual([
      "Always ask",
      "Auto-approve",
      "Approve all",
    ]);
    expect(shownText(definition("hero.easing"), "ease-in-out")).toBe("Ease in out");
    expect(shownText(definition("destinations.defaultMethod"), "PATCH")).toBe("PATCH");
    expect(shownText(definition("palette.title"), "x")).toBe("x");
  });
});

/** Settings that only act while a switch is on; each is checked with its switch turned on. */
const GATED: Readonly<Record<string, string>> = {
  "models.cacheWarmingStrategy": "models.cacheWarming",
  "models.cacheWarmingCompactPercent": "models.cacheWarming",
  "models.cacheWarmingCompactTokens": "models.cacheWarming",
  "models.cacheWarmingMaxIdleMinutes": "models.cacheWarming",
};

/** Settings per test: each costs two file writes and a reload, and there are thousands. */
const SLICE = 100;
const SLICES = Array.from(
  { length: Math.ceil(SETTINGS.definitions.length / SLICE) },
  (_, at) => at * SLICE,
);

describe("config hot reload", () => {
  it.each(SLICES)(
    "shows the hot settings from %i in the live config and holds back the rest",
    (from) => {
      const home = mkdtempSync(join(tmpdir(), "sypi-hot-"));
      mkdirSync(join(home, "config"));
      const settings = new Settings({ registry: SETTINGS, home });
      const base = JSON.stringify(configFrom(settings, home));
      const unreflected: string[] = [];
      const leaked: string[] = [];
      const refused: string[] = [];
      for (const d of SETTINGS.definitions.slice(from, from + SLICE)) {
        const value = another(d);
        if (value === undefined) continue;
        const gate = GATED[d.id];
        if (gate !== undefined) settings.set(definition(gate), true, "global");
        const before = gate === undefined ? base : JSON.stringify(configFrom(settings, home));
        const written = settings.set(d, value, d.scopes.includes("global") ? "global" : "live");
        if (!written.ok) refused.push(written.message);
        const changed = JSON.stringify(configFrom(settings, home)) !== before;
        if (d.hot && !changed) unreflected.push(d.id);
        if (!d.hot && changed) leaked.push(d.id);
        settings.reset(d, d.scopes.includes("global") ? "global" : "live");
        if (gate !== undefined) settings.reset(definition(gate), "global");
      }
      rmSync(home, { recursive: true });
      expect(refused).toEqual([]);
      expect(unreflected).toEqual([]);
      expect(leaked).toEqual([]);
    },
  );

  it("has no two tabs that differ only in spelling", () => {
    const spellings = tabsOf(SETTINGS.definitions).map((tab) =>
      tab.toLowerCase().replaceAll("our", "or"),
    );
    expect(spellings).toEqual([...new Set(spellings)]);
  });
});

describe("show of a table of words", () => {
  it("reads a tier per model as name and tier pairs", () => {
    expect(show({ "opus-five": "fast", "gpt-five": "flex" })).toBe("opus-five fast, gpt-five flex");
  });
});

const facts = (platform: string, graphics: boolean, preset = "default") => ({
  platform,
  graphics,
  get: (id: string) => (id === "keys.preset" ? preset : undefined),
});
const listed = (f: ReturnType<typeof facts>, tab: string) =>
  visibleSettings(SETTINGS.definitions, "", tab, f).map((d) => d.id);

describe("rows that do not apply", () => {
  it("hides vim rows outside the vim preset, image sizing without graphics and the macOS sandbox elsewhere", () => {
    const keys = definition("keys.vimStartMode");
    const images = definition("images.maxColumns");
    const mmdc = definition("diagrams.mmdcSandbox");
    expect(listed(facts("darwin", true), keys.ui.tab)).not.toContain(keys.id);
    expect(listed(facts("darwin", true, "vim"), keys.ui.tab)).toContain(keys.id);
    expect(listed(facts("darwin", true), images.ui.tab)).toContain(images.id);
    expect(listed(facts("darwin", false), images.ui.tab)).not.toContain(images.id);
    expect(listed(facts("darwin", true), mmdc.ui.tab)).toContain(mmdc.id);
    expect(listed(facts("linux", true), mmdc.ui.tab)).not.toContain(mmdc.id);
  });

  it("a search still finds a hidden row", () => {
    const hidden = visibleSettings(
      SETTINGS.definitions,
      "vim start",
      "Keys",
      facts("darwin", true),
    );
    expect(hidden.map((d) => d.id)).toContain("keys.vimStartMode");
  });
});

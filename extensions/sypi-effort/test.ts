import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SelectItem, SelectListTheme } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import { sypiHome } from "../../packages/coding-agent/src/core/paths.ts";
import { writeProfile } from "../../core/profile.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import effortExtension, {
  buildEffortMenu,
  createEffortPicker,
  effortFor,
  LEVEL_DESCRIPTIONS,
  migrateFromModelsJson,
  readStoredEffort,
  supportedLevels,
  THINKING_LEVELS,
  updateEffort,
} from "./index.ts";

/** Identity SelectListTheme so the picker builds without an initialized theme. */
const FAKE_THEME: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

interface Probe {
  /** Levels passed to pi.setThinkingLevel, in order. */
  applied: string[];
  /** Change what pi.getThinkingLevel reports. */
  setCurrent(level: string): void;
}

/**
 * Load the extension against a pi whose thinking-level methods are observable:
 * `applied` records every setThinkingLevel call, `setCurrent` drives
 * getThinkingLevel. One cast is the seam between the fake pi and this override.
 */
async function loadEffort(h: Harness, current = "off"): Promise<Probe> {
  const applied: string[] = [];
  let currentLevel = current;
  const pi = h.pi;
  const seam = pi as unknown as {
    setThinkingLevel: (level: string) => void;
    getThinkingLevel: () => string;
  };
  seam.setThinkingLevel = (level): void => {
    applied.push(level);
  };
  seam.getThinkingLevel = (): string => currentLevel;
  await effortExtension(pi);
  return {
    applied,
    setCurrent: (level): void => {
      currentLevel = level;
    },
  };
}

/** Write a legacy sypi-models `models.json` into the harness's temp home. */
function writeModelsJson(value: unknown): void {
  writeFileSync(join(sypiHome(), "models.json"), `${JSON.stringify(value, null, 2)}\n`);
}

/** Read the getArgumentCompletions the extension registered (untyped on the harness). */
function completionsOf(
  h: Harness,
): ((prefix: string) => Array<{ value: string }> | null) | undefined {
  const cmd = h.commands.get("effort");
  return (
    cmd as unknown as { getArgumentCompletions?: (p: string) => Array<{ value: string }> | null }
  ).getArgumentCompletions;
}

describe("sypi-effort", () => {
  it("clamps supported levels: all when unknown, off-only for non-reasoning, drops null-mapped", () => {
    expect(supportedLevels(undefined)).toEqual([...THINKING_LEVELS]);
    expect(supportedLevels({ reasoning: false })).toEqual(["off"]);
    expect(supportedLevels({ reasoning: true })).toEqual([...THINKING_LEVELS]);
    expect(
      supportedLevels({
        reasoning: true,
        thinkingLevelMap: { minimal: null, xhigh: null, max: null },
      }),
    ).toEqual(["off", "low", "medium", "high"]);
  });

  it("builds picker rows, marks the profile default and points activeIndex at the current level", () => {
    const menu = buildEffortMenu("high", "medium", THINKING_LEVELS);

    expect(menu.items).toHaveLength(THINKING_LEVELS.length);
    expect(menu.activeIndex).toBe(THINKING_LEVELS.indexOf("high"));
    expect(menu.items.find((item) => item.value === "medium")?.label).toBe("medium (default)");

    const high = menu.items.find((item) => item.value === "high");
    expect(high?.label).toBe("high");
    expect(high?.description).toBe(LEVEL_DESCRIPTIONS.high);
  });

  it("marks no default when the profile has none saved", () => {
    const menu = buildEffortMenu("off", undefined, THINKING_LEVELS);
    expect(menu.default).toBeUndefined();
    expect(menu.items.every((item) => !item.label.includes("(default)"))).toBe(true);
  });

  it("factory preselects the current level and resolves on select / undefined on cancel", () => {
    const menu = buildEffortMenu("high", "medium", THINKING_LEVELS);

    let resolved: string | undefined = "sentinel";
    const list = createEffortPicker(menu.items, menu.activeIndex, FAKE_THEME, (value) => {
      resolved = value;
    });

    expect(list.getSelectedItem()?.value).toBe("high");

    const pick: SelectItem = { value: "low", label: "low" };
    list.onSelect?.(pick);
    expect(resolved).toBe("low");

    resolved = "sentinel";
    list.onCancel?.();
    expect(resolved).toBeUndefined();
  });

  it("applies and persists a level via the arg fast-path", async () => {
    const h = createHarness();
    const probe = await loadEffort(h);

    await h.runCommand("effort", "high");

    expect(probe.applied).toContain("high");
    expect(readStoredEffort("personal")).toBe("high");
    expect(h.notifications.at(-1)).toEqual({
      message: "effort: high (saved to profile personal)",
      level: "info",
    });
  });

  it("rejects an invalid level and persists nothing", async () => {
    const h = createHarness();
    await loadEffort(h);

    await h.runCommand("effort", "bogus");

    const last = h.notifications.at(-1);
    expect(last?.level).toBe("error");
    expect(last?.message).toContain("bogus");
    expect(readStoredEffort("personal")).toBeUndefined();
  });

  it("re-applies the stored level on session_start and model_select", async () => {
    const h = createHarness();
    const probe = await loadEffort(h);

    // Nothing stored yet → nothing applied.
    await h.emit("session_start", {});
    expect(probe.applied).toEqual([]);

    updateEffort("personal", "xhigh");
    await h.emit("session_start", {});
    expect(probe.applied).toEqual(["xhigh"]);

    probe.applied.length = 0;
    await h.emit("model_select", {});
    expect(probe.applied).toEqual(["xhigh"]);
  });

  it("falls back to the profile JSON's effort field when effort.json has no entry", async () => {
    const h = createHarness();
    const probe = await loadEffort(h);
    writeProfile({ name: "personal", effort: "high" });

    await h.emit("session_start", {});
    expect(probe.applied).toEqual(["high"]); // declared default applies
    expect(effortFor("personal")).toBe("high");

    // A live /effort choice (effort.json) wins over the declared default.
    updateEffort("personal", "low");
    expect(effortFor("personal")).toBe("low");

    // An invalid declared level is ignored.
    writeProfile({ name: "work", effort: "bogus" });
    expect(effortFor("work")).toBeUndefined();
  });

  it("uses a project effort layer only after project trust", async () => {
    const h = createHarness();
    writeProfile({ name: "personal", effort: "low" });
    const overrideDir = join(h.cwd, ".sypi");
    mkdirSync(overrideDir, { recursive: true });
    writeFileSync(join(overrideDir, "profile.json"), JSON.stringify({ effort: "high" }));
    const probe = await loadEffort(h);

    h.projectTrusted = false;
    await h.emit("session_start", {});
    expect(probe.applied).toEqual(["low"]);
    expect(effortFor("personal", h.cwd, false)).toBe("low");

    probe.applied.length = 0;
    h.projectTrusted = true;
    await h.emit("model_select", {});
    expect(probe.applied).toEqual(["high"]);
    expect(effortFor("personal", h.cwd, true)).toBe("high");
  });

  it("migrates per-profile effort from legacy models.json, once and non-destructively", () => {
    createHarness();
    writeModelsJson({
      work: { effort: "xhigh", favorites: [], allow: {} },
      personal: { favorites: [], allow: {} },
      broken: { effort: "nonsense" },
    });

    migrateFromModelsJson();

    expect(readStoredEffort("work")).toBe("xhigh");
    expect(readStoredEffort("personal")).toBeUndefined();
    expect(readStoredEffort("broken")).toBeUndefined();

    // Idempotent + non-destructive: a later manual change survives a second run.
    updateEffort("work", "low");
    migrateFromModelsJson();
    expect(readStoredEffort("work")).toBe("low");
  });

  it("runs the migration on first load", async () => {
    const h = createHarness();
    writeModelsJson({ work: { effort: "medium", favorites: [], allow: {} } });

    await loadEffort(h);

    expect(readStoredEffort("work")).toBe("medium");
  });

  it("offers level completions filtered by prefix", async () => {
    const h = createHarness();
    await loadEffort(h);
    const complete = completionsOf(h);

    expect(complete?.("m")?.map((c) => c.value)).toEqual(["minimal", "medium", "max"]);
    expect(complete?.("x")?.map((c) => c.value)).toEqual(["xhigh"]);
    expect(complete?.("zzz")).toBeNull();
  });

  it("warns instead of opening the picker when there is no interactive UI", async () => {
    const h = createHarness();
    h.hasUI = false;
    await loadEffort(h);

    await h.runCommand("effort", "");

    const last = h.notifications.at(-1);
    expect(last?.level).toBe("warning");
    expect(last?.message).toContain("interactive UI");
  });

  it("persists nothing when the picker is cancelled", async () => {
    const h = createHarness();
    const probe = await loadEffort(h);
    const before = h.notifications.length;

    // Harness ctx.ui.custom resolves undefined → cancel path.
    await h.runCommand("effort", "");

    expect(probe.applied).toEqual([]);
    expect(readStoredEffort("personal")).toBeUndefined();
    expect(h.notifications.length).toBe(before);
  });
});

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Component, SelectListTheme, TUI } from "@synthryn/sypi-tui";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EffortPreferences, migrateEffortFromModels, THINKING_LEVELS } from "../src/core/effort.ts";
import {
  buildEffortMenu,
  createEffortPicker,
  effortArgumentCompletions,
  LEVEL_DESCRIPTIONS,
  runBuiltinEffort,
  supportedLevels,
  type BuiltinEffortHost,
} from "../src/core/effort-command.ts";
import type { OverlayFactory, OverlayHost } from "../src/core/tui/overlay.ts";

/** Identity SelectListTheme so the picker builds without an initialized theme. */
const FAKE_THEME: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

let root: string;
let agentDir: string;
let cwd: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sypi-effort-command-"));
  agentDir = join(root, "state");
  cwd = join(root, "project");
  mkdirSync(join(agentDir, "profiles"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function preferences(projectTrusted = false): EffortPreferences {
  return new EffortPreferences({ cwd, agentDir, projectTrusted });
}

/** An overlay whose `custom` factory runs and resolves via its `done`. */
function overlayResolving(value: string | undefined): OverlayHost {
  return {
    custom: <T>(factory: OverlayFactory<T>): Promise<T> =>
      new Promise<T>((resolve) => {
        const done = (result: T): void => resolve(result);
        void factory(
          { requestRender: (): void => {} } as unknown as TUI,
          {} as never,
          {} as never,
          done,
        );
        // Simulate the picker resolving after the board mounts.
        done(value as T);
      }),
  };
}

function overlayDriving(drive: (component: Component) => void): OverlayHost {
  const identityTheme = {
    fg: (_color: string, text: string): string => text,
    bg: (_color: string, text: string): string => text,
    bold: (text: string): string => text,
  };
  return {
    custom: <T>(factory: OverlayFactory<T>): Promise<T> =>
      new Promise<T>((resolve) => {
        void Promise.resolve(
          factory(
            { requestRender: (): void => {} } as unknown as TUI,
            identityTheme as never,
            {} as never,
            resolve,
          ),
        ).then(drive);
      }),
  };
}

interface HostState {
  readonly applied: string[];
  readonly notifications: Array<{ message: string; level: string }>;
}

function host(
  state: HostState,
  preference: EffortPreferences,
  overrides: Partial<BuiltinEffortHost> = {},
): BuiltinEffortHost {
  return {
    hasUI: true,
    overlay: overlayResolving(undefined),
    notify: (message, level) => {
      state.notifications.push({ message, level });
    },
    getCurrentLevel: () => "off",
    getDefaultLevel: () => undefined,
    getModel: () => undefined,
    getProfileName: () => "personal",
    setPreferredLevel: (level) => {
      // Mirrors the session wiring: an explicit choice is applied and saved.
      state.applied.push(level);
      preference.write(level);
    },
    getListTheme: () => FAKE_THEME,
    ...overrides,
  };
}

describe("effort picker helpers", () => {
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
    const picker = createEffortPicker(menu.items, menu.activeIndex, FAKE_THEME, (value) => {
      resolved = value;
    });

    expect(picker.getSelection()?.value).toBe("high");

    picker.handleInput("\r");
    expect(resolved).toBe("high");

    resolved = "sentinel";
    const cancelled = createEffortPicker(menu.items, menu.activeIndex, FAKE_THEME, (value) => {
      resolved = value;
    });
    cancelled.handleInput("\x1b");
    expect(resolved).toBeUndefined();
  });

  it("offers level completions filtered by prefix", () => {
    expect(effortArgumentCompletions("m")?.map((c) => c.value)).toEqual([
      "minimal",
      "medium",
      "max",
    ]);
    expect(effortArgumentCompletions("x")?.map((c) => c.value)).toEqual(["xhigh"]);
    expect(effortArgumentCompletions("zzz")).toBeNull();
  });
});

describe("builtin /effort command", () => {
  it("applies and persists a level via the arg fast-path", async () => {
    const state: HostState = { applied: [], notifications: [] };
    const preference = preferences();
    const h = host(state, preference);

    await runBuiltinEffort(h, "high");

    expect(state.applied).toEqual(["high"]);
    expect(preference.readStored()).toBe("high");
    expect(state.notifications.at(-1)).toEqual({
      message: "effort: high (saved to profile personal)",
      level: "info",
    });
  });

  it("rejects an invalid level and persists nothing", async () => {
    const state: HostState = { applied: [], notifications: [] };
    const preference = preferences();
    const h = host(state, preference);

    await runBuiltinEffort(h, "bogus");

    expect(state.applied).toEqual([]);
    const last = state.notifications.at(-1);
    expect(last?.level).toBe("error");
    expect(last?.message).toContain("bogus");
    expect(preference.readStored()).toBeUndefined();
  });

  it("warns instead of opening the picker when there is no interactive UI", async () => {
    const state: HostState = { applied: [], notifications: [] };
    const preference = preferences();
    const h = host(state, preference, { hasUI: false });

    await runBuiltinEffort(h, "");

    expect(state.applied).toEqual([]);
    const last = state.notifications.at(-1);
    expect(last?.level).toBe("warning");
    expect(last?.message).toContain("interactive UI");
  });

  it("persists nothing when the picker is cancelled", async () => {
    const state: HostState = { applied: [], notifications: [] };
    const preference = preferences();
    const h = host(state, preference, { overlay: overlayResolving(undefined) });

    await runBuiltinEffort(h, "");

    expect(state.applied).toEqual([]);
    expect(preference.readStored()).toBeUndefined();
    expect(state.notifications).toEqual([]);
  });

  it("applies and persists the level picked in the centered board", async () => {
    const state: HostState = { applied: [], notifications: [] };
    const preference = preferences();
    const h = host(state, preference, { overlay: overlayResolving("xhigh") });

    await runBuiltinEffort(h, "");

    expect(state.applied).toEqual(["xhigh"]);
    expect(preference.readStored()).toBe("xhigh");
    expect(state.notifications.at(-1)).toEqual({
      message: "effort: xhigh (saved to profile personal)",
      level: "info",
    });
  });

  it("mounts the shared picker in responsive modal chrome", async () => {
    const state: HostState = { applied: [], notifications: [] };
    const preference = preferences();
    const h = host(state, preference, {
      getCurrentLevel: () => "high",
      overlay: overlayDriving((component) => {
        const narrow = component.render(20);
        expect(narrow.join("\n")).toContain("effort");
        expect(narrow.join("\n")).toContain("esc");
        expect(narrow.every((line) => line.length <= 20)).toBe(true);
        component.handleInput?.("\r");
      }),
    });

    await runBuiltinEffort(h, "");

    expect(state.applied).toEqual(["high"]);
  });
});

describe("models.json → effort.json migration", () => {
  it("copies per-profile effort from legacy models.json, once and non-destructively", () => {
    writeFileSync(
      join(agentDir, "models.json"),
      JSON.stringify({
        work: { effort: "xhigh", favorites: [], allow: {} },
        personal: { favorites: [], allow: {} },
        broken: { effort: "nonsense" },
      }),
    );
    writeFileSync(join(agentDir, "effort.json"), JSON.stringify({ personal: "low" }));

    migrateEffortFromModels(agentDir);

    const map = JSON.parse(readFileSync(join(agentDir, "effort.json"), "utf-8"));
    expect(map).toEqual({ work: "xhigh", personal: "low" });

    // Idempotent + non-destructive: a later manual change survives a second run.
    writeFileSync(join(agentDir, "effort.json"), JSON.stringify({ work: "low", personal: "low" }));
    writeFileSync(join(agentDir, "models.json"), JSON.stringify({ work: { effort: "max" } }));
    migrateEffortFromModels(agentDir);
    expect(JSON.parse(readFileSync(join(agentDir, "effort.json"), "utf-8"))).toEqual({
      work: "low",
      personal: "low",
    });
  });

  it("feeds the migrated flat map into EffortPreferences", () => {
    writeFileSync(join(agentDir, "models.json"), JSON.stringify({ trusted: { effort: "xhigh" } }));

    migrateEffortFromModels(agentDir);

    expect(preferences().resolve()).toBe("xhigh");
  });
});

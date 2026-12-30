import { describe, expect, it } from "vitest";
import {
  actionsCommands,
  actionsKeymap,
  SETTINGS,
} from "../../../../apps/sypi/src/config/definitions.ts";
import type { SettingDefinition } from "../../../../apps/sypi/src/config/registry.ts";
import { configFrom } from "../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { defaultCatalog } from "../../../../apps/sypi/src/actions/defaults.ts";
import { buildKeymap, keyProblems } from "../../../../apps/sypi/src/actions/keymap.ts";

/** The chords a compiled keymap routes to one command. */
function chords(config: ReturnType<typeof testConfig>, commandId: string): string[] {
  const entry = buildKeymap(config).inspection.legend.find((item) => item.commandId === commandId);
  return entry?.routes.map((route) => route.signature) ?? [];
}

describe("keymap and command overrides from settings", () => {
  it("leaves out a chord it cannot read, says which, and still builds the keymap", () => {
    const config = testConfig({
      actions: { keymap: { "run.stop": { keys: ["crtl+x", "control+y", "Esc"] } } },
    });
    expect(chords(config, "run.stop").toSorted()).toEqual(["control+y", "escape"]);
    expect(keyProblems(config)).toEqual([expect.stringContaining('cannot read "crtl+x"')]);
  });

  it("does the same for a key that does not exist, naming the setting and the key", () => {
    const config = testConfig({
      actions: { keymap: { "run.stop": { keys: ["ctrl+nosuchkey", "control+y"] } } },
      keys: { themeNext: "alt+f36" },
    });
    expect(chords(config, "run.stop")).toEqual(["control+y"]);
    expect(chords(config, "theme.next")).toEqual([]);
    expect(keyProblems(config)).toEqual([
      expect.stringMatching(/keys\.themeNext.*cannot read "alt\+f36"/u),
      expect.stringMatching(/actions\.keymap\."run\.stop"\.keys.*cannot read "ctrl\+nosuchkey"/u),
    ]);
  });

  it("reports a sequence that starts with another action's chord, and does not list it", () => {
    const config = testConfig({ keys: { themeNext: "ctrl+k ctrl+t" } });
    expect(keyProblems(config)).toEqual([
      expect.stringMatching(
        /Ctrl\+K Ctrl\+T .*theme\.next.*keys\.themeNext.*never runs: Ctrl\+K alone.*palette\.open/u,
      ),
    ]);
    expect(chords(config, "theme.next")).toEqual([]);
    expect(defaultCatalog(config).actions.find((a) => a.id === "theme.next")?.keys).toEqual([]);
    // Once the first chord is free the sequence runs.
    const freed = testConfig({
      keys: { themeNext: "ctrl+k ctrl+t" },
      actions: { keymap: { "palette.open": { keys: ["alt+k"] } } },
    });
    expect(keyProblems(freed)).toEqual([]);
    expect(chords(freed, "theme.next")).toEqual(["control+k>control+t"]);
  });

  it("says nothing when the person's own chord wins a default one", () => {
    const rebound = testConfig({
      actions: { keymap: { "palette.open": { keys: ["f1"], priority: 10 } } },
    });
    expect(defaultCatalog(rebound).byKey("f1")?.id).toBe("palette.open");
    expect(keyProblems(rebound)).toEqual([]);
    const bySetting = testConfig({ keys: { quit: "f1" } });
    expect(defaultCatalog(bySetting).byKey("f1")?.id).toBe("app.quit");
    expect(keyProblems(bySetting)).toEqual([]);
  });

  it("reports two of the person's own chords on one key", () => {
    const config = testConfig({
      keys: { themeNext: "f8" },
      actions: { keymap: { "run.stop": { keys: ["f8"] } } },
    });
    expect(keyProblems(config)).toEqual([expect.stringMatching(/F8 .*run\.stop.*theme\.next/u)]);
  });

  it("tells which two actions were set to the same key", () => {
    const [clash, ...rest] = keyProblems(testConfig({ keys: { themeNext: "alt+a" } }));
    expect(clash).toContain("Alt+A");
    expect(clash).toContain("(theme.next)");
    expect(clash).toContain("(agents.open)");
    expect(rest).toEqual([]);
  });

  it("Esc stops the run until a setting moves the key", () => {
    expect(chords(testConfig(), "run.stop")).toEqual(["escape"]);
    const moved = testConfig({ actions: { keymap: { "run.stop": { keys: ["ctrl+x"] } } } });
    expect(chords(moved, "run.stop")).toEqual(["control+x"]);
    expect(defaultCatalog(moved).byKey("ctrl+x")?.id).toBe("run.stop");
    expect(defaultCatalog(moved).byKey("escape")).toBeUndefined();
  });

  it("jump to live is a global chord, so it works with the composer focused, and rebindable", () => {
    expect(chords(testConfig(), "transcript.jumpTail")).toEqual(["control+end"]);
    const moved = testConfig({ actions: { keymap: { "transcript.jumpTail": { keys: ["f8"] } } } });
    expect(chords(moved, "transcript.jumpTail")).toEqual(["f8"]);
  });

  it("Settings opens on Ctrl+, and on Ctrl+S, the chord a legacy terminal can send", () => {
    expect(chords(testConfig(), "settings.open")).toEqual(["control+,", "control+s"]);
  });

  it("an empty list unbinds the action", () => {
    const config = testConfig({ actions: { keymap: { "run.stop": { keys: [] } } } });
    expect(chords(config, "run.stop")).toEqual([]);
  });

  it("a rename becomes the slash name and the old name stays an alias", () => {
    const config = testConfig({ actions: { commands: { "session.new": { rename: "fresh" } } } });
    const catalog = defaultCatalog(config);
    expect(catalog.bySlash("fresh")?.id).toBe("session.new");
    expect(catalog.bySlash("new")?.id).toBe("session.new");
    expect(catalog.complete("").map((entry) => entry.name)).toContain("fresh");
  });

  it("a live settings change rebuilds the config the keymap is compiled from", () => {
    const settings = new Settings({ registry: SETTINGS, home: "/nonexistent-sypi-home" });
    const before = configFrom(settings, "/nonexistent-sypi-home");
    const result = settings.set(actionsKeymap, { "run.stop": { keys: ["ctrl+x"] } });
    expect(result.ok).toBe(true);
    const after = configFrom(settings, "/nonexistent-sypi-home");
    expect(chords(before, "run.stop")).toEqual(["escape"]);
    expect(chords(after, "run.stop")).toEqual(["control+x"]);
  });

  it("refuses a malformed override and keeps the previous value", () => {
    const settings = new Settings({ registry: SETTINGS, home: "/nonexistent-sypi-home" });
    expect(settings.set(actionsKeymap, { "run.stop": { keys: "ctrl+x" } }).ok).toBe(false);
    expect(settings.set(actionsCommands, { "session.new": { rename: 3 } }).ok).toBe(false);
    expect(chords(configFrom(settings, "/nonexistent-sypi-home"), "run.stop")).toEqual(["escape"]);
  });

  it("the notification center key is compiled into the keymap and follows its setting", () => {
    expect(chords(testConfig(), "center.open")).toEqual(["alt+n"]);
    expect(chords(testConfig({ center: { key: "alt+i" } }), "center.open")).toEqual(["alt+i"]);
  });
});

describe("the Keys settings", () => {
  it("take a sequence of chords, and still refuse a broken one", () => {
    const settings = new Settings({ registry: SETTINGS, home: "/nonexistent-sypi-home" });
    const planKey = SETTINGS.definitions.find((d) => d.id === "keys.planToggle") as
      | SettingDefinition<string>
      | undefined;
    if (planKey === undefined) throw new Error("keys.planToggle is not registered");
    expect(settings.set(planKey, "f9 alt+p").ok).toBe(true);
    expect(settings.set(planKey, "f9 alt+").ok).toBe(false);
    const config = configFrom(settings, "/nonexistent-sypi-home");
    expect(chords(config, "plan.toggle")).toEqual(["f9>alt+p"]);
  });
});

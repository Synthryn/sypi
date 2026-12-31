import { describe, expect, it } from "vitest";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { defaultCatalog, shippedCatalog } from "../../../../apps/sypi/src/actions/defaults.ts";
import { normalizeChord } from "../../../../apps/sypi/src/actions/catalog.ts";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { matchesChord } from "../../../../apps/sypi/src/features/composer/model.ts";
import { composerKey } from "../../../../apps/sypi/src/features/composer/preset-keys.ts";
import type { FeatureContext } from "../../../../apps/sypi/src/features/feature.ts";
import { legacySends } from "../../../../apps/sypi/src/actions/legacy-keys.ts";
import { fieldEdit } from "../../../../apps/sypi/src/ui/field-keys.ts";
import { createActionRegistry } from "../../../../apps/sypi/src/actions/registry.ts";
import { actionLabel } from "../../../../apps/sypi/src/features/tour/model.ts";

/**
 * Chords Ghostty (`ghostty +list-keybinds --default`) or Rex (its default shortcut table, and
 * Ctrl+P/Ctrl+Shift+P) take before the program in the pane sees them. Every Super (Cmd) chord
 * belongs to the terminal too. Ghostty's Shift+arrow/PageUp/PageDown/Home/End only adjust a mouse
 * selection and pass through without one, so they are not here.
 */
const TERMINAL_KEEPS = [
  "ctrl+p",
  "ctrl+shift+p",
  "ctrl+tab",
  "ctrl+shift+tab",
  "ctrl+shift+up",
  "ctrl+shift+down",
  "ctrl+shift+pageup",
  "ctrl+shift+pagedown",
  "ctrl+shift+space",
  "alt+left",
  "alt+right",
].map(normalizeChord);

const kept = (chord: string): boolean => {
  const normal = normalizeChord(chord);
  return normal.split("+").includes("super") || TERMINAL_KEEPS.includes(normal);
};

const key = (name: string, ...modifiers: string[]) => ({ key: name, shortcutKey: name, modifiers });

describe("default keys and the terminal", () => {
  it("no shipped action in any key preset binds a chord the terminal keeps", () => {
    const clashes: string[] = [];
    for (const preset of ["default", "vim", "emacs", "lean"]) {
      for (const action of shippedCatalog(testConfig({ keys: { preset } })).actions) {
        for (const chord of action.keys) {
          if (kept(chord)) clashes.push(`${preset} ${action.id} ${chord}`);
        }
      }
    }
    expect(clashes).toEqual([]);
  });

  it("no chord setting defaults to a chord the terminal keeps", () => {
    const chords = SETTINGS.definitions.filter(
      (definition) => definition.chord === true || /\.key[A-Z]/u.test(definition.id),
    );
    // The scan must see the settings it guards, the library's own keys among them.
    expect(chords.map((definition) => definition.id)).toContain("library.keyPreview");
    const clashes = chords.flatMap((definition) => {
      const value = definition.default;
      const list = Array.isArray(value) ? value : [value];
      return list
        .filter((chord): chord is string => typeof chord === "string" && chord !== "")
        .flatMap((chord) => chord.split(/[,\s]+/u))
        .filter((chord) => chord !== "" && kept(chord))
        .map((chord) => `${definition.id} ${chord}`);
    });
    expect(clashes).toEqual([]);
  });

  it("the palette opens on Ctrl+K", () => {
    expect(defaultCatalog(testConfig({})).byKey("ctrl+k")?.id).toBe("palette.open");
  });
});

describe("scroll keys reach the conversation from the composer", () => {
  const config = testConfig({});
  const view = {
    context: {
      client: { get: () => ({ ui: {} }) },
      app: { get: () => ({ vimNormal: false }) },
    } as unknown as FeatureContext,
    sessionId: "s1",
    running: false,
    catalog: defaultCatalog(config),
    config,
  };

  it("PageUp and PageDown scroll a page with no modifier", () => {
    expect(composerKey(key("PageUp"), view)).toBe("transcript.pageUp");
    expect(composerKey(key("PageDown"), view)).toBe("transcript.pageDown");
  });

  it("Ctrl+K opens the palette on a layout that types another letter there", () => {
    const cyrillic = { key: "л", shortcutKey: "k", modifiers: ["control"] };
    expect(composerKey(cyrillic, view)).toBe("palette.open");
    expect(fieldEdit({ key: "ф", shortcutKey: "a", modifiers: ["ctrl"] })).toBe(true);
  });

  it("Ctrl+K opens the palette instead of cutting to the end of the line", () => {
    expect(composerKey(key("k", "control"), view)).toBe("palette.open");
  });

  it("Alt+Shift+Up scrolls instead of recalling history like Up", () => {
    expect(composerKey(key("ArrowUp", "alt", "shift"), view)).toBe("transcript.lineUp");
    expect(composerKey(key("ArrowDown", "shift", "alt"), view)).toBe("transcript.lineDown");
    expect(composerKey(key("ArrowUp"), view)).toBeUndefined();
  });

  it("a chord with an arrow matches the arrow key event and nothing looser", () => {
    expect(matchesChord(key("ArrowUp", "alt", "shift"), "alt+shift+up")).toBe(true);
    expect(matchesChord(key("ArrowUp", "alt"), "alt+shift+up")).toBe(false);
    expect(matchesChord(key("ArrowUp", "control", "alt", "shift"), "alt+shift+up")).toBe(false);
    expect(matchesChord(key("Enter", "alt"), "alt+enter")).toBe(true);
  });

  it("a chord on another keyboard layout matches by the key SyTUI names for shortcuts", () => {
    const cyrillic = { key: "л", shortcutKey: "k", modifiers: ["control"] };
    expect(matchesChord(cyrillic, "ctrl+k")).toBe(true);
  });
});

describe("settings without enhanced key reporting", () => {
  it("tells chords a legacy terminal sends from those it cannot", () => {
    for (const chord of [
      "ctrl+s",
      "alt+s",
      "ctrl+alt+s",
      "shift+tab",
      "alt+enter",
      "ctrl+up",
      "f6",
    ])
      expect(legacySends(chord), chord).toBe(true);
    for (const chord of ["ctrl+,", "ctrl+shift+s", "ctrl+i", "shift+enter", "ctrl+tab", "super+s"])
      expect(legacySends(chord), chord).toBe(false);
  });

  it("every key preset keeps a Settings key a legacy terminal can send", () => {
    for (const preset of ["default", "vim", "emacs", "lean"]) {
      const settings = shippedCatalog(testConfig({ keys: { preset } })).actions.find(
        (action) => action.id === "settings.open",
      );
      expect(settings?.keys, preset).toContain("ctrl+,");
      expect(settings?.keys.some(legacySends), preset).toBe(true);
    }
  });

  it("hints name Ctrl+, with enhanced keys and the fallback without", () => {
    const config = testConfig({});
    const actions = createActionRegistry();
    expect(actionLabel(config, actions, "settings.open", true)).toBe("Ctrl+,");
    expect(actionLabel(config, actions, "settings.open", false)).toBe("Ctrl+S");
  });

  it("a hint whose keys all need enhanced reporting names the slash command instead", () => {
    const config = testConfig({
      actions: { keymap: { "settings.open": { keys: ["ctrl+,"] } }, commands: {} },
    });
    expect(actionLabel(config, createActionRegistry(), "settings.open", false)).toBe("/settings");
  });
});

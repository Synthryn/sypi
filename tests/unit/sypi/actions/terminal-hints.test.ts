import { afterEach, describe, expect, it, vi } from "vitest";
import { detectEnvironment } from "@synthryn/sytui";
import { shippedCatalog } from "../../../../apps/sypi/src/actions/defaults.ts";
import { hintKey } from "../../../../apps/sypi/src/actions/hint-keys.ts";
import { buildKeymap, keyProblems } from "../../../../apps/sypi/src/actions/keymap.ts";
import { KEY_PRESETS } from "../../../../apps/sypi/src/config/domains/key-presets.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";

const bind = (chord: string) =>
  testConfig({ actions: { keymap: { "session.new": { keys: [chord] } } } });
const keysOf = (chord: string) =>
  shippedCatalog(bind(chord)).actions.find((a) => a.id === "session.new")?.keys;

describe("key settings", () => {
  it("cmd+k binds super+k and a sequence stays a sequence", () => {
    expect(keysOf("cmd+k")).toEqual(["super+k"]);
    expect(keysOf("F9  ctrl+s")).toEqual(["f9 ctrl+s"]);
    expect(() => buildKeymap(bind("f9 ctrl+s"))).not.toThrow();
  });

  it.each(["ctrl++", "meta+k"])("%s starts, with a notice naming the action", (chord) => {
    expect(() => buildKeymap(bind(chord))).not.toThrow();
    expect(keyProblems(bind(chord))).toEqual([
      expect.stringContaining('"New session" (session.new)'),
    ]);
  });
});

describe("default keys under every preset", () => {
  it.each(KEY_PRESETS)("%s gives no chord to two actions", (preset) => {
    const config = testConfig({ keys: { preset } });
    const owners = new Map<string, string[]>();
    for (const action of shippedCatalog(config).actions) {
      if (action.id.startsWith("vim.")) continue;
      for (const key of action.keys) owners.set(key, [...(owners.get(key) ?? []), action.id]);
    }
    expect([...owners].filter(([, ids]) => ids.length > 1)).toEqual([]);
    expect(owners.has(config.editors.keyKeymap)).toBe(false);
    expect(keyProblems(config)).toEqual([]);
    // vim.* keys live in a normal-mode scope of their own. expect(shippedCatalog(config).diagnostics.filter((d) => !d.includes(" vim."))).toEqual([]);
  });
});

const inTerminal = (program: string, tmux = "") => {
  vi.stubEnv("TERM_PROGRAM", program);
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("TMUX", tmux);
  return detectEnvironment();
};

describe("the key a hint names", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("in VS Code names keys that arrive", () => {
    const env = inTerminal("vscode");
    expect(hintKey(["ctrl+k", "alt+k"], env)).toBe("alt+k");
    expect(hintKey(["shift+enter", "ctrl+j", "alt+enter"], env)).toBe("alt+enter");
  });

  it("names Shift+Enter only where the terminal is known to send it", () => {
    const newline = ["shift+enter", "ctrl+j"];
    expect(hintKey(newline, inTerminal("ghostty"))).toBe("shift+enter");
    expect(hintKey(newline, inTerminal("ghostty", "/tmp/tmux,1,0"))).toBe("ctrl+j");
    expect(hintKey(newline, inTerminal("Apple_Terminal"))).toBe("ctrl+j");
  });
});

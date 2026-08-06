import { setKeybindings, type KeyId, visibleWidth } from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import {
  getBuiltinSlashCommandAliases,
  getBuiltinSlashCommandNames,
} from "../src/core/command-manifest.ts";
import { KEYBINDINGS, KeybindingsManager } from "../src/core/keybindings.ts";
import { keyText } from "../src/modes/interactive/components/keybinding-hints.ts";
import {
  pickSessionHint,
  renderSessionHint,
  SESSION_HINTS,
  type SessionHint,
} from "../src/modes/interactive/components/session-hints.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const ESC = String.fromCharCode(27);
const ANSI_SGR = new RegExp(`${ESC}\\[[0-9;]*m`, "g");

function plain(value: string): string {
  return value.replace(ANSI_SGR, "");
}

function defaultKeyCount(
  definition: { readonly defaultKeys: KeyId | KeyId[] } | undefined,
): number {
  if (definition === undefined) return 0;
  return Array.isArray(definition.defaultKeys) ? definition.defaultKeys.length : 1;
}

function hintToken(hint: SessionHint): string {
  return hint.kind === "key" ? keyText(hint.keybinding) : `/${hint.command}`;
}

describe("session hints", () => {
  beforeEach(() => {
    initTheme("dark");
    // The interactive runtime wires the app keybinding table into the global
    // manager; mirror that here so app.* ids resolve without real state.
    setKeybindings(new KeybindingsManager());
  });

  it("names only bound keys and registered commands", () => {
    for (const hint of SESSION_HINTS.filter((entry) => entry.kind === "key")) {
      const definition = KEYBINDINGS[hint.keybinding];
      expect(definition, hint.keybinding).toBeDefined();
      expect(defaultKeyCount(definition), hint.keybinding).toBeGreaterThan(0);
    }
    const slashNames = new Set([
      ...getBuiltinSlashCommandNames(),
      ...getBuiltinSlashCommandAliases().map((alias) => alias.name),
    ]);
    for (const hint of SESSION_HINTS.filter((entry) => entry.kind === "command")) {
      expect(slashNames, hint.command).toContain(hint.command);
    }
  });

  it("renders one short lowercase line naming the binding", () => {
    for (const hint of SESSION_HINTS) {
      const rendered = plain(renderSessionHint(hint));
      expect(rendered).not.toMatch(/[A-Z]/);
      expect(rendered).not.toContain("\n");
      expect(visibleWidth(rendered)).toBeLessThanOrEqual(64);
      expect(rendered).toContain(hintToken(hint));
    }
  });

  it("picks deterministically per session id", () => {
    for (const id of ["first", "second", "third"]) {
      expect(pickSessionHint(id)).toBe(pickSessionHint(id));
    }
  });

  it("spreads picks across the whole curated set", () => {
    const seen = new Set<SessionHint>();
    for (let index = 0; index < 1000 && seen.size < SESSION_HINTS.length; index += 1) {
      seen.add(pickSessionHint(`session-${index}`));
    }
    expect(seen.size).toBe(SESSION_HINTS.length);
  });
});

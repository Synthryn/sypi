import { describe, expect, it } from "vitest";
import { testConfig } from "../../testing/settings.ts";
import { FIND_OPEN, composerShortcut } from "./shortcut.ts";

const ctrl = (key: string) => ({ key, modifiers: ["ctrl"] });

describe("composer shortcuts", () => {
  it("the find key opens the find bar from the composer, and follows its setting", () => {
    expect(composerShortcut(ctrl("f"), "draft", testConfig())).toBe(FIND_OPEN);
    const moved = testConfig({ find: { key: "ctrl+g" } });
    expect(composerShortcut(ctrl("f"), "", moved)).toBeUndefined();
    expect(composerShortcut(ctrl("g"), "", moved)).toBe(FIND_OPEN);
  });

  it("does nothing while the find bar is turned off, and leaves other keys to the text", () => {
    expect(
      composerShortcut(ctrl("f"), "", testConfig({ find: { enabled: false } })),
    ).toBeUndefined();
    expect(composerShortcut({ key: "f", modifiers: [] }, "", testConfig())).toBeUndefined();
  });

  it("question mark on an empty draft still opens the shortcut sheet", () => {
    expect(composerShortcut({ key: "?", modifiers: ["shift"] }, "", testConfig())).toBe(
      "cheatsheet.open",
    );
  });
});

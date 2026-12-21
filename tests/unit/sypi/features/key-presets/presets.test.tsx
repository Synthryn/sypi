import { describe, expect, it } from "vitest";
import { SCROLL_ACTIONS } from "../../../../../apps/sypi/src/actions/preset-meta.ts";
import { mount, type Mounted } from "../composer/harness.tsx";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { mountFeature } from "../testing.tsx";
import { keyPresetsFeature } from "../../../../../apps/sypi/src/features/key-presets/index.ts";

const ctrl = (key: string): string => `{Control>}${key}{/Control}`;
const alt = (key: string): string => `{Alt>}${key}{/Alt}`;

/** The composer with the preset feature installed; every scroll, find and palette action is recorded. */
async function open(keys: Record<string, unknown> = {}, actions: Record<string, unknown> = {}) {
  const m = await mount({ keys, ...(Object.keys(actions).length > 0 ? { actions } : {}) });
  keyPresetsFeature.install(m.context);
  const ran: string[] = [];
  for (const id of [
    ...Object.values(SCROLL_ACTIONS),
    "find.open",
    "palette.open",
    "transcript.jumpTail",
  ]) {
    m.actions.provide({ id, title: id, run: () => void ran.push(id) });
  }
  return { m, ran };
}

const normal = (m: Mounted): boolean => m.context.app.get().vimNormal === true;

describe("keys.vimStartMode", () => {
  it("normal starts the vim preset in normal mode and returns there after a send", async () => {
    const { m } = await open({ preset: "vim", vimStartMode: "normal" });
    expect(normal(m)).toBe(true);
    await m.view.user.keyboard("i");
    await m.view.user.keyboard("hi{Enter}");
    expect(normal(m)).toBe(true);
  });

  it("insert, and any other preset, leave the mode alone", async () => {
    const vim = await open({ preset: "vim" });
    expect(normal(vim.m)).toBe(false);
    const other = await open({ vimStartMode: "normal" });
    expect(normal(other.m)).toBe(false);
  });
});

describe("vim preset", () => {
  it("Esc on an empty composer enters normal mode, and i or a returns to typing", async () => {
    const { m } = await open({ preset: "vim" });
    await m.view.user.keyboard("{Escape}");
    expect(normal(m)).toBe(true);
    await m.view.user.keyboard("i");
    expect(normal(m)).toBe(false);
    await m.view.user.keyboard("{Escape}a");
    expect(normal(m)).toBe(false);
    await m.view.user.keyboard("hello");
    expect(m.view.frame()).toContain("hello");
  });

  it("typing in insert mode is untouched, including the normal-mode letters; Esc on a draft enters normal mode", async () => {
    const { m, ran } = await open({ preset: "vim" });
    await m.view.user.keyboard("jk gG:/ ia");
    await m.view.user.keyboard(ctrl("d"));
    expect(normal(m)).toBe(false);
    expect(m.view.frame()).toContain("jk gG:/ ia");
    expect(ran).toEqual([]);
    await m.view.user.keyboard("{Escape}");
    expect(normal(m)).toBe(true);
    expect(m.view.frame()).toContain("jk gG:/ ia");
  });

  it("normal mode scrolls with j k g G ctrl-d ctrl-u and opens find and the palette, typing nothing", async () => {
    const { m, ran } = await open({ preset: "vim" });
    await m.view.user.keyboard("{Escape}");
    await m.view.user.keyboard("jkgG");
    await m.view.user.keyboard(ctrl("d"));
    await m.view.user.keyboard(ctrl("u"));
    await m.view.user.keyboard("/:");
    expect(ran).toEqual([
      SCROLL_ACTIONS.lineDown,
      SCROLL_ACTIONS.lineUp,
      SCROLL_ACTIONS.top,
      "transcript.jumpTail",
      SCROLL_ACTIONS.halfPageDown,
      SCROLL_ACTIONS.halfPageUp,
      "find.open",
      "palette.open",
    ]);
    // Keys no normal-mode binding takes are swallowed, never typed.
    await m.view.user.keyboard("xyz");
    expect(m.view.frame()).not.toContain("xyz");
    expect(normal(m)).toBe(true);
  });

  it("a user binding wins over the preset's key for that action", async () => {
    const { m, ran } = await open({ preset: "vim" }, { keymap: { "vim.down": { keys: ["x"] } } });
    await m.view.user.keyboard("{Escape}");
    await m.view.user.keyboard("jx");
    expect(ran).toEqual([SCROLL_ACTIONS.lineDown]);
  });

  it("the key that leaves insert mode is a setting", async () => {
    const { m } = await open({ preset: "vim", vimNormal: "ctrl+o" });
    await m.view.user.keyboard("{Escape}");
    expect(normal(m)).toBe(false);
    await m.view.user.keyboard(ctrl("o"));
    expect(normal(m)).toBe(true);
  });

  it("Esc keeps stopping a running turn instead of entering normal mode", async () => {
    const { m } = await open({ preset: "vim" });
    m.client.push(
      { type: "session.opened", sessionId: "s1", seq: 1, title: "S" },
      { type: "run.started", sessionId: "s1", seq: 2, runId: "r1" },
    );
    m.client.flush();
    m.client.switchSession("s1");
    await m.settle();
    await m.view.user.keyboard("{Escape}");
    expect(normal(m)).toBe(false);
  });
});

describe("emacs preset", () => {
  it("ctrl-n, ctrl-v, alt-v scroll, ctrl-s finds and ctrl-p stays the terminal's", async () => {
    const { m, ran } = await open({ preset: "emacs" });
    // Ctrl+P belongs to the terminal (docs/keyboard.md), so it runs nothing and Alt+Shift+Up scrolls up.
    await m.view.user.keyboard(ctrl("n") + ctrl("p"));
    expect(ran).toEqual([SCROLL_ACTIONS.lineDown]);
    await m.view.user.keyboard(
      "{Alt>}{Shift>}{ArrowUp}{/Shift}{/Alt}" + ctrl("v") + alt("v") + ctrl("s"),
    );
    expect(ran).toEqual([
      SCROLL_ACTIONS.lineDown,
      SCROLL_ACTIONS.lineUp,
      SCROLL_ACTIONS.pageDown,
      SCROLL_ACTIONS.pageUp,
      "find.open",
    ]);
  });

  it("typing is untouched and the composer never enters a modal state", async () => {
    const { m, ran } = await open({ preset: "emacs" });
    await m.view.user.keyboard("npvs jkG{Escape}");
    expect(m.view.frame()).toContain("npvs jkG");
    expect(normal(m)).toBe(false);
    expect(ran).toEqual([]);
  });

  it("the default find key no longer finds, and a user binding beats the preset", async () => {
    const plain = await open({ preset: "emacs" });
    await plain.m.view.user.keyboard(ctrl("f"));
    expect(plain.ran).toEqual([]);
    const moved = await open(
      { preset: "emacs" },
      { keymap: { "transcript.lineDown": { keys: ["alt+j"] } } },
    );
    await moved.m.view.user.keyboard(ctrl("n") + alt("j"));
    expect(moved.ran).toEqual([SCROLL_ACTIONS.lineDown]);
  });
});

describe("default preset", () => {
  it("binds nothing new: j types, Esc does not change mode, ctrl-n and ctrl-s scroll nothing", async () => {
    const { m, ran } = await open();
    await m.view.user.keyboard("{Escape}j");
    await m.view.user.keyboard(ctrl("n") + ctrl("s"));
    expect(m.view.frame()).toContain("j");
    expect(normal(m)).toBe(false);
    expect(ran).toEqual([]);
  });

  it("the find key still opens find", async () => {
    const { m, ran } = await open();
    await m.view.user.keyboard(ctrl("f"));
    expect(ran).toEqual(["find.open"]);
  });
});

async function bar(settings: Record<string, Record<string, unknown>>) {
  const t = await mountFeature(statusline, ["statusline"], {
    settings: { statusline: { right: "mode", left: "" }, ...settings },
  });
  keyPresetsFeature.install(t);
  await t.settle();
  return t;
}

describe("mode indicator", () => {
  it("shows the vim mode in the status line, following the mode and the label settings", async () => {
    const t = await bar({ keys: { preset: "vim", modeNormal: "COMMAND" } });
    try {
      expect(t.view.frame()).toContain("INSERT");
      await t.actions.run("vim.normal");
      await t.settle();
      expect(t.view.frame()).toContain("COMMAND");
      expect(t.view.frame()).not.toContain("INSERT");
      await t.actions.run("vim.insert");
      await t.settle();
      expect(t.view.frame()).toContain("INSERT");
    } finally {
      await t.view.unmount();
    }
  });

  it("an empty label hides it; other presets show the plain edit label, never a vim mode", async () => {
    const hidden = await bar({ keys: { preset: "vim", modeInsert: "" } });
    const emacs = await bar({ keys: { preset: "emacs" } });
    const quiet = await bar({ keys: { preset: "emacs", modeOther: "" } });
    try {
      expect(hidden.view.frame()).not.toContain("INSERT");
      expect(emacs.view.frame()).toContain("edit");
      expect(emacs.view.frame()).not.toContain("INSERT");
      await emacs.actions.run("vim.normal");
      await emacs.settle();
      expect(emacs.view.frame()).not.toContain("NORMAL");
      expect(quiet.view.frame()).not.toContain("edit");
    } finally {
      await hidden.view.unmount();
      await emacs.view.unmount();
      await quiet.view.unmount();
    }
  });
});

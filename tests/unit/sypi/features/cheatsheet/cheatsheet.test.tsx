import { afterEach, describe, expect, it } from "vitest";
import { mount as mountComposer } from "../composer/harness.tsx";
import { mountFeature } from "../testing.tsx";
import {
  cheatsheetFeature,
  CHEATSHEET_OPEN,
} from "../../../../../apps/sypi/src/features/cheatsheet/index.tsx";
import {
  chordLabel,
  columns,
  sections,
} from "../../../../../apps/sypi/src/features/cheatsheet/model.ts";
import { opensCheatsheet } from "../../../../../apps/sypi/src/features/cheatsheet/trigger.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  size: { columns?: number; rows?: number } = {},
) {
  const opened: string[] = [];
  const m = await mountFeature(cheatsheetFeature, ["palette"], {
    // Transitions would move a button between finding it and pressing it.
    settings: { ...settings, progress: { reduceMotion: true } },
    columns: size.columns ?? 140,
    rows: size.rows ?? 40,
    before: ({ actions }) => {
      actions.register({
        id: CHEATSHEET_OPEN,
        title: "Keyboard shortcuts",
        keys: ["f1"],
        slash: ["keys"],
        run: () => undefined,
      });
      actions.register({
        id: "session.new",
        title: "New session",
        keys: ["ctrl+n"],
        slash: ["new"],
        run: () => undefined,
      });
      actions.register({
        id: "composer.newline",
        title: "Insert newline",
        keys: ["shift+enter"],
        keyScope: "composer",
        palette: false,
        run: () => undefined,
      });
      actions.register({
        id: "approval.deny",
        title: "Approval: deny",
        keys: ["ctrl+x"],
        keyScope: "session",
        run: () => undefined,
      });
      actions.register({
        id: "tool.expandLast",
        title: "Expand last tool card",
        keys: ["ctrl+e"],
        run: () => undefined,
      });
      actions.register({
        id: "settings.open",
        title: "Settings",
        slash: ["settings"],
        run: (id) => void opened.push(id ?? ""),
      });
      actions.register({
        id: "plug.go",
        title: "Plugin go",
        slash: ["go"],
        owner: "plugin:demo",
        run: () => undefined,
      });
    },
  });
  unmount = () => m.view.unmount();
  const open = async () => {
    await m.actions.run(CHEATSHEET_OPEN);
    await m.settle();
  };
  return { ...m, opened, open };
}

const rowOf = (frame: string, text: string): number =>
  frame.split("\n").findIndex((line) => line.includes(text));

describe("shortcut sheet", () => {
  it("lists each action under its area with its keys and slash names", async () => {
    const m = await mount();
    await m.open();
    const frame = m.view.frame();
    for (const text of [
      "Keyboard shortcuts",
      "Global",
      "Composer",
      "Transcript",
      "Approvals",
      "Plugins",
      "New session",
      "Ctrl+N",
      "/new",
      "Shift+Enter",
      "Ctrl+E",
      "Plugin go",
      "/go",
    ]) {
      expect(frame).toContain(text);
    }
    // Its own key and `?` are listed beside the sheet itself.
    expect(frame).toContain("F1");
  });

  it("shows a rebound key, not the shipped one", async () => {
    const m = await mount();
    m.config.set({
      ...m.config.get(),
      actions: { keymap: { "session.new": { keys: ["alt+n"] } }, commands: {} },
    });
    await m.open();
    expect(m.view.frame()).toContain("Alt+N");
    expect(m.view.frame()).not.toContain("Ctrl+N");
  });

  it("keeps the footer button's own padding inside a short window", async () => {
    const m = await mount({}, { columns: 80, rows: 24 });
    await m.open();
    const lines = m.view.frame().split("\n");
    const at = lines.findIndex((line) => line.includes("Rebind keys"));
    // The button is three rows with its label on the middle one; a row of the sheet's padding follows it.
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThanOrEqual(24 - 3);
  });

  it("narrows to what the search matches, by name, key or slash name", async () => {
    const m = await mount();
    await m.open();
    await m.view.user.keyboard("expand");
    await m.settle();
    expect(m.view.frame()).toContain("Expand last tool card");
    expect(m.view.frame()).not.toContain("New session");
    await m.view.user.keyboard("zzzz");
    await m.settle();
    expect(m.view.frame()).toContain("No matching shortcuts");
  });

  it("puts areas side by side when wide and in one column when narrow", async () => {
    const wide = await mount();
    await wide.open();
    const frame = wide.view.frame();
    expect(rowOf(frame, "Global")).toBe(rowOf(frame, "Transcript"));
    await wide.view.unmount();
    const narrow = await mount({}, { columns: 70 });
    unmount = () => narrow.view.unmount();
    await narrow.open();
    const small = narrow.view.frame();
    expect(rowOf(small, "Global")).toBeGreaterThanOrEqual(0);
    expect(rowOf(small, "Global")).not.toBe(rowOf(small, "Transcript"));
  });

  it("follows the settings: heading, two-column threshold", async () => {
    const m = await mount({ cheatsheet: { title: "All keys", twoColumnsFrom: 200 } });
    await m.open();
    const frame = m.view.frame();
    expect(frame).toContain("All keys");
    expect(rowOf(frame, "Global")).not.toBe(rowOf(frame, "Transcript"));
  });

  it("closes on Escape from the search field", async () => {
    const m = await mount();
    await m.open();
    await m.view.user.keyboard("new{Escape}");
    await m.settle();
    expect(m.view.frame()).not.toContain("Keyboard shortcuts");
  });

  it("opens Settings on the Keys tab from its rebind button", async () => {
    const m = await mount();
    await m.open();
    await m.view.user.press(m.view.getByRole("button", { name: "Rebind keys in Settings" }));
    await m.settle();
    expect(m.opened).toEqual(["keys.quit"]);
    expect(m.view.frame()).not.toContain("Rebind keys in Settings");
  });
});

const area = (title: string, count: number) => ({
  area: "global" as const,
  title,
  entries: Array.from({ length: count }, (_, i) => ({
    id: `${title}${i}`,
    title: "x",
    keys: [],
    slash: [],
    icon: undefined,
  })),
});

describe("shortcut sheet content", () => {
  const specs = [
    { id: "a.one", title: "Alpha", keys: ["ctrl+shift+p"], run: () => undefined },
    { id: "b.two", title: "Beta", slash: ["beta"], run: () => undefined },
    { id: "c.hidden", title: "Gamma", palette: false, run: () => undefined },
  ];
  const config = testConfig();
  const content = (query: string) =>
    sections(specs, config.actions, { sheet: config.cheatsheet, slashPrefix: "/" }, query);

  it("leaves out an action with no key, slash name or palette entry and empty areas", () => {
    const [global, ...rest] = content("");
    expect(rest).toEqual([]);
    expect(global?.entries.map((e) => e.title)).toEqual(["Alpha", "Beta"]);
    expect(global?.entries[0]?.keys).toEqual(["Ctrl+Shift+P"]);
    expect(global?.entries[1]?.slash).toEqual(["/beta"]);
  });

  it("lists at most the configured number of chords per action", () => {
    const many = [
      { id: "m.m", title: "Many", keys: ["ctrl+a", "ctrl+b", "ctrl+c"], run: () => undefined },
    ];
    const keysAt = (maxKeys: number) =>
      sections(
        many,
        config.actions,
        { sheet: testConfig({ cheatsheet: { maxKeys } }).cheatsheet, slashPrefix: "/" },
        "",
      )[0]?.entries[0]?.keys;
    expect(keysAt(2)).toEqual(["Ctrl+A", "Ctrl+B"]);
    expect(keysAt(3)).toEqual(["Ctrl+A", "Ctrl+B", "Ctrl+C"]);
  });

  it("formats chords and balances two columns", () => {
    expect(chordLabel("alt+pagedown")).toBe("Alt+PgDn");
    expect(chordLabel("f6")).toBe("F6");
    const [left, right] = columns([area("A", 5), area("B", 1), area("C", 1), area("D", 3)]);
    expect(left.map((s) => s.title)).toEqual(["A", "B"]);
    expect(right.map((s) => s.title)).toEqual(["C", "D"]);
  });
});

describe("? in the composer", () => {
  it("opens the sheet from an empty composer only, and only while the setting is on", async () => {
    expect(opensCheatsheet("", "?", true)).toBe(true);
    expect(opensCheatsheet("", "/", true)).toBe(false);
    expect(opensCheatsheet("a", "a?", true)).toBe(false);
    const m = await mountComposer();
    try {
      const opened: string[] = [];
      m.actions.provide({
        id: CHEATSHEET_OPEN,
        title: "Keys",
        run: () => void opened.push("open"),
      });
      await m.view.user.keyboard("?");
      await m.settle();
      expect(opened).toEqual(["open"]);
      await m.view.user.keyboard("a");
      await m.settle();
      await m.view.user.keyboard("?");
      await m.settle();
      expect(opened).toEqual(["open"]);
      expect(m.view.frame()).toContain("a?");
    } finally {
      await m.view.unmount();
    }
    const off = await mountComposer({ cheatsheet: { questionMark: false } });
    try {
      const opened: string[] = [];
      off.actions.provide({
        id: CHEATSHEET_OPEN,
        title: "Keys",
        run: () => void opened.push("open"),
      });
      await off.view.user.keyboard("?");
      await off.settle();
      expect(opened).toEqual([]);
      expect(off.view.frame()).toContain("?");
    } finally {
      await off.view.unmount();
    }
  });

  it("keeps a ? typed right after / as text, even when both keys arrive together", async () => {
    const m = await mountComposer();
    try {
      const opened: string[] = [];
      m.actions.provide({
        id: CHEATSHEET_OPEN,
        title: "Keys",
        run: () => void opened.push("open"),
      });
      await m.view.user.keyboard("/?");
      await m.settle();
      expect(opened).toEqual([]);
      expect(m.view.frame()).toContain("/?");
    } finally {
      await m.view.unmount();
    }
  });
});

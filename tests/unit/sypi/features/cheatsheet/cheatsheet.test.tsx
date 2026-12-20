import { afterEach, describe, expect, it } from "vitest";
import { mount as mountComposer } from "../composer/harness.tsx";
import { mountFeature } from "../testing.tsx";
import {
  cheatsheetFeature,
  CHEATSHEET_OPEN,
} from "../../../../../apps/sypi/src/features/cheatsheet/index.tsx";
import { chordLabel, sections } from "../../../../../apps/sypi/src/features/cheatsheet/model.ts";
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
        title: "Hotkeys",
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

/**
 * Rows from the sheet's title to the last row it shows. The cell route draws a tall fill without
 * edges, so the list is made longer than any sheet: its clipped last row is the sheet's bottom.
 */
const rowsOf = (frame: string) => {
  const lines = frame.split("\n");
  const first = lines.findIndex((line) => line.includes("Hotkeys"));
  return lines.length - 1 - first;
};

const fillList = (m: Awaited<ReturnType<typeof mount>>) => {
  for (let index = 0; index < 40; index += 1) {
    m.actions.register({
      id: `filler.${String(index)}`,
      title: `Filler ${String(index)}`,
      keys: [`${index < 26 ? "alt" : "ctrl+alt"}+${String.fromCharCode(97 + (index % 26))}`],
      run: () => undefined,
    });
  }
};

describe("shortcut sheet", () => {
  it("lists each keyed action under its area, name at the left and keys at the right", async () => {
    const m = await mount();
    await m.open();
    const frame = m.view.frame();
    for (const text of ["Hotkeys", "Global", "New session", "Ctrl+N", "Shift+Enter", "Ctrl+E"]) {
      expect(frame).toContain(text);
    }
    // Slash-only commands belong to the palette, not to this sheet.
    expect(frame).not.toContain("/new");
    expect(frame).not.toContain("Plugin go");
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

  it("is a fixed height in a tall window and fits a short one", async () => {
    const tall = await mount({}, { columns: 160, rows: 45 });
    fillList(tall);
    await tall.open();
    expect(rowsOf(tall.view.frame())).toBe(29);
    const short = await mount({}, { columns: 80, rows: 24 });
    fillList(short);
    await short.open();
    expect(rowsOf(short.view.frame())).toBeLessThanOrEqual(24 - 5);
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

  it("follows the settings: heading", async () => {
    const m = await mount({ cheatsheet: { title: "All keys" } });
    await m.open();
    expect(m.view.frame()).toContain("All keys");
  });

  it("closes on Escape from the search field", async () => {
    const m = await mount();
    await m.open();
    await m.view.user.keyboard("new{Escape}");
    await m.settle();
    expect(m.view.frame()).not.toContain("Hotkeys");
  });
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

  it("lists the keyed actions, and the unbound ones only when the setting asks", () => {
    const [global, ...rest] = content("");
    expect(rest).toEqual([]);
    expect(global?.entries.map((e) => e.title)).toEqual(["Alpha"]);
    expect(global?.entries[0]?.keys).toEqual(["Ctrl+Shift+P"]);
    const [all] = sections(
      specs,
      config.actions,
      { sheet: { ...config.cheatsheet, listUnbound: true }, slashPrefix: "/" },
      "",
    );
    expect(all?.entries.map((e) => e.title)).toEqual(["Alpha", "Beta"]);
    expect(all?.entries[1]?.slash).toEqual(["/beta"]);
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

  it("formats chords", () => {
    expect(chordLabel("alt+pagedown")).toBe("Alt+PgDn");
    expect(chordLabel("f6")).toBe("F6");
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

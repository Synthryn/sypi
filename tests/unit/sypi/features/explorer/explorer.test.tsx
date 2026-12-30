import { writeFileSync } from "node:fs";
import { eventually } from "../../../../helpers/eventually.ts";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { configWith, mountFeature } from "../testing.tsx";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { CHANGES_REVIEW_OPEN } from "../../../../../apps/sypi/src/features/changes-review/ids.ts";
import { cleanup, project } from "./fixture.ts";
import { explorerFeature } from "../../../../../apps/sypi/src/features/explorer/index.tsx";
import { lazyExplorer } from "../../../../../apps/sypi/src/features/explorer/lazy.ts";
import { folder, mount as mountPanes, PROBE, script, unwrapped } from "../panes/harness.tsx";
import type * as ExplorerGit from "../../../../../apps/sypi/src/features/explorer/git.ts";
import { EXPLORER_OPEN, mentionOf } from "../../../../../apps/sypi/src/features/explorer/model.ts";

/** The first step of every read of the tree waits for this; a test holds it back to see the frame before. */
const held = vi.hoisted(() => ({ read: Promise.resolve() }));
vi.mock("../../../../../apps/sypi/src/features/explorer/git.ts", async (importOriginal) => {
  const git = await importOriginal<typeof ExplorerGit>();
  return {
    ...git,
    repoStatus: async (workspace: string) => {
      await held.read;
      return git.repoStatus(workspace);
    },
  };
});

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
  cleanup();
});

const FILES = {
  "README.md": "hi",
  "src/a.ts": "a",
  "src/b.ts": "b",
  "my notes.txt": "n",
};

async function mount(
  workspace: string,
  settings: Record<string, Record<string, unknown>> = {},
  size = { columns: 100, rows: 40 },
) {
  const m = await mountFeature(explorerFeature, ["sidebar.left", "palette"], {
    settings: { progress: { reduceMotion: true }, ...settings },
    ...size,
  });
  mounted = m;
  m.app.set((state) => ({ ...state, runtime: { profile: "Default", workspace } }));
  m.client.switchSession("s1");
  m.emit({ sessionId: "s1", seq: 1, type: "session.opened", title: "t" });
  await m.settle();
  return m;
}

async function until(m: NonNullable<typeof mounted>, text: string): Promise<void> {
  await eventually(async () => {
    await m.settle();
    expect(m.view.frame()).toContain(text);
  });
}

describe("the file tree", () => {
  it("opens with /files: folders first, git markers on changed files, nothing read below a closed folder", async () => {
    const root = project(FILES, true);
    writeFileSync(join(root, "README.md"), "changed");
    writeFileSync(join(root, "new.txt"), "x");
    const m = await mount(root);
    await m.actions.run(EXPLORER_OPEN);
    await until(m, "new.txt");
    const frame = m.view.frame();
    expect(frame).toContain("src/");
    expect(frame.indexOf("src/")).toBeLessThan(frame.indexOf("README.md"));
    expect(frame).toMatch(/README\.md\s+M/u);
    expect(frame).toMatch(/new\.txt\s+\?/u);
    expect(frame).toContain("2 changed");
    expect(frame).not.toContain("a.ts");
  });

  it("says it is reading, not that nothing is there, until the first read is in", async () => {
    const read = Promise.withResolvers<void>();
    held.read = read.promise;
    try {
      const m = await mount(project(FILES));
      await m.actions.run(EXPLORER_OPEN);
      await m.settle();
      const first = m.view.frame();
      expect(first).toContain("Reading the folder");
      expect(first).not.toContain("Nothing to list");
      read.resolve();
      await until(m, "src/");
      expect(m.view.frame()).not.toContain("Reading the folder");
    } finally {
      read.resolve();
    }
  });

  it("opens and closes a folder on a press and with the arrow keys", async () => {
    const m = await mount(project(FILES));
    await m.actions.run(EXPLORER_OPEN);
    await until(m, "src/");
    await m.view.user.press(m.view.getByText("src/"));
    await until(m, "a.ts");
    await m.view.user.press(m.view.getByText("src/"));
    await eventually(async () => {
      await m.settle();
      expect(m.view.frame()).not.toContain("a.ts");
    });
    // The filter box has the keyboard: Down to the folder row, Right opens it, Left closes it.
    await m.view.user.keyboard("{ArrowRight}");
    await until(m, "a.ts");
    await m.view.user.keyboard("{ArrowLeft}");
    await eventually(async () => {
      await m.settle();
      expect(m.view.frame()).not.toContain("a.ts");
    });
  });

  it("moves the cursor one row per arrow key and Enter selects the file under it", async () => {
    const m = await mount(project(FILES));
    await m.actions.run(EXPLORER_OPEN);
    await until(m, "my notes.txt");
    // Rows: src/, my notes.txt, README.md; the cursor starts on src/.
    await m.view.user.keyboard("{ArrowDown}{Enter}");
    await until(m, "Attach");
    // The selected file is named by its card and by its row; README.md only by its row.
    const count = (word: string) => m.view.frame().split(word).length - 1;
    expect(count("my notes.txt")).toBe(2);
    expect(count("README.md")).toBe(1);
  });

  it("Escape closes the sheet", async () => {
    const m = await mount(project(FILES));
    await m.actions.run(EXPLORER_OPEN);
    await until(m, "README.md");
    await m.view.user.keyboard("{Escape}");
    await m.settle();
    expect(m.view.frame()).not.toContain("README.md");
  });

  it("filters across every folder, and /files <words> starts filtered", async () => {
    const m = await mount(project(FILES));
    await m.actions.run(EXPLORER_OPEN, "b.ts");
    await until(m, "src/b.ts");
    expect(m.view.frame()).not.toContain("README.md");
    expect(m.view.frame()).toContain("1 file matches");
  });

  it("ignores Enter while the rows are still those of the filter just cleared", async () => {
    const m = await mount(project(FILES));
    await m.actions.run(EXPLORER_OPEN, "b.ts");
    await until(m, "src/b.ts");
    await m.view.user.keyboard("{Backspace}{Backspace}{Backspace}{Backspace}{Enter}");
    await until(m, "README.md");
    expect(m.view.frame()).not.toContain("Attach");
  });

  it("attaches the selected file as an @mention (quoted when its name has spaces)", async () => {
    const m = await mount(project(FILES));
    await m.actions.run(EXPLORER_OPEN);
    await until(m, "my notes.txt");
    await m.view.user.press(m.view.getByText("my notes.txt"));
    await until(m, "Attach");
    await m.view.user.press(m.view.getByRole("button", { name: "Attach" }));
    await m.settle();
    expect(selectDraft(m.client.get(), "s1")).toBe('@"my notes.txt" ');
    expect(mentionOf('a"b')).toBeUndefined();
  });

  it("lists a directory the session added under its own heading and attaches its files by absolute path", async () => {
    const added = project({ "lib/util.ts": "u", "note.md": "n" });
    const m = await mount(project(FILES));
    m.app.set((state) => ({ ...state, directories: [added] }));
    await m.actions.run(EXPLORER_OPEN);
    await until(m, "README.md");
    // Closed at first: the heading is there, its files are not read.
    expect(m.view.frame()).not.toContain("note.md");
    await m.view.user.press(m.view.getByText(new RegExp(`${basename(added)}/`, "u")));
    await until(m, "note.md");
    await m.view.user.press(m.view.getByText("note.md"));
    await until(m, "Attach");
    await m.view.user.press(m.view.getByRole("button", { name: "Attach" }));
    await m.settle();
    expect(selectDraft(m.client.get(), "s1")).toBe(`@${join(added, "note.md")} `);
    // Taking the directory away drops its rows.
    m.app.set((state) => ({ ...state, directories: [] }));
    await eventually(async () => {
      await m.settle();
      expect(m.view.frame()).not.toContain("note.md");
    });
  });

  it("opens the selected file in the editor pane", async () => {
    const m = await mount(project(FILES));
    const opened: (string | undefined)[] = [];
    m.actions.provide({
      id: "panes.nvim.open",
      title: "Open Neovim",
      run: (path) => void opened.push(path),
    });
    await m.actions.run(EXPLORER_OPEN);
    await until(m, "README.md");
    await m.view.user.press(m.view.getByText("README.md"));
    await until(m, "Open");
    await m.view.user.press(m.view.getByRole("button", { name: "Open" }));
    await eventually(() => expect(opened).toEqual(["README.md"]));
  });

  it("Open starts a real editor pane in the app layout and closes the sheet", async () => {
    const bin = folder();
    const t = await mountPanes(
      { panes: { nvimCommand: script(bin, "fakenvim", PROBE), onExit: "keep" } },
      undefined,
      project(FILES),
      [explorerFeature],
    );
    try {
      t.client.switchSession("s1");
      await t.actions.run(EXPLORER_OPEN);
      await eventually(async () => {
        await t.settle();
        expect(t.view.frame()).toContain("README.md");
      });
      // A press landing before the new rows are placed misses; press again until the file's card shows.
      await eventually(async () => {
        await t.settle();
        await t.view.user.press(t.view.getByText("README.md"));
        await t.settle();
        expect(t.view.frame()).toContain("Open");
      });
      await t.view.user.press(t.view.getByRole("button", { name: "Open" }));
      await eventually(async () => {
        await t.settle();
        expect(unwrapped(t.view.frame())).toContain("args=README.md");
      });
      expect(t.view.frame()).not.toContain("Attach");
    } finally {
      await t.view.unmount();
    }
  });

  it("marks what the agent edited and reveals it on the review page", async () => {
    const m = await mount(project(FILES, true));
    const revealed: (string | undefined)[] = [];
    m.actions.provide({
      id: CHANGES_REVIEW_OPEN,
      title: "Review changes",
      run: (path) => void revealed.push(path),
    });
    m.emit(
      { type: "message.started", sessionId: "s1", seq: 2, messageId: "m1", role: "assistant" },
      {
        type: "toolcall.started",
        sessionId: "s1",
        seq: 3,
        messageId: "m1",
        toolCallId: "c1",
        name: "edit",
        input: JSON.stringify({ path: "README.md", oldText: "hi", newText: "ho\nho" }),
      },
      { type: "toolcall.finished", sessionId: "s1", seq: 4, toolCallId: "c1", ok: true },
    );
    await m.actions.run(EXPLORER_OPEN);
    await until(m, "\u25c6");
    await m.view.user.press(m.view.getByText("README.md"));
    await until(m, "Review");
    await m.view.user.press(m.view.getByRole("button", { name: "Review" }));
    await eventually(() => expect(revealed).toEqual(["README.md"]));
  });

  it("reads again when a run ends, with no timer", async () => {
    const root = project(FILES, true);
    const m = await mount(root);
    await m.actions.run(EXPLORER_OPEN);
    await until(m, "README.md");
    writeFileSync(join(root, "later.txt"), "x");
    m.emit({ sessionId: "s1", seq: 2, type: "run.started", runId: "r1" });
    m.emit({ sessionId: "s1", seq: 3, type: "run.finished", runId: "r1", status: "done" });
    await until(m, "later.txt");
    expect(m.view.frame()).toContain("README.md");
  });
});

describe("settings", () => {
  it("hidden files, markers, sort and the ignore list apply live", async () => {
    const root = project({ ".env": "x", "a.txt": "a", "b.log": "bbbb", "z/keep": "" }, true);
    writeFileSync(join(root, "a.txt"), "changed");
    const m = await mount(root);
    await m.actions.run(EXPLORER_OPEN);
    await until(m, "a.txt");
    expect(m.view.frame()).not.toContain(".env");
    expect(m.view.frame()).toMatch(/a\.txt\s+M/u);
    m.config.set(configWith({ explorer: { showHidden: true, markers: false, ignore: "*.log" } }));
    await until(m, ".env");
    expect(m.view.frame()).not.toContain("b.log");
    expect(m.view.frame()).not.toMatch(/a\.txt\s+M/u);
    m.config.set(configWith({ explorer: { markerStyle: "symbols", title: "Tree" } }));
    await until(m, "Tree");
    expect(m.view.frame()).toMatch(/a\.txt\s+\u25cf/u);
  });

  it("order, glyphs, the agent mark and the sheet width follow the settings", async () => {
    const m = await mount(project(FILES, true));
    m.emit(
      { type: "message.started", sessionId: "s1", seq: 2, messageId: "m1", role: "assistant" },
      {
        type: "toolcall.started",
        sessionId: "s1",
        seq: 3,
        messageId: "m1",
        toolCallId: "c1",
        name: "edit",
        input: JSON.stringify({ path: "src/a.ts", oldText: "a", newText: "b" }),
      },
      { type: "toolcall.finished", sessionId: "s1", seq: 4, toolCallId: "c1", ok: true },
    );
    await m.actions.run(EXPLORER_OPEN);
    await until(m, "README.md");
    const frame = () => m.view.frame();
    expect(frame().indexOf("src/")).toBeLessThan(frame().indexOf("README.md"));
    expect(frame()).toContain("\u25c6");
    const widestLine = () =>
      Math.max(
        ...frame()
          .split("\n")
          .map((line) => line.length),
      );
    const wide = widestLine();
    m.config.set(
      configWith({
        explorer: {
          foldersFirst: false,
          agentGlyph: "*",
          closedGlyph: ">",
          width: 50,
        },
        progress: { reduceMotion: true },
      }),
    );
    await eventually(async () => {
      await m.settle();
      expect(frame().indexOf("src/")).toBeGreaterThan(frame().indexOf("README.md"));
    });
    expect(frame()).toMatch(/src\/\s+\*/u);
    expect(frame()).not.toContain("\u25c6");
    expect(widestLine()).toBeLessThan(wide);
    m.config.set(
      configWith({ explorer: { highlightAgent: false }, progress: { reduceMotion: true } }),
    );
    await m.settle();
    expect(frame()).toContain("README.md");
    expect(frame()).not.toContain("*");
  });

  it("the sidebar shows rowsShown rows and scrolls with the cursor", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 12 }, (_, at) => [`f${String(at).padStart(2, "0")}.txt`, ""]),
    );
    const m = await mount(
      project(files),
      { explorer: { sidebar: true, rowsShown: 5 } },
      { columns: 150, rows: 44 },
    );
    await until(m, "f00.txt");
    expect(m.view.frame()).not.toContain("f06.txt");
    await m.view.user.keyboard("{End}");
    await until(m, "f11.txt");
    expect(m.view.frame()).not.toContain("f00.txt");
  });

  it("the left sidebar module appears and goes with the setting", async () => {
    const root = project(FILES);
    const m = await mount(root, {}, { columns: 150, rows: 44 });
    expect(m.view.frame()).not.toContain("README.md");
    m.config.set(configWith({ explorer: { sidebar: true } }));
    await until(m, "README.md");
    m.config.set(configWith({ explorer: { sidebar: false } }));
    await m.settle();
    expect(m.view.frame()).not.toContain("README.md");
  });

  it("turning it off refuses the command", async () => {
    const m = await mount(project(FILES), { explorer: { enabled: false } });
    expect(await m.actions.run(EXPLORER_OPEN)).toMatchObject({ ok: false });
    await m.settle();
    expect(m.view.frame()).not.toContain("README.md");
  });
});

describe("lazy loading", () => {
  it("the stub installs the real feature on /files, or at once when the sidebar is on", async () => {
    const root = project(FILES);
    const m = await mountFeature(lazyExplorer(), ["sidebar.left", "palette"], {
      columns: 150,
      rows: 44,
    });
    mounted = m;
    m.app.set((state) => ({ ...state, runtime: { profile: "Default", workspace: root } }));
    await m.settle();
    expect(m.slots.resolve("sidebar.left")).toHaveLength(0);
    m.config.set(configWith({ explorer: { sidebar: true } }));
    await until(m, "README.md");
  });
});

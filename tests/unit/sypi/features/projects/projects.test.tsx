import { afterEach, describe, expect, it } from "vitest";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { mountFeature } from "../testing.tsx";
import type { LedgerStorage } from "../../../../../apps/sypi/src/features/ledger/book.ts";
import {
  projectsFeature,
  PROJECTS_OPEN,
} from "../../../../../apps/sypi/src/features/projects/index.tsx";
import {
  forget,
  parseProjects,
  remember,
  rowsOf,
  seed,
  togglePin,
  type Project,
} from "../../../../../apps/sypi/src/features/projects/model.ts";
import { readFolder } from "../../../../../apps/sypi/src/features/projects/folder.ts";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const NOW = Date.UTC(2026, 10, 28, 12, 0, 0);
const project = (path: string, minutes: number, pinned = false): Project => ({
  path,
  at: NOW - minutes * 60_000,
  pinned,
});

describe("project list model", () => {
  it("moves a used folder to the top and keeps its pin", () => {
    const list = [project("/work/api", 5, true), project("/work/web", 9)];
    const next = remember(list, "/work/web", NOW, 10);
    expect(next.map((p) => p.path)).toEqual(["/work/api", "/work/web"]);
    expect(remember(list, "/work/api", NOW, 10)[0]?.pinned).toBe(true);
  });

  it("trims to the size but never drops a pinned project", () => {
    const list = [project("/a", 1), project("/b", 2), project("/c", 3), project("/d", 99, true)];
    expect(remember(list, "/e", NOW, 2).map((p) => p.path)).toEqual(["/d", "/e"]);
  });

  it("pins, unpins and forgets", () => {
    const list = [project("/a", 1), project("/b", 2)];
    expect(togglePin(list, "/b").map((p) => p.pinned)).toEqual([false, true]);
    expect(forget(list, "/a").map((p) => p.path)).toEqual(["/b"]);
  });

  it("seeds from the folders sessions ran in and counts them", () => {
    const book = {
      s1: { workspace: "/work/api", messages: 1, at: 5, title: undefined },
      s2: { workspace: "/work/api", messages: 1, at: 9, title: undefined },
      s3: { workspace: undefined, messages: 1, at: 7, title: undefined },
    };
    expect(seed(book, 5)).toEqual([{ path: "/work/api", at: 9, pinned: false }]);
  });

  it("ignores a broken file", () => {
    expect(parseProjects("{nope")).toEqual([]);
    expect(parseProjects('[{"path":"/a","at":1},{"x":1}]')).toEqual([
      { path: "/a", at: 1, pinned: false },
    ]);
  });

  it("filters by every word of name, path or branch", () => {
    const state = {
      current: undefined,
      info: { "/work/api": { exists: true, branch: "feat/login" } },
      counts: new Map<string, number>(),
    };
    const list = [project("/work/api", 1), project("/work/web", 2)];
    expect(rowsOf(list, state, "work login", 9).map((r) => r.name)).toEqual(["api"]);
    expect(rowsOf(list, state, "zzz", 9)).toEqual([]);
  });
});

describe("folder info", () => {
  it("reads the branch from HEAD, a worktree pointer and a detached head", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-projects-"));
    const repo = join(root, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/feat/x\n");
    expect(await readFolder(repo)).toEqual({ exists: true, branch: "feat/x" });
    const tree = join(root, "tree");
    mkdirSync(tree);
    writeFileSync(join(tree, ".git"), `gitdir: ${join(repo, ".git")}\n`);
    expect((await readFolder(tree)).branch).toBe("feat/x");
    writeFileSync(join(repo, ".git", "HEAD"), "0123456789abcdef\n");
    expect((await readFolder(repo)).branch).toBe("0123456");
    expect(await readFolder(join(root, "plain"))).toEqual({ exists: false, branch: undefined });
    mkdirSync(join(root, "plain"));
    expect(await readFolder(join(root, "plain"))).toEqual({ exists: true, branch: undefined });
  });
});

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

function memory(initial?: Project[]): LedgerStorage & { text: () => string | undefined } {
  let text = initial === undefined ? undefined : JSON.stringify(initial);
  return { read: () => text, write: (next) => void (text = next), text: () => text };
}

async function mount(
  options: {
    readonly list?: Project[];
    readonly activity?: unknown;
    readonly settings?: Record<string, Record<string, unknown>>;
    readonly columns?: number;
    readonly rows?: number;
  } = {},
) {
  const storage = memory(
    options.list ?? [
      project("/work/project", 1),
      project("/work/api", 5, true),
      project("/work/web", 60),
    ],
  );
  const calls: string[] = [];
  const m = await mountFeature(
    projectsFeature({
      storage,
      now: () => NOW,
      activity: () =>
        JSON.stringify(
          options.activity ?? {
            s1: { workspace: "/work/api", messages: 3, at: NOW - 5 * 60_000 },
            s2: { workspace: "/work/api", messages: 3, at: NOW - 6 * 60_000 },
          },
        ),
      folder: (path) =>
        Promise.resolve({
          exists: path !== "/work/web",
          branch: path === "/work/api" ? "feat/login" : undefined,
        }),
    }),
    ["palette", "home.card.projects"],
    {
      settings: { ...options.settings, progress: { reduceMotion: true } },
      columns: options.columns ?? 120,
      rows: options.rows ?? 40,
      before: ({ actions }) => {
        actions.register({ id: PROJECTS_OPEN, title: "Projects", run: () => undefined });
        actions.register({
          id: "session.new",
          title: "New session",
          run: () => void calls.push("new"),
        });
        actions.register({
          id: "workspace.cd",
          title: "cd",
          run: (path) => void calls.push(`cd ${path}`),
        });
      },
    },
  );
  unmount = () => m.view.unmount();
  return { ...m, storage, calls };
}

const open = async (m: Awaited<ReturnType<typeof mount>>) => {
  await m.actions.run(PROJECTS_OPEN);
  await m.settle();
  await m.settle();
};

describe("projects switcher", () => {
  it("lists pinned first, then newest, with branch, sessions and age", async () => {
    const m = await mount();
    await open(m);
    const frame = m.view.frame().split("Search projects")[1] ?? "";
    const at = (word: RegExp): number => frame.search(word);
    expect(at(/\bapi\b/u)).toBeLessThan(at(/\bproject\b/u));
    expect(at(/\bproject\b/u)).toBeLessThan(at(/\bweb\b/u));
    expect(frame).toContain("feat/login · 2 sessions · 5m ago");
    expect(frame).toContain("missing");
    expect(frame).toContain("here");
  });

  it("remembers the folder a session moves to", async () => {
    const m = await mount();
    m.app.set((s) => ({ ...s, runtime: { profile: "Default", workspace: "/work/new" } }));
    expect(JSON.parse(m.storage.text() ?? "[]")).toContainEqual({
      path: "/work/new",
      at: NOW,
      pinned: false,
    });
  });

  it("opens the chosen project with /cd; the current one is a no-op", async () => {
    const m = await mount();
    await open(m);
    await m.view.user.keyboard("web");
    await m.settle();
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.calls).toEqual(["cd /work/web"]);
    await open(m);
    await m.view.user.press(m.view.getByRole("button", { name: "project" }));
    expect(m.calls).toEqual(["cd /work/web"]);
  });

  it("moves the selection with the arrows", async () => {
    const m = await mount();
    await open(m);
    await m.view.user.keyboard("{ArrowDown}{Enter}");
    await m.settle();
    expect(m.calls).toEqual([]);
    await open(m);
    await m.view.user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await m.settle();
    expect(m.calls).toEqual(["cd /work/web"]);
  });

  it("opens in a new tab: a new session first, then the move", async () => {
    const m = await mount();
    await open(m);
    await m.view.user.press(m.view.getByRole("button", { name: "Open in a new tab api" }));
    await m.settle();
    expect(m.calls).toEqual(["new", "cd /work/api"]);
  });

  it("pins and removes by the row buttons", async () => {
    const m = await mount();
    await open(m);
    await m.view.user.press(m.view.getByRole("button", { name: "Pin project" }));
    expect(
      JSON.parse(m.storage.text() ?? "[]").find((p: Project) => p.path === "/work/project"),
    ).toMatchObject({ pinned: true });
    await m.view.user.press(m.view.getByRole("button", { name: "Remove from list api" }));
    expect(JSON.parse(m.storage.text() ?? "[]").map((p: Project) => p.path)).not.toContain(
      "/work/api",
    );
  });

  it("closes on Escape and says so when nothing matches", async () => {
    const m = await mount();
    await open(m);
    await m.view.user.keyboard("zzz");
    await m.settle();
    expect(m.view.frame()).toContain("No project matches");
    await m.view.user.keyboard("{Escape}");
    await m.settle();
    expect(m.view.frame()).not.toContain("Search projects");
    await open(m);
    expect(m.view.frame()).not.toContain("No project matches");
    expect(m.view.frame()).toContain("web");
  });

  it("lists no more than the size setting", async () => {
    const m = await mount({ settings: { projects: { listSize: 1 } } });
    await open(m);
    const frame = m.view.frame();
    expect(frame).toContain("api");
    expect(frame).not.toContain("web");
  });

  it("fits a phone: one more button per row opens the pin, tab and remove targets", async () => {
    const m = await mount({ columns: 45, rows: 60 });
    await open(m);
    expect(m.view.frame()).toContain("Projects");
    expect(m.view.queryByRole("button", { name: "Pin project" })).toBeNull();
    await m.view.user.press(m.view.getByRole("button", { name: "Actions for project" }));
    await m.settle();
    await m.view.user.press(m.view.getByRole("button", { name: "Pin project" }));
    const stored = JSON.parse(m.storage.text() ?? "[]") as Project[];
    expect(stored.find((p) => p.path === "/work/project")?.pinned).toBe(true);
  });
});

describe("projects home card", () => {
  it("lists the other projects and opens one on a tap", async () => {
    const m = await mount();
    await m.settle();
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toContain("api");
    expect(frame).toContain("web");
    await m.view.user.press(m.view.getByRole("button", { name: "web" }));
    await m.settle();
    expect(m.calls).toEqual(["cd /work/web"]);
  });

  it("opens the switcher from its header button", async () => {
    const m = await mount();
    await m.settle();
    await m.view.user.press(m.view.getByRole("button", { name: "All projects" }));
    await m.settle();
    expect(m.view.frame()).toContain("Search projects");
  });

  it("is hidden by its setting, and when there is no other project", async () => {
    const off = await mount({ settings: { projects: { card: false } } });
    await off.settle();
    expect(off.view.frame()).not.toContain("All projects");
    await off.view.unmount();
    unmount = undefined;
    const alone = await mount({ list: [project("/work/project", 1)] });
    await alone.settle();
    expect(alone.view.frame()).not.toContain("Projects");
  });

  it("lists as many as the card setting says", async () => {
    const m = await mount({ settings: { projects: { cardSize: 1 } } });
    await m.settle();
    await m.settle();
    expect(m.view.frame()).toContain("api");
    expect(m.view.frame()).not.toContain("web");
  });
});

describe("projects settings", () => {
  it("reads the sheet width and the words from the settings", () => {
    const { projects } = testConfig({ projects: { width: 60, title: "Folders" } });
    expect(projects.width).toBe(60);
    expect(projects.text.title).toBe("Folders");
  });
});

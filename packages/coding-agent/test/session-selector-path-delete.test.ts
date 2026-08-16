import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RenderContext, type RenderedRegion, setKeybindings } from "@synthryn/sypi-tui";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import type { SessionInfo } from "../src/core/session-manager.ts";
import { SessionSelectorComponent } from "../src/modes/interactive/components/session-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
  const deferred: Partial<Deferred<T>> = {};
  deferred.promise = new Promise<T>((res, rej) => {
    deferred.resolve = res;
    deferred.reject = rej;
  });
  return deferred as Deferred<T>;
}

async function flushPromises(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

function stripAnsi(text: string): string {
  // oxlint-disable-next-line eslint/no-control-regex -- stripping ANSI requires matching the ESC control byte
  return text.replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, "");
}

function makeSession(overrides: Partial<SessionInfo> & { id: string }): SessionInfo {
  return {
    path: overrides.path ?? `/tmp/${overrides.id}.jsonl`,
    id: overrides.id,
    cwd: overrides.cwd ?? "",
    name: overrides.name,
    parentSessionPath: overrides.parentSessionPath,
    created: overrides.created ?? new Date(0),
    modified: overrides.modified ?? new Date(0),
    messageCount: overrides.messageCount ?? 1,
    firstMessage: overrides.firstMessage ?? "hello",
    allMessagesText: overrides.allMessagesText ?? "hello",
  };
}

function createSymlinkedSessionPaths(): {
  baseDir: string;
  parentAliasA: string;
  parentAliasB: string;
  childAliasB: string;
} {
  const baseDir = mkdtempSync(join(tmpdir(), "sypi-session-selector-"));
  const realDir = join(baseDir, "real");
  const aliasADir = join(baseDir, "alias-a");
  const aliasBDir = join(baseDir, "alias-b");
  mkdirSync(realDir, { recursive: true });
  mkdirSync(aliasADir, { recursive: true });
  mkdirSync(aliasBDir, { recursive: true });

  const sharedDir = join(realDir, "sessions");
  mkdirSync(sharedDir, { recursive: true });
  const aliasASessions = join(aliasADir, "sessions");
  const aliasBSessions = join(aliasBDir, "sessions");
  symlinkSync(sharedDir, aliasASessions);
  symlinkSync(sharedDir, aliasBSessions);

  const parentRealPath = join(sharedDir, "parent.jsonl");
  const childRealPath = join(sharedDir, "child.jsonl");
  writeFileSync(parentRealPath, "parent\n");
  writeFileSync(childRealPath, "child\n");

  return {
    baseDir,
    parentAliasA: join(aliasASessions, "parent.jsonl"),
    parentAliasB: join(aliasBSessions, "parent.jsonl"),
    childAliasB: join(aliasBSessions, "child.jsonl"),
  };
}

const CTRL_D = "\x04";
const CTRL_BACKSPACE = "\x1b[127;5u";

describe("session selector path/delete interactions", () => {
  const keybindings = new KeybindingsManager();
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  beforeEach(() => {
    // Ensure test isolation: keybindings are a global singleton
    setKeybindings(new KeybindingsManager());
  });

  beforeAll(() => {
    // session selector uses the global theme instance
    initTheme("dark");
  });
  it("does not treat Ctrl+Backspace as delete when search query is non-empty", async () => {
    const sessions = [makeSession({ id: "a" }), makeSession({ id: "b" })];

    const selector = new SessionSelectorComponent(
      async () => sessions,
      async () => [],
      () => {},
      () => {},
      () => {},
      () => {},
      { keybindings },
    );
    await flushPromises();

    const list = selector.getSessionList();
    const confirmationChanges: Array<string | null> = [];
    list.onDeleteConfirmationChange = (path) => confirmationChanges.push(path);

    list.handleInput("a");
    list.handleInput(CTRL_BACKSPACE);

    expect(confirmationChanges).toEqual([]);
  });

  it("publishes mouse rows and clamps trackpad navigation at list boundaries", async () => {
    const sessions = [
      makeSession({ id: "first", modified: new Date(2) }),
      makeSession({ id: "second", modified: new Date(1) }),
    ];
    const selectedPaths: string[] = [];
    const selector = new SessionSelectorComponent(
      async () => sessions,
      async () => sessions,
      (path) => {
        selectedPaths.push(path);
      },
      () => {},
      () => {},
      () => {},
      { keybindings },
    );
    await flushPromises();

    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    selector.render(120, context);
    const firstRegion = regions.find((region) => region.id === `session:${sessions[0]?.path}`);
    const secondRegion = regions.find((region) => region.id === `session:${sessions[1]?.path}`);
    expect(selector.pointerPolicy).toBe("full");
    expect(firstRegion).toBeDefined();
    expect(secondRegion).toBeDefined();

    firstRegion?.handlePointer({ kind: "hover", column: 0, row: 0 });
    selector.getSessionList().handleInput("\x1b[A");
    expect(selector.getSessionList().getSelectedSessionPath()).toBe(sessions[0]?.path);
    firstRegion?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: -1 });
    expect(selector.getSessionList().getSelectedSessionPath()).toBe(sessions[0]?.path);
    firstRegion?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: 1 });
    expect(selector.getSessionList().getSelectedSessionPath()).toBe(sessions[1]?.path);
    selector.getSessionList().handleInput("\x1b[B");
    expect(selector.getSessionList().getSelectedSessionPath()).toBe(sessions[1]?.path);
    secondRegion?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(selectedPaths).toEqual([sessions[1]?.path]);
  });

  it("publishes clickable scope, name, and sort header controls", async () => {
    const sessions = [makeSession({ id: "first", modified: new Date(2) })];
    const selector = new SessionSelectorComponent(
      async () => sessions,
      async () => sessions,
      () => {},
      () => {},
      () => {},
      () => {},
      { keybindings },
    );
    await flushPromises();

    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    selector.render(120, context);

    regions
      .find((region) => region.id === "session-header-scope")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });
    expect(stripAnsi(selector.render(120).join("\n"))).toContain("resume session (all)");

    const allRegions: RenderedRegion[] = [];
    const allContext: RenderContext = {
      publish: (region) => allRegions.push(region),
      offset: () => allContext,
    };
    selector.render(120, allContext);
    allRegions
      .find((region) => region.id === "session-header-name")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });
    allRegions
      .find((region) => region.id === "session-header-sort")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });

    const output = stripAnsi(selector.render(120).join("\n"));
    expect(output).toContain("name: named");
    expect(output).toContain("sort: recent");
  });

  it("preserves regex query semantics through the shared searchable picker", async () => {
    const alpha = makeSession({ id: "alpha", name: "Alpha session" });
    const beta = makeSession({ id: "beta", name: "Beta session" });
    const selector = new SessionSelectorComponent(
      async () => [alpha, beta],
      async () => [],
      () => {},
      () => {},
      () => {},
      () => {},
      { keybindings },
    );
    await flushPromises();

    const list = selector.getSessionList();
    for (const character of "re:^beta") list.handleInput(character);

    const output = stripAnsi(selector.render(120).join("\n"));
    expect(output).toContain("Beta session");
    expect(output).not.toContain("Alpha session");
  });

  it("enters confirmation mode on Ctrl+D even with a non-empty search query", async () => {
    const sessions = [makeSession({ id: "a" }), makeSession({ id: "b" })];
    const firstSession = sessions[0];
    if (firstSession === undefined) throw new Error("expected at least one session");

    const selector = new SessionSelectorComponent(
      async () => sessions,
      async () => [],
      () => {},
      () => {},
      () => {},
      () => {},
      { keybindings },
    );
    await flushPromises();

    const list = selector.getSessionList();
    const confirmationChanges: Array<string | null> = [];
    list.onDeleteConfirmationChange = (path) => confirmationChanges.push(path);

    list.handleInput("a");
    list.handleInput(CTRL_D);

    expect(confirmationChanges).toEqual([firstSession.path]);
  });

  it("enters confirmation mode on Ctrl+Backspace when search query is empty", async () => {
    const sessions = [makeSession({ id: "a" }), makeSession({ id: "b" })];
    const firstSession = sessions[0];
    if (firstSession === undefined) throw new Error("expected at least one session");

    const selector = new SessionSelectorComponent(
      async () => sessions,
      async () => [],
      () => {},
      () => {},
      () => {},
      () => {},
      { keybindings },
    );
    await flushPromises();

    const list = selector.getSessionList();
    const confirmationChanges: Array<string | null> = [];
    list.onDeleteConfirmationChange = (path) => confirmationChanges.push(path);

    let deletedPath: string | null = null;
    list.onDeleteSession = async (sessionPath) => {
      deletedPath = sessionPath;
    };

    list.handleInput(CTRL_BACKSPACE);
    expect(confirmationChanges).toEqual([firstSession.path]);

    list.handleInput("\r");
    expect(confirmationChanges).toEqual([firstSession.path, null]);
    expect(deletedPath).toBe(firstSession.path);
  });

  it("does not switch scope back to All when All load resolves after toggling back to Current", async () => {
    const currentSessions = [makeSession({ id: "current" })];
    const allDeferred = createDeferred<SessionInfo[]>();
    let allLoadCalls = 0;

    const selector = new SessionSelectorComponent(
      async () => currentSessions,
      async () => {
        allLoadCalls++;
        return allDeferred.promise;
      },
      () => {},
      () => {},
      () => {},
      () => {},
      { keybindings },
    );
    await flushPromises();

    const list = selector.getSessionList();
    list.handleInput("\t"); // current -> all (starts async load)
    list.handleInput("\t"); // all -> current

    allDeferred.resolve([makeSession({ id: "all" })]);
    await flushPromises();

    expect(allLoadCalls).toBe(1);
    const output = selector.render(120).join("\n");
    expect(output).toContain("resume session (current folder)");
    expect(output).not.toContain("resume session (all)");
  });

  it("does not start redundant All loads when toggling scopes while All is already loading", async () => {
    const currentSessions = [makeSession({ id: "current" })];
    const allDeferred = createDeferred<SessionInfo[]>();
    let allLoadCalls = 0;

    const selector = new SessionSelectorComponent(
      async () => currentSessions,
      async () => {
        allLoadCalls++;
        return allDeferred.promise;
      },
      () => {},
      () => {},
      () => {},
      () => {},
      { keybindings },
    );
    await flushPromises();

    const list = selector.getSessionList();
    list.handleInput("\t"); // current -> all (starts async load)
    list.handleInput("\t"); // all -> current
    list.handleInput("\t"); // current -> all again while load pending

    expect(allLoadCalls).toBe(1);

    allDeferred.resolve([makeSession({ id: "all" })]);
    await flushPromises();
  });

  it("threads sessions when parent and child paths use different symlink aliases", async () => {
    const paths = createSymlinkedSessionPaths();
    tempDirs.push(paths.baseDir);

    const sessions = [
      makeSession({
        id: "parent",
        path: paths.parentAliasB,
        name: "Parent",
        modified: new Date("2026-01-01T00:00:00.000Z"),
      }),
      makeSession({
        id: "child",
        path: paths.childAliasB,
        parentSessionPath: paths.parentAliasA,
        name: "Child",
        modified: new Date("2025-12-31T00:00:00.000Z"),
      }),
    ];

    const selector = new SessionSelectorComponent(
      async () => sessions,
      async () => [],
      () => {},
      () => {},
      () => {},
      () => {},
      { keybindings },
    );
    await flushPromises();

    const output = stripAnsi(selector.render(120).join("\n"));
    expect(output).toContain("Parent");
    expect(output).toContain("└─ Child");
  });

  it("sorts threaded sessions by latest activity in their subtree", async () => {
    const parentOne = makeSession({
      id: "parent-one",
      name: "Parent one",
      modified: new Date("2026-01-02T00:00:00.000Z"),
    });
    const parentTwo = makeSession({
      id: "parent-two",
      name: "Parent two",
      modified: new Date("2026-01-01T00:00:00.000Z"),
    });
    const childTwo = makeSession({
      id: "child-two",
      name: "Child two",
      parentSessionPath: parentTwo.path,
      modified: new Date("2026-01-03T00:00:00.000Z"),
    });

    const selector = new SessionSelectorComponent(
      async () => [parentOne, parentTwo, childTwo],
      async () => [],
      () => {},
      () => {},
      () => {},
      () => {},
      { keybindings },
    );
    await flushPromises();

    const output = stripAnsi(selector.render(120).join("\n"));
    const parentTwoIndex = output.indexOf("Parent two");
    const childTwoIndex = output.indexOf("└─ Child two");
    const parentOneIndex = output.indexOf("Parent one");

    expect(parentTwoIndex).toBeGreaterThanOrEqual(0);
    expect(childTwoIndex).toBeGreaterThan(parentTwoIndex);
    expect(parentOneIndex).toBeGreaterThan(childTwoIndex);
  });

  it("renders and selects a header-only session by id", async () => {
    const session = makeSession({
      id: "source-session",
      firstMessage: "(no messages)",
      messageCount: 0,
    });
    let selectedPath: string | undefined;
    const selector = new SessionSelectorComponent(
      async () => [session],
      async () => [],
      (path) => {
        selectedPath = path;
      },
      () => {},
      () => {},
      () => {},
      { keybindings },
    );
    await flushPromises();

    expect(stripAnsi(selector.render(120).join("\n"))).toContain("source-session");
    selector.getSessionList().handleInput("\r");
    expect(selectedPath).toBe(session.path);
  });

  it("treats the current session as active across symlink aliases", async () => {
    const paths = createSymlinkedSessionPaths();
    tempDirs.push(paths.baseDir);

    const sessions = [makeSession({ id: "parent", path: paths.parentAliasB, name: "Parent" })];
    const selector = new SessionSelectorComponent(
      async () => sessions,
      async () => [],
      () => {},
      () => {},
      () => {},
      () => {},
      { keybindings },
      paths.parentAliasA,
    );
    await flushPromises();

    const list = selector.getSessionList();
    const confirmationChanges: Array<string | null> = [];
    let errorMessage: string | undefined;
    list.onDeleteConfirmationChange = (path) => confirmationChanges.push(path);
    list.onError = (message) => {
      errorMessage = message;
    };

    list.handleInput(CTRL_D);

    expect(confirmationChanges).toEqual([]);
    expect(errorMessage).toBe("cannot delete the currently active session");
  });

  it("shows a loading indicator when toggling to All while its load is in flight", async () => {
    const currentSessions = [makeSession({ id: "current" })];
    const allDeferred = createDeferred<SessionInfo[]>();

    const selector = new SessionSelectorComponent(
      async () => currentSessions,
      async () => allDeferred.promise,
      () => {},
      () => {},
      () => {},
      () => {},
      { keybindings },
    );
    await flushPromises();

    const list = selector.getSessionList();
    list.handleInput("\t"); // current -> all (starts async load)
    list.handleInput("\t"); // all -> current
    list.handleInput("\t"); // current -> all again while load pending

    expect(stripAnsi(selector.render(120).join("\n"))).toContain("loading");

    allDeferred.resolve([makeSession({ id: "all" })]);
    await flushPromises();
  });

  it("drops a stale current-scope refresh so a deleted session stays deleted", async () => {
    const keep = makeSession({
      id: "keep",
      path: "/tmp/pi-selector-missing-keep.jsonl",
      firstMessage: "keep-me",
      modified: new Date("2026-01-02T00:00:00.000Z"),
    });
    const gone = makeSession({
      id: "gone",
      path: "/tmp/pi-selector-missing-gone.jsonl",
      firstMessage: "gone-now",
      modified: new Date("2026-01-01T00:00:00.000Z"),
    });
    const loads: Deferred<SessionInfo[]>[] = [];

    const selector = new SessionSelectorComponent(
      () => {
        const load = createDeferred<SessionInfo[]>();
        loads.push(load);
        return load.promise;
      },
      async () => [],
      () => {},
      () => {},
      () => {},
      () => {},
      { keybindings },
    );
    await flushPromises();
    loads[0]?.resolve([keep, gone]);
    await flushPromises();

    const list = selector.getSessionList();
    // Delete "gone" (the older row), starting a refresh that still lists it
    list.handleInput("\x1b[B");
    list.handleInput(CTRL_D);
    list.handleInput("\r");
    await flushPromises();
    // Delete "keep" as well, starting a second overlapping refresh
    list.handleInput(CTRL_D);
    list.handleInput("\r");
    await flushPromises();
    expect(loads.length).toBe(3);

    // The newer refresh completes first; the stale one must not win
    loads[2]?.resolve([]);
    await flushPromises();
    loads[1]?.resolve([keep, gone]);
    await flushPromises();

    const output = stripAnsi(selector.render(120).join("\n"));
    expect(output).not.toContain("keep-me");
    expect(output).not.toContain("gone-now");

    // Leave the selector so the delete status timeout is disposed
    list.handleInput("\x1b");
  });

  it("roots sessions whose parent chain is cyclic or self-referential", async () => {
    const selfParent = makeSession({
      id: "self",
      name: "Self parent",
      path: "/tmp/pi-selector-self.jsonl",
      parentSessionPath: "/tmp/pi-selector-self.jsonl",
    });
    const cycleA = makeSession({
      id: "cycle-a",
      name: "Cycle A",
      path: "/tmp/pi-selector-cycle-a.jsonl",
      parentSessionPath: "/tmp/pi-selector-cycle-b.jsonl",
    });
    const cycleB = makeSession({
      id: "cycle-b",
      name: "Cycle B",
      path: "/tmp/pi-selector-cycle-b.jsonl",
      parentSessionPath: "/tmp/pi-selector-cycle-a.jsonl",
    });

    const selector = new SessionSelectorComponent(
      async () => [selfParent, cycleA, cycleB],
      async () => [],
      () => {},
      () => {},
      () => {},
      () => {},
      { keybindings },
    );
    await flushPromises();

    const output = stripAnsi(selector.render(120).join("\n"));
    expect(output).toContain("Self parent");
    expect(output).toContain("Cycle A");
    expect(output).toContain("Cycle B");
  });
});

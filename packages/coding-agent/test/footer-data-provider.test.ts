import { execFile, spawnSync } from "node:child_process";
import { existsSync, type FSWatcher, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  FooterDataProvider as FooterDataProviderType,
  NativeSelectionStatusProvider,
  ToolResolutionStatusProvider,
} from "../src/core/footer-data-provider.ts";
import type * as FooterDataProviderModule from "../src/core/footer-data-provider.ts";
import type * as FsWatchModule from "../src/utils/fs-watch.ts";

let resolvedBranch = "main";

const childProcessMocks = vi.hoisted(() => ({
  execFile: vi.fn<
    (
      command: string,
      args: readonly string[],
      options: unknown,
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => void
  >((_command, args, _options, callback) => {
    if (args[1] === "symbolic-ref") {
      setTimeout(
        () =>
          callback(
            resolvedBranch ? null : new Error("detached"),
            resolvedBranch ? `${resolvedBranch}\n` : "",
            "",
          ),
        0,
      );
      return;
    }
    setTimeout(() => callback(new Error("unsupported"), "", ""), 0);
  }),
  spawnSync: vi.fn<
    (command: string, args: readonly string[]) => { status: number; stdout: string; stderr: string }
  >((_command, args) => {
    if (args[1] === "symbolic-ref") {
      return {
        status: resolvedBranch ? 0 : 1,
        stdout: resolvedBranch ? `${resolvedBranch}\n` : "",
        stderr: "",
      };
    }
    return { status: 1, stdout: "", stderr: "" };
  }),
}));

vi.mock("child_process", () => childProcessMocks);

// fs.watch delivery is scheduler-dependent: a notification for one logical
// update that lands after the debounce window has already expired produces a
// second refresh, which is how these cases failed on a loaded machine. Drive
// the watch callbacks directly so the tests observe the debounce, not the
// scheduler.
const fsWatchMock = vi.hoisted(() => {
  type Listener = (eventType: string, filename: string | null) => void;
  type Handler = (...args: unknown[]) => void;
  type FakeWatcher = {
    on: (event: string, handler: Handler) => FakeWatcher;
    listenerCount: (event: string) => number;
    emit: (event: string, ...args: unknown[]) => boolean;
    close: () => void;
  };
  type Entry = { path: string; listener: Listener; closed: boolean };

  const entries: Entry[] = [];

  return {
    reset(): void {
      entries.length = 0;
    },
    /** Deliver a change notification to every open watcher on a path. */
    trigger(path: string): void {
      for (const entry of entries.slice()) {
        if (!entry.closed && entry.path === path) {
          entry.listener("change", null);
        }
      }
    },
    watchWithErrorHandler(path: string, listener: Listener, onError: () => void): FakeWatcher {
      const handlers = new Map<string, Handler[]>();
      const entry: Entry = { path, listener, closed: false };
      const watcher: FakeWatcher = {
        on(event, handler) {
          handlers.set(event, [...(handlers.get(event) ?? []), handler]);
          return watcher;
        },
        listenerCount(event) {
          return handlers.get(event)?.length ?? 0;
        },
        emit(event, ...args) {
          const registered = handlers.get(event) ?? [];
          for (const handler of registered) handler(...args);
          return registered.length > 0;
        },
        close() {
          entry.closed = true;
        },
      };
      watcher.on("error", onError);
      entries.push(entry);
      return watcher;
    },
  };
});

vi.mock("../src/utils/fs-watch.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof FsWatchModule>();
  // oxlint-disable-next-line typescript/unbound-method -- test spy/expect references must stay unbound: binding would break vitest spy identity
  return { ...actual, watchWithErrorHandler: fsWatchMock.watchWithErrorHandler };
});

let footerModule: typeof FooterDataProviderModule | undefined;
async function loadFooterProvider(): Promise<typeof FooterDataProviderModule> {
  footerModule = await import("../src/core/footer-data-provider.ts");
  return footerModule;
}

type WorktreeFixture = {
  worktreeDir: string;
  reftableDir: string;
};

function createPlainReftableRepo(tempDir: string): string {
  const repoDir = join(tempDir, "repo");
  mkdirSync(join(repoDir, ".git", "reftable"), { recursive: true });
  writeFileSync(join(repoDir, ".git", "HEAD"), "ref: refs/heads/.invalid\n");
  return repoDir;
}

function createPlainRepo(tempDir: string): string {
  const repoDir = join(tempDir, "repo");
  mkdirSync(join(repoDir, ".git"), { recursive: true });
  writeFileSync(join(repoDir, ".git", "HEAD"), "ref: refs/heads/main\n");
  return repoDir;
}

function createReftableWorktree(tempDir: string): WorktreeFixture {
  const repoDir = join(tempDir, "repo");
  const commonGitDir = join(repoDir, ".git");
  const gitDir = join(commonGitDir, "worktrees", "src");
  const worktreeDir = join(tempDir, "worktree");
  const reftableDir = join(commonGitDir, "reftable");

  mkdirSync(gitDir, { recursive: true });
  mkdirSync(reftableDir, { recursive: true });
  mkdirSync(worktreeDir, { recursive: true });

  writeFileSync(join(worktreeDir, ".git"), `gitdir: ${gitDir}\n`);
  writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/.invalid\n");
  writeFileSync(join(gitDir, "commondir"), "../..\n");
  writeFileSync(join(reftableDir, "tables.list"), "0\n");

  return { worktreeDir, reftableDir };
}

let FooterDataProvider: typeof FooterDataProviderType;
beforeEach(async () => {
  vi.resetModules();
  ({ FooterDataProvider } = await loadFooterProvider());
});

/** Longer than any timer the provider schedules, so a settle is never partial. */
const SETTLE_MS = 5000;

describe("FooterDataProvider reftable branch detection", () => {
  let originalCwd: string;
  let tempDir: string;

  beforeEach(() => {
    vi.useFakeTimers();
    fsWatchMock.reset();
    originalCwd = process.cwd();
    tempDir = mkdtempSync(join(tmpdir(), "footer-data-provider-"));
    resolvedBranch = "main";
    vi.mocked(spawnSync).mockClear();
    vi.mocked(execFile).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    process.chdir(originalCwd);
    if (tempDir && existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("uses HEAD directly in a regular repo from a nested directory", () => {
    const repoDir = createPlainRepo(tempDir);
    const nestedDir = join(repoDir, "src", "nested");
    mkdirSync(nestedDir, { recursive: true });
    process.chdir(nestedDir);

    const provider = new FooterDataProvider(nestedDir);
    try {
      expect(provider.getGitBranch()).toBe("main");
      expect(vi.mocked(spawnSync)).not.toHaveBeenCalled();
    } finally {
      provider.dispose();
    }
  });

  it("resolves the branch via git when HEAD is .invalid in a reftable repo", () => {
    const repoDir = createPlainReftableRepo(tempDir);
    process.chdir(repoDir);

    const provider = new FooterDataProvider(repoDir);
    try {
      expect(provider.getGitBranch()).toBe("main");
      expect(vi.mocked(spawnSync)).toHaveBeenCalledWith(
        "git",
        ["--no-optional-locks", "symbolic-ref", "--quiet", "--short", "HEAD"],
        expect.objectContaining({
          cwd: expect.stringMatching(/repo$/),
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }),
      );
    } finally {
      provider.dispose();
    }
  });

  it("resolves the branch via git in a reftable-backed worktree", () => {
    const { worktreeDir } = createReftableWorktree(tempDir);
    process.chdir(worktreeDir);

    const provider = new FooterDataProvider(worktreeDir);
    try {
      expect(provider.getGitBranch()).toBe("main");
    } finally {
      provider.dispose();
    }
  });

  it("treats an unresolved .invalid reftable HEAD as detached", () => {
    const repoDir = createPlainReftableRepo(tempDir);
    process.chdir(repoDir);
    resolvedBranch = "";

    const provider = new FooterDataProvider(repoDir);
    try {
      expect(provider.getGitBranch()).toBe("detached");
    } finally {
      provider.dispose();
    }
  });

  it("does not notify listeners when reftable updates keep the same branch", async () => {
    const { worktreeDir, reftableDir } = createReftableWorktree(tempDir);
    process.chdir(worktreeDir);

    const provider = new FooterDataProvider(worktreeDir);
    try {
      expect(provider.getGitBranch()).toBe("main");
      vi.mocked(spawnSync).mockClear();
      const onBranchChange = vi.fn<() => void>();
      provider.onBranchChange(onBranchChange);

      fsWatchMock.trigger(reftableDir);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);

      expect(vi.mocked(execFile)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(spawnSync)).not.toHaveBeenCalled();
      expect(provider.getGitBranch()).toBe("main");
      expect(onBranchChange).not.toHaveBeenCalled();
    } finally {
      provider.dispose();
    }
  });

  it("debounces rapid reftable updates into a single async refresh", async () => {
    const { worktreeDir, reftableDir } = createReftableWorktree(tempDir);
    process.chdir(worktreeDir);

    const provider = new FooterDataProvider(worktreeDir);
    try {
      expect(provider.getGitBranch()).toBe("main");
      vi.mocked(execFile).mockClear();

      fsWatchMock.trigger(reftableDir);
      fsWatchMock.trigger(reftableDir);
      fsWatchMock.trigger(reftableDir);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);

      expect(vi.mocked(execFile)).toHaveBeenCalledTimes(1);
    } finally {
      provider.dispose();
    }
  });

  it("updates the cached branch when the reftable directory changes", async () => {
    const { worktreeDir, reftableDir } = createReftableWorktree(tempDir);
    process.chdir(worktreeDir);

    const provider = new FooterDataProvider(worktreeDir);
    try {
      expect(provider.getGitBranch()).toBe("main");
      resolvedBranch = "foo";
      const onBranchChange = vi.fn<() => void>();
      provider.onBranchChange(onBranchChange);

      fsWatchMock.trigger(reftableDir);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);

      expect(vi.mocked(execFile)).toHaveBeenCalledTimes(1);
      expect(provider.getGitBranch()).toBe("foo");
      expect(onBranchChange).toHaveBeenCalledTimes(1);
    } finally {
      provider.dispose();
    }
  });

  it("retries git watchers 5 seconds after an async fs.watch error", async () => {
    const repoDir = createPlainRepo(tempDir);
    process.chdir(repoDir);

    const provider = new FooterDataProvider(repoDir);
    try {
      const providerWithInternals = provider as unknown as {
        headWatcher: FSWatcher | null;
      };
      const originalWatcher = providerWithInternals.headWatcher;
      expect(originalWatcher).not.toBeNull();
      expect(originalWatcher?.listenerCount("error")).toBeGreaterThan(0);

      originalWatcher?.emit("error", new Error("simulated EMFILE"));
      expect(providerWithInternals.headWatcher).toBeNull();

      await vi.advanceTimersByTimeAsync(4999);
      expect(providerWithInternals.headWatcher).toBeNull();

      await vi.advanceTimersByTimeAsync(1);
      expect(providerWithInternals.headWatcher).not.toBeNull();
      expect(providerWithInternals.headWatcher).not.toBe(originalWatcher);
    } finally {
      provider.dispose();
    }
  });
});

describe("FooterDataProvider core statuses", () => {
  it("keeps core status text separate from extension status text", () => {
    const provider = new FooterDataProvider(tmpdir());
    try {
      provider.setCoreStatus("native", "sqlite-vec: fallback pure-js");
      provider.setExtensionStatus("memory", "memory ready");

      expect(provider.getCoreStatuses()).toEqual(
        new Map([["native", "sqlite-vec: fallback pure-js"]]),
      );
      expect(provider.getExtensionStatuses()).toEqual(new Map([["memory", "memory ready"]]));

      provider.setCoreStatus("native", undefined);
      provider.clearExtensionStatuses();
      expect(provider.getCoreStatuses()).toEqual(new Map());
      expect(provider.getExtensionStatuses()).toEqual(new Map());
    } finally {
      provider.dispose();
    }
  });

  it("renders selected native fallbacks without importing the selector", () => {
    const provider = new FooterDataProvider(tmpdir());
    try {
      provider.setNativeSelectionStatuses([
        { id: "sqlite", layer: "native" },
        { id: "sqlite-vec", layer: "pure-js" },
      ]);

      expect(provider.getCoreStatuses()).toEqual(
        new Map([["native", "sqlite-vec: fallback pure-js"]]),
      );

      provider.setNativeSelectionStatuses([{ id: "sqlite", layer: "native" }]);
      expect(provider.getCoreStatuses()).toEqual(new Map());
    } finally {
      provider.dispose();
    }
  });

  it("refreshes settled native selections without starting a new probe", () => {
    const settledReports = [
      { id: "sqlite", layer: "native" },
      { id: "sqlite-vec", layer: "pure-js" },
    ];
    const getNativeSelectionStatuses = vi.fn<NativeSelectionStatusProvider>(() => settledReports);
    const provider = new FooterDataProvider(tmpdir(), getNativeSelectionStatuses);
    try {
      expect(getNativeSelectionStatuses).toHaveBeenCalledOnce();
      expect(provider.getCoreStatuses()).toEqual(
        new Map([["native", "sqlite-vec: fallback pure-js"]]),
      );
      expect(getNativeSelectionStatuses).toHaveBeenCalledTimes(2);

      settledReports[1] = { id: "sqlite-vec", layer: "native" };
      expect(provider.getCoreStatuses()).toEqual(new Map());
      expect(getNativeSelectionStatuses).toHaveBeenCalledTimes(3);
    } finally {
      provider.dispose();
    }
  });

  it("renders settled pure-JS search fallback without resolving a tool", () => {
    const settledReports: { tool: string; layer: string }[] = [];
    const getToolResolutionStatuses = vi.fn<ToolResolutionStatusProvider>(() => settledReports);
    const provider = new FooterDataProvider(tmpdir(), undefined, getToolResolutionStatuses);
    try {
      expect(provider.getCoreStatuses()).toEqual(new Map());
      settledReports.push({ tool: "fd", layer: "system" }, { tool: "rg", layer: "pure-js" });
      expect(getToolResolutionStatuses).toHaveBeenCalledTimes(2);
      expect(provider.getCoreStatuses()).toEqual(new Map([["search", "rg: fallback pure-js"]]));
      expect(getToolResolutionStatuses).toHaveBeenCalledTimes(3);
    } finally {
      provider.dispose();
    }
  });
});

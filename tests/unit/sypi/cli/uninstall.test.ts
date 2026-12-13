import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { run, type RuntimeControl } from "../../../../apps/sypi/src/cli/uninstall.ts";
import { acquirePrivateFileLock } from "../../../../packages/runtime/src/storage/private-files.ts";
import type {
  SecretBackend,
  SecretItem,
} from "../../../../packages/runtime/src/providers/_shared/secret-backends.ts";
import { harness, type Harness } from "./support.ts";

function keychain(
  accounts: readonly string[],
): SecretBackend & { readonly items: Map<string, SecretItem> } {
  const items = new Map<string, SecretItem>(
    accounts.map((account) => [account, { account, store: undefined }]),
  );
  return {
    kind: "macos-keychain",
    items,
    read: () => undefined,
    write: (account, _value, store) => void items.set(account, { account, store }),
    remove: (account) => void items.delete(account),
    list: () => [...items.values()],
  };
}

const ZSHRC = "export A=1\nfpath=(~/.zfunc $fpath)\nautoload -Uz compinit && compinit\n";

const write = (path: string, text = "x"): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

/** A used SyPi home, a fake user home with completions and a .zshrc, a temp folder and a keychain. */
function scene(options: { interactive?: boolean; answers?: string[] } = {}) {
  const probe = harness();
  const root = dirname(probe.home);
  const user = join(root, "user");
  const tmp = join(root, "tmp");
  const io: Harness = harness({
    ...options,
    env: { SYPI_HOME: join(root, "sypi-home"), HOME: user },
  });
  const home = io.env["SYPI_HOME"] as string;
  mkdirSync(join(home, "state"), { recursive: true, mode: 0o700 });
  write(join(home, "state", "journal.sqlite"));
  write(join(home, "config", "settings.toml"), "");
  write(
    join(home, "projects.json"),
    JSON.stringify([{ path: io.workspace, at: 1, pinned: false }]),
  );
  write(join(io.workspace, ".sypi", "rules.md"));
  const completions = [
    join(user, ".local", "share", "bash-completion", "completions", "sypi"),
    join(user, ".zfunc", "_sypi"),
    join(user, ".config", "fish", "completions", "sypi.fish"),
  ];
  for (const path of completions) write(path);
  write(join(user, ".zshrc"), ZSHRC);
  write(join(tmp, "sypi-mux-1", "feed"));
  write(join(tmp, "sypi-code", "a.ts"));
  write(join(tmp, "sypi-cli-unrelated", "keep"));
  write(join(tmp, "other", "keep"));
  const backend = keychain(["0123/responses/1", "4567/legacy/1"]);
  const calls: string[] = [];
  const runtime: RuntimeControl = {
    alive: () => false,
    retire: () => Promise.resolve(undefined),
    waitForExit: () => Promise.resolve(),
  };
  const deps = {
    keychain: () => backend,
    runtime,
    tmp,
    checkout: join(root, "program"),
    ovnfs: (args: readonly string[]) => {
      calls.push(args.join(" "));
      return Promise.resolve(
        JSON.stringify({
          checkouts: [
            { name: "sypi-0123456789ab", path: join(root, "cow") },
            { name: "mine", path: join(root, "mine") },
          ],
        }),
      );
    },
  };
  return { io, home, user, tmp, completions, backend, deps, calls, root };
}

const withState = (io: Harness, state: string): Harness => ({
  ...io,
  env: { ...io.env, OVNFS_STATE: state },
});

describe("sypi --uninstall", () => {
  it("dry run lists everything and deletes nothing", async () => {
    const { io, home, completions, backend, deps, tmp, root } = scene();
    expect(await run([], io, deps)).toBe(0);
    const out = io.text();
    for (const path of [home, ...completions, join(tmp, "sypi-mux-1"), join(tmp, "sypi-code")])
      expect(out).toContain(path);
    expect(out).not.toContain("sypi-cli-unrelated");
    expect(out).toContain("keychain  2 saved keys");
    expect(out).toContain(`${join(io.workspace, ".sypi")}  (add --include-workspaces to delete)`);
    expect(out).toContain(`rm -rf '${join(root, "program")}'`);
    expect(out).toContain("Nothing was deleted.");
    for (const path of [home, ...completions, join(tmp, "sypi-mux-1"), join(io.workspace, ".sypi")])
      expect(existsSync(path)).toBe(true);
    expect(backend.items.size).toBe(2);
  });

  it("--apply --confirm uninstall removes exactly the listed items", async () => {
    const { io, home, completions, backend, deps, tmp } = scene();
    const code = await run(["--apply", "--confirm", "uninstall"], io, deps);
    expect(io.stderr).toEqual([]);
    expect(code).toBe(0);
    for (const path of [home, ...completions, join(tmp, "sypi-mux-1"), join(tmp, "sypi-code")])
      expect(existsSync(path)).toBe(false);
    // Completion folders, unrelated temp folders, the workspace's files and the program stay.
    expect(completions).toHaveLength(3);
    for (const path of completions) expect(existsSync(dirname(path))).toBe(true);
    expect(readdirSync(tmp).toSorted()).toEqual(["other", "sypi-cli-unrelated"]);
    expect(existsSync(join(io.workspace, ".sypi", "rules.md"))).toBe(true);
    expect(backend.items.size).toBe(0);
  });

  it("--include-workspaces also deletes each known workspace's .sypi", async () => {
    const { io, deps } = scene();
    expect(await run(["--apply", "--confirm", "uninstall", "--include-workspaces"], io, deps)).toBe(
      0,
    );
    expect(existsSync(join(io.workspace, ".sypi"))).toBe(false);
    expect(existsSync(io.workspace)).toBe(true);
  });

  it("never edits .zshrc: it names the fpath line for the person to remove", async () => {
    const { io, user, deps } = scene();
    expect(await run(["--apply", "--confirm", "uninstall"], io, deps)).toBe(0);
    expect(readFileSync(join(user, ".zshrc"), "utf8")).toBe(ZSHRC);
    expect(io.text()).toContain("~/.zshrc line 2: fpath=(~/.zfunc $fpath)  (remove it yourself)");
  });

  it("in a terminal, --apply deletes only after the person types uninstall", async () => {
    const declined = scene({ interactive: true, answers: ["yes"] });
    expect(await run(["--apply"], declined.io, declined.deps)).toBe(1);
    expect(declined.io.asked).toEqual(["Type uninstall to delete everything above: "]);
    expect(existsSync(declined.home)).toBe(true);
    expect(declined.backend.items.size).toBe(2);

    const typed = scene({ interactive: true, answers: ["uninstall"] });
    expect(await run(["--apply"], typed.io, typed.deps)).toBe(0);
    expect(existsSync(typed.home)).toBe(false);
  });

  it("without a terminal, --apply refuses unless --confirm uninstall is given", async () => {
    const { io, home, backend, deps } = scene();
    expect(await run(["--apply"], io, deps)).toBe(1);
    expect(io.stderr.join("")).toContain("add --confirm uninstall");
    expect(io.asked).toEqual([]);
    expect(existsSync(home)).toBe(true);
    expect(backend.items.size).toBe(2);
  });

  it("refuses a home holding the user's home or without SyPi's layout, and never follows a temp symlink", async () => {
    const holding = scene();
    const user = holding.user;
    write(join(user, "state", "journal.sqlite"));
    const atUser = { ...holding.io, env: { ...holding.io.env, SYPI_HOME: user } };
    expect(await run(["--apply", "--confirm", "uninstall"], atUser, holding.deps)).toBe(1);
    expect(holding.io.stderr.join("")).toContain("holds your home folder");
    expect(existsSync(join(user, ".zshrc"))).toBe(true);

    const foreign = scene();
    const stranger = join(foreign.root, "stranger");
    write(join(stranger, "precious"));
    const atStranger = { ...foreign.io, env: { ...foreign.io.env, SYPI_HOME: stranger } };
    expect(await run(["--apply", "--confirm", "uninstall"], atStranger, foreign.deps)).toBe(1);
    expect(foreign.io.stderr.join("")).toContain("does not look like a SyPi home");
    expect(existsSync(join(stranger, "precious"))).toBe(true);
    expect(foreign.backend.items.size).toBe(2);

    const linked = scene();
    const outside = join(linked.root, "outside");
    write(join(outside, "precious"));
    symlinkSync(outside, join(linked.tmp, "sypi-mux-evil"));
    expect(await run(["--apply", "--confirm", "uninstall"], linked.io, linked.deps)).toBe(0);
    expect(existsSync(join(outside, "precious"))).toBe(true);
  });

  it("stops an idle runtime first, and deletes nothing while it is busy", async () => {
    const idle = scene();
    let up = true;
    const order: string[] = [];
    const runtime: RuntimeControl = {
      alive: () => up,
      retire: () => {
        order.push("retire");
        return Promise.resolve(undefined);
      },
      waitForExit: () => {
        up = false;
        order.push("exited");
        return Promise.resolve();
      },
    };
    expect(
      await run(["--apply", "--confirm", "uninstall"], idle.io, { ...idle.deps, runtime }),
    ).toBe(0);
    expect(order).toEqual(["retire", "exited"]);
    expect(existsSync(idle.home)).toBe(false);

    const busy = scene();
    const working: RuntimeControl = {
      alive: () => true,
      retire: () => Promise.resolve("a turn is running"),
      waitForExit: () => Promise.reject(new Error("not reached")),
    };
    expect(
      await run(["--apply", "--confirm", "uninstall"], busy.io, { ...busy.deps, runtime: working }),
    ).toBe(1);
    expect(busy.io.stderr.join("")).toContain("a turn is running");
    expect(existsSync(busy.home)).toBe(true);
    expect(busy.backend.items.size).toBe(2);

    const dead = scene();
    const asked: string[] = [];
    const gone: RuntimeControl = {
      alive: () => false,
      retire: () => {
        asked.push("retire");
        return Promise.resolve(undefined);
      },
      waitForExit: () => Promise.resolve(),
    };
    expect(
      await run(["--apply", "--confirm", "uninstall"], dead.io, { ...dead.deps, runtime: gone }),
    ).toBe(0);
    expect(asked).toEqual([]);
  });

  it("leaves a runtime a launcher is still connecting to, and deletes nothing", async () => {
    const starting = scene();
    const asked: string[] = [];
    const runtime: RuntimeControl = {
      alive: () => true,
      retire: () => {
        asked.push("retire");
        return Promise.resolve(undefined);
      },
      waitForExit: () => Promise.resolve(),
    };
    const held = acquirePrivateFileLock(join(starting.home, "state", "runtime-launch"));
    try {
      expect(
        await run(["--apply", "--confirm", "uninstall"], starting.io, {
          ...starting.deps,
          runtime,
        }),
      ).toBe(1);
    } finally {
      held.release();
    }
    expect(asked).toEqual([]);
    expect(starting.io.stderr.join("")).toContain("SyPi is starting in");
    expect(existsSync(starting.home)).toBe(true);
  });

  it.each([
    [["extra"], "takes no arguments"],
    [["--confirm", "uninstall"], "--confirm needs --apply"],
    [["--apply", "--confirm", "yes"], "--confirm takes the word uninstall"],
    [["--bogus"], "--bogus"],
  ])("exits 2 for %j", async (args, problem) => {
    const { io, home, deps } = scene();
    expect(await run(args, io, deps)).toBe(2);
    expect(io.stderr.join("")).toContain(problem);
    expect(existsSync(home)).toBe(true);
  });

  it("exits 2 for a relative SYPI_HOME rather than falling back to ~/.sypi", async () => {
    const { io, deps } = scene();
    expect(await run([], { ...io, env: { ...io.env, SYPI_HOME: "rel/home" } }, deps)).toBe(2);
    expect(io.stderr.join("")).toContain("SYPI_HOME must be an absolute path");
    expect(io.stdout).toEqual([]);
  });

  describe("ovnfs checkouts", () => {
    it("are not looked up when ovnfs was never used", async () => {
      const { io, deps, calls, root } = scene();
      expect(await run([], withState(io, join(root, "no-ovnfs")), deps)).toBe(0);
      expect(calls).toEqual([]);
      expect(io.text()).not.toContain("ovnfs");
    });

    it("are not looked up while the daemon is stopped, since any ovnfs command starts it", async () => {
      const { io, deps, calls, root } = scene();
      const state = join(root, "ovnfs");
      mkdirSync(state);
      // A socket file left by a daemon that is gone.
      writeFileSync(join(state, "admin.sock"), "");
      expect(await run([], withState(io, state), deps)).toBe(0);
      expect(calls).toEqual([]);
      expect(io.text()).toContain("ovnfs checkouts  not listed while ovnfs is stopped");
    });

    it("are listed from a running daemon, only those made for agents", async () => {
      const { io, deps, calls, root } = scene();
      const state = join(root, "ovnfs");
      mkdirSync(state);
      const daemon = createServer((socket) => socket.end());
      await new Promise<void>((done) => daemon.listen(join(state, "admin.sock"), done));
      try {
        expect(await run([], withState(io, state), deps)).toBe(0);
      } finally {
        await new Promise((done) => daemon.close(done));
      }
      expect(calls).toEqual(["ls --json"]);
      expect(io.text()).toContain(`${join(root, "cow")}  (ovnfs rm sypi-0123456789ab)`);
      expect(io.text()).not.toContain("ovnfs rm mine");
    });
  });
});

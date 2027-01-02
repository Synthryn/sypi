import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { setDeniedPaths } from "../../../../packages/runtime/src/tools/denied-paths.ts";
import { runOwnedCommand } from "../../../../packages/runtime/src/commands/process-runner.ts";
import {
  bwrapArguments,
  sandboxNotice,
  sandboxRefusal,
  sandboxed,
  sandboxedEnvironment,
  seatbeltProfile,
  setSandbox,
  setSandboxStateDirectory,
  systemHost,
  type SandboxHost,
} from "../../../../packages/runtime/src/commands/sandbox.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  setSandbox("off");
  setSandboxStateDirectory(undefined);
  setDeniedPaths([], "/");
});

const base = resolve(".cache");
mkdirSync(base, { recursive: true });
const fresh = () => realpathSync(mkdtempSync(join(base, "sandbox-")));
const available = systemHost.platform === "darwin" || systemHost.tool("bwrap") !== undefined;
// A checkout under a temp folder would make every folder here writable to the sandbox: leave out
// the temp folders that hold the checkout, so "outside the workspace" stays outside.
const outsideTemp: SandboxHost = {
  ...systemHost,
  exists: (path) => existsSync(path) && !base.startsWith(`${realpathSync(path)}/`),
};

async function run(root: string, executable: string, argv: string[]) {
  return runOwnedCommand({
    ...sandboxed({ executable, argv, cwd: root }, root),
    cwd: root,
    env: {},
    deadlineMs: 120_000,
    cleanupBudgetMs: 10_000,
    maxStdoutBytes: 1000,
    maxStderrBytes: 1000,
  });
}

const write = (root: string, target: string) =>
  run(root, realpathSync("/bin/sh"), ["-c", 'echo hi > "$1"', "sh", target]);

it.runIf(available)("workspace mode writes inside the workspace and nowhere else", async () => {
  const workspace = fresh();
  const sibling = fresh();
  try {
    setSandbox("workspace", outsideTemp);
    expect((await write(workspace, join(workspace, "in.txt"))).exitCode).toBe(0);
    expect(existsSync(join(workspace, "in.txt"))).toBe(true);
    expect((await write(workspace, join(sibling, "out.txt"))).exitCode).not.toBe(0);
    expect(existsSync(join(sibling, "out.txt"))).toBe(false);
    setSandbox("off");
    expect((await write(workspace, join(sibling, "out.txt"))).exitCode).toBe(0);
    expect(existsSync(join(sibling, "out.txt"))).toBe(true);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(sibling, { recursive: true, force: true });
  }
});

const host = (platform: NodeJS.Platform, tools: Record<string, string>): SandboxHost => ({
  platform,
  tool: (name) => tools[name],
  home: "/home/u",
  tmp: "/tmp",
  // No secret folders or service sockets: their mounts have their own tests.
  exists: (path) =>
    !/^(\/run\/|\/tmp\/\.X11-unix|\/home\/u\/\.(sypi|ssh|aws|gnupg|docker))|\/(tmux-|zellij-|\.screen|wezterm|server\.sock)/u.test(
      path,
    ),
  real: (path) => path,
  mkdir: () => {},
  create: () => {},
  isFolder: () => true,
  probe: () => undefined,
});

it("refuses commands when the platform tool is missing, and not when it is present or off", () => {
  expect(sandboxRefusal("workspace", host("linux", {}))).toMatch(/bubblewrap/u);
  expect(sandboxRefusal("workspace", host("linux", {}))).toContain('runtime.sandbox "workspace"');
  expect(sandboxRefusal("workspace", host("darwin", {}))).toMatch(/sandbox-exec/u);
  expect(sandboxRefusal("workspace", host("win32", {}))).toMatch(/not supported/u);
  expect(sandboxRefusal("workspace", host("linux", { bwrap: "/usr/bin/bwrap" }))).toBeUndefined();
  expect(sandboxRefusal("off", host("linux", {}))).toBeUndefined();
});

it("wraps a command in bwrap with the workspace writable and the rest read-only", () => {
  const command = { executable: "/bin/ls", argv: ["-l"], cwd: "/ws" };
  const wrapped = sandboxed(
    command,
    "/ws",
    "workspace",
    host("linux", { bwrap: "/usr/bin/bwrap" }),
  );
  expect(wrapped.executable).toBe("/usr/bin/bwrap");
  expect(wrapped.argv).toEqual([
    ...bwrapArguments(["/ws", "/tmp", "/var/tmp", "/home/u/.cache", "/home/u/.npm"], "/ws"),
    "/bin/ls",
    "-l",
  ]);
  expect(wrapped.argv.join(" ")).toContain("--ro-bind / /");
  expect(wrapped.argv).toContain("--die-with-parent");
  expect(wrapped.argv).toContain("--new-session");
  expect(sandboxed(command, "/ws", "off", host("linux", {}))).toBe(command);
});

it("auto sandboxes like workspace where the tool exists and runs unsandboxed where it does not", () => {
  const command = { executable: "/bin/ls", argv: [], cwd: "/ws" };
  const linux = host("linux", { bwrap: "/usr/bin/bwrap" });
  expect(sandboxRefusal("auto", host("linux", {}))).toBeUndefined();
  expect(sandboxRefusal("auto", host("win32", {}))).toBeUndefined();
  expect(sandboxed(command, "/ws", "auto", host("linux", {}))).toBe(command);
  expect(sandboxed(command, "/ws", "auto", host("win32", {}))).toBe(command);
  expect(sandboxed(command, "/ws", "auto", linux)).toEqual(
    sandboxed(command, "/ws", "workspace", linux),
  );
  expect(sandboxRefusal("readonly", host("linux", {}))).toContain('runtime.sandbox "readonly"');
});

it("readonly leaves the workspace and git directories out of the writable folders", () => {
  const command = { executable: "/bin/ls", argv: [], cwd: "/ws" };
  const linux = host("linux", { bwrap: "/usr/bin/bwrap" });
  const wrapped = sandboxed(command, "/ws", "readonly", linux);
  expect(wrapped.argv).toEqual([
    ...bwrapArguments(["/tmp", "/var/tmp", "/home/u/.cache", "/home/u/.npm"], "/ws", {
      readOnly: ["/ws"],
    }),
    "/bin/ls",
  ]);
  expect(wrapped.argv.filter((arg) => arg === "--bind")).toHaveLength(4);
});

it("blocks the network only when asked, in both tools", () => {
  const command = { executable: "/bin/ls", argv: [], cwd: "/ws" };
  const linux = host("linux", { bwrap: "/usr/bin/bwrap" });
  expect(sandboxed(command, "/ws", "workspace", linux, "block").argv).toContain("--unshare-net");
  expect(sandboxed(command, "/ws", "workspace", linux, "allow").argv).not.toContain(
    "--unshare-net",
  );
  expect(seatbeltProfile(["/ws"], { blockNetwork: true })).toContain("(deny network*)");
  expect(seatbeltProfile(["/ws"])).not.toContain("network");
  expect(sandboxed(command, "/ws", "off", linux, "block")).toBe(command);
});

/** A Linux host where every path exists, and `files` are not folders. */
const linuxWith = (over: Partial<SandboxHost> = {}, files: string[] = []): SandboxHost => ({
  ...host("linux", { bwrap: "/usr/bin/bwrap" }),
  exists: () => true,
  isFolder: (path) => !files.includes(path),
  ...over,
});

/** The argument list as text, and where a run of arguments starts in it. */
function mounts(
  on: SandboxHost,
  cwd: string,
  net: "allow" | "block" = "allow",
  mode = "workspace",
) {
  const { argv } = sandboxed(
    { executable: "/bin/ls", argv: [], cwd },
    cwd,
    mode as "workspace",
    on,
    net,
  );
  return { argv, at: (args: string) => ` ${argv.join(" ")} `.indexOf(` ${args} `) };
}

it("gives the command its own process, IPC and user namespaces and a /dev of its own", () => {
  const { argv, at } = mounts(linuxWith(), "/dev/shm/ws");
  for (const flag of ["--unshare-pid", "--unshare-ipc", "--unshare-user-try", "--proc /proc"])
    expect(at(flag)).toBeGreaterThan(-1);
  // The machine's own holds the person's terminals; a workspace below it is bound back in.
  expect(at("--dev /dev")).toBeGreaterThan(at("--ro-bind / /"));
  expect(argv).not.toContain("--dev-bind");
  expect(at("--bind /dev/shm/ws /dev/shm/ws")).toBeGreaterThan(at("--dev /dev"));
});

it("covers SyPi's home, its state folder and the secret folders, showing what commands use", () => {
  setSandboxStateDirectory("/state");
  const { at } = mounts(linuxWith(), "/ws");
  for (const folder of ["/home/u/.ssh", "/home/u/.aws", "/home/u/.gnupg", "/state"])
    expect(at(`--perms 0000 --tmpfs ${folder}`)).toBeGreaterThan(-1);
  const home = at("--perms 0111 --tmpfs /home/u/.sypi");
  expect(home).toBeGreaterThan(-1);
  expect(at("--ro-bind /home/u/.sypi/skills /home/u/.sypi/skills")).toBeGreaterThan(home);
  expect(at("--remount-ro /home/u/.ssh")).toBeGreaterThan(home);
});

it("keeps a workspace usable below a hidden folder, and a hidden folder hidden inside the workspace", () => {
  setSandbox("workspace", linuxWith(), "allow", { hiddenFolders: ["/top", "/top/ws/private"] });
  const { at } = mounts(linuxWith(), "/top/ws");
  const cover = at("--perms 0111 --tmpfs /top");
  // The last bind of the workspace is the one that counts.
  const workspace = ` ${mounts(linuxWith(), "/top/ws").argv.join(" ")} `.lastIndexOf(
    " --bind /top/ws /top/ws ",
  );
  expect(cover).toBeGreaterThan(-1);
  expect(workspace).toBeGreaterThan(cover);
  expect(at("--perms 0000 --tmpfs /top/ws/private")).toBeGreaterThan(workspace);
  // readonly still shows the workspace, without writes.
  const readonly = mounts(linuxWith(), "/top/ws", "allow", "readonly");
  expect(readonly.at("--ro-bind /top/ws /top/ws")).toBeGreaterThan(-1);
});

it("leaves ~/.ssh readable only with the git-over-ssh opt-out, and names it when git's ssh fails", () => {
  const on = linuxWith();
  setSandbox("workspace", on);
  const closed = mounts(on, "/ws");
  expect(closed.at("--tmpfs /home/u/.ssh")).toBeGreaterThan(-1);
  const plain = { GIT_SSH_COMMAND: "ssh -o BatchMode=yes" };
  const wrapper = String(sandboxedEnvironment(plain)["GIT_SSH_COMMAND"]);
  const ask = (configured?: string) =>
    spawnSync(
      "/bin/sh",
      ["-c", `ssh() { return 255; }; mine() { echo "mine $*"; }; ${wrapper} "$@"`, "sh", "a host"],
      {
        cwd: tmpdir(),
        encoding: "utf8",
        env: {
          PATH: process.env["PATH"],
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
          ...(configured && { GIT_CONFIG_PARAMETERS: `'core.sshCommand=${configured}'` }),
        },
      },
    );
  const said = ask();
  expect(said.status).toBe(255);
  expect(said.stderr).toContain("runtime.sandboxGitOverSsh");
  expect(ask("mine -i /keys/id").stdout).toBe("mine -i /keys/id -o BatchMode=yes a host\n");
  setSandbox("workspace", on, "allow", { gitOverSsh: true });
  const open = mounts(on, "/ws");
  expect(open.at("--tmpfs /home/u/.ssh")).toBe(-1);
  expect(sandboxedEnvironment(plain)).toEqual(plain);
});

it("names the git-over-ssh opt-out on macOS too, and keeps an ssh command something else chose", () => {
  const mac: SandboxHost = {
    ...host("darwin", { "sandbox-exec": "/usr/bin/sandbox-exec" }),
    exists: () => true,
  };
  setSandbox("workspace", mac);
  expect(sandboxedEnvironment({})["GIT_SSH_COMMAND"]).toContain("runtime.sandboxGitOverSsh");
  for (const chosen of [{ GIT_SSH_COMMAND: "ssh -i /keys/deploy" }, { GIT_SSH: "/opt/ssh" }])
    expect(sandboxedEnvironment(chosen)).toEqual(chosen);
  setSandbox("off", mac);
  expect(sandboxedEnvironment({})).toEqual({});
});

it("hides service sockets whatever the network setting, and the ssh agent with the network", () => {
  vi.stubEnv("XDG_RUNTIME_DIR", "/run/user/1000x");
  vi.stubEnv("SSH_AUTH_SOCK", "/run/user/1000x/agent.sock");
  const on = linuxWith({}, ["/run/docker.sock", "/run/user/1000x/agent.sock"]);
  const blocked = mounts(on, "/ws", "block");
  expect(blocked.at("--tmpfs /run/user/1000x")).toBeGreaterThan(-1);
  expect(blocked.at("--ro-bind /dev/null /run/docker.sock")).toBeGreaterThan(-1);
  // Nothing can be mounted inside a folder that is already empty and read-only.
  expect(blocked.at("--ro-bind /dev/null /run/user/1000x/agent.sock")).toBe(-1);
  const allowed = mounts(on, "/ws");
  expect(allowed.at("--ro-bind /dev/null /run/docker.sock")).toBeGreaterThan(-1);
  expect(allowed.at("--tmpfs /run/user/1000x")).toBeGreaterThan(-1);
  vi.stubEnv("SSH_AUTH_SOCK", "/agent.sock");
  const agent = linuxWith({}, ["/agent.sock"]);
  expect(mounts(agent, "/ws").at("--ro-bind /dev/null /agent.sock")).toBe(-1);
  expect(mounts(agent, "/ws", "block").at("--ro-bind /dev/null /agent.sock")).toBeGreaterThan(-1);
});

it("mounts each folder that holds a hidden one, so it cannot be renamed", () => {
  setSandbox("workspace", linuxWith(), "allow", { hiddenFolders: ["/ws/a/b/private"] });
  const { at } = mounts(linuxWith(), "/ws");
  const [a, b] = [at("--bind /ws/a /ws/a"), at("--bind /ws/a/b /ws/a/b")];
  expect(a).toBeGreaterThan(at("--bind /ws /ws"));
  expect(b).toBeGreaterThan(a);
  expect(at("--perms 0000 --tmpfs /ws/a/b/private")).toBeGreaterThan(b);
});

it("tries every bwrap option it later uses, so an old bwrap counts as missing", () => {
  const old = linuxWith({
    probe: (_tool, argv) =>
      ["--perms", "--remount-ro"].some((option) => argv.includes(option))
        ? "bwrap: Unknown option --perms"
        : undefined,
  });
  expect(sandboxRefusal("workspace", old)).toContain("Unknown option --perms");
});

it("covers the programs the deny list names outright", () => {
  vi.stubEnv("PATH", "/opt/bin");
  const on = linuxWith({}, ["/opt/bin/curl", "/usr/bin/curl", "/opt/bin/git"]);
  setSandbox("workspace", on, "allow", { deny: ["curl => no downloads", "git push"] });
  const { at } = mounts(on, "/ws");
  expect(at("--ro-bind /dev/null /opt/bin/curl")).toBeGreaterThan(-1);
  expect(at("--ro-bind /dev/null /usr/bin/curl")).toBeGreaterThan(-1);
  expect(at("/opt/bin/git")).toBe(-1);
});

it("treats a sandbox that cannot start as missing, says so, and tests it once", () => {
  let runs = 0;
  const broken = linuxWith({
    probe: () => {
      runs += 1;
      return "bwrap: No permissions to create new namespace";
    },
  });
  setSandbox("auto", broken);
  const command = { executable: "/bin/ls", argv: [], cwd: "/ws" };
  expect(sandboxed(command, "/ws")).toBe(command);
  expect(sandboxNotice()).toContain("without a sandbox");
  expect(sandboxNotice()).toContain("No permissions to create new namespace");
  expect(runs).toBe(1);
  expect(sandboxRefusal("workspace", broken)).toContain("No permissions");
  expect(() => sandboxed(command, "/ws", "workspace", broken)).toThrow(/No permissions/u);
  setSandbox("auto", linuxWith());
  expect(sandboxNotice()).toBeUndefined();
});

it("never drops a network block: auto refuses where it cannot sandbox", () => {
  const command = { executable: "/bin/ls", argv: [], cwd: "/ws" };
  const bare = host("linux", {});
  expect(() => sandboxed(command, "/ws", "auto", bare, "block")).toThrow(/sandboxNetwork/u);
  expect(sandboxNotice("auto", bare, "block")).toContain("commands are refused");
  expect(sandboxNotice("off", bare, "block")).toBeUndefined();
});

it.runIf(process.platform === "darwin")(
  "hides a secret folder around the workspace but not the workspace, with the real Seatbelt",
  async () => {
    const top = fresh();
    const root = join(top, "ws");
    mkdirSync(join(root, "private"), { recursive: true });
    writeFileSync(join(top, "key"), "fake-outer");
    writeFileSync(join(root, "private", "key"), "fake-inner");
    writeFileSync(join(root, "mine"), "workspace-file");
    try {
      setSandbox("workspace", systemHost, "allow", {
        hiddenFolders: [top, join(root, "private")],
      });
      const result = await sh(
        root,
        `cat mine && echo ok > new && cat new; cat ../key private/key; echo x > ../key; true`,
      );
      const read = Buffer.from(result.stdout).toString();
      expect(read).toContain("workspace-file");
      expect(read).toContain("ok");
      expect(read).not.toContain("fake-");
      expect(readFileSync(join(top, "key"), "utf8")).toBe("fake-outer");
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  },
);

it("escapes folder names in the Seatbelt profile", () => {
  expect(seatbeltProfile(['/a"b'])).toContain('(subpath "/a\\"b")');
});

it("keeps git's exec vectors read-only after the writable binds, and masks denied paths after them", () => {
  const args = bwrapArguments(["/ws", "/ws/.git"], "/ws", {
    readOnly: ["/ws/.git/hooks", "/ws/.git/config"],
    hidden: ["/ws/secret", "/ws/key.pem"],
    isFolder: (path) => path === "/ws/secret",
  });
  const at = (...pair: string[]) =>
    args.findIndex((_, i) => pair.every((v, j) => args[i + j] === v));
  expect(at("--bind", "/ws/.git", "/ws/.git")).toBeGreaterThan(-1);
  expect(at("--ro-bind", "/ws/.git/hooks", "/ws/.git/hooks")).toBeGreaterThan(
    at("--bind", "/ws/.git", "/ws/.git"),
  );
  expect(at("--tmpfs", "/ws/secret")).toBeGreaterThan(
    at("--ro-bind", "/ws/.git/config", "/ws/.git/config"),
  );
  expect(at("--ro-bind", "/dev/null", "/ws/key.pem")).toBeGreaterThan(-1);
  // A denied folder is unreadable and cannot take writes that silently vanish.
  expect(at("--perms", "0000", "--tmpfs", "/ws/secret")).toBeGreaterThan(-1);
  expect(at("--remount-ro", "/ws/secret")).toBeGreaterThan(at("--tmpfs", "/ws/secret"));
});

it("orders the Seatbelt denies after the allow", () => {
  const profile = seatbeltProfile(["/ws"], {
    readOnly: ["/ws/.git/hooks"],
    hidden: ["/ws/secret"],
  });
  expect(profile.indexOf('(deny file-write* (subpath "/ws/.git/hooks"))')).toBeGreaterThan(
    profile.indexOf("(allow file-write*"),
  );
  expect(profile.indexOf('(deny file-read* file-write* (subpath "/ws/secret"))')).toBeGreaterThan(
    profile.indexOf('(subpath "/ws/.git/hooks")'),
  );
  expect(profile).toContain("(deny appleevent-send)");
});

it("denies renames of pinned folders by name after the allow", () => {
  const profile = seatbeltProfile(["/ws"], { pinned: ["/ws/.git"] });
  expect(profile.indexOf('(deny file-write* (literal "/ws/.git"))')).toBeGreaterThan(
    profile.indexOf("(allow file-write*"),
  );
});

const gitEnv = {
  PATH: process.env["PATH"] ?? "/usr/bin:/bin",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

async function sh(root: string, script: string, cwd = root) {
  const command = sandboxed({ executable: "/bin/sh", argv: ["-c", script], cwd }, root);
  return runOwnedCommand({
    ...command,
    cwd,
    env: gitEnv,
    deadlineMs: 120_000,
    maxStdoutBytes: 4000,
    maxStderrBytes: 4000,
  });
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, env: gitEnv, stdio: "pipe" });

function repo() {
  const root = fresh();
  git(root, "init", "-q");
  git(root, "commit", "-q", "--allow-empty", "-m", "init");
  return root;
}

const commitAndProtect = () =>
  `echo a > f && git add f && git commit -q -m c && git log --oneline | wc -l | grep -q 2`;
const hookAttack = (gitDir: string) => `echo '#!/bin/sh' > ${gitDir}/hooks/post-commit`;
const configAttack = (gitDir: string) => `echo '[core]' >> ${gitDir}/config`;

it.runIf(available)(
  "git works in workspace mode but its hooks and config stay read-only",
  async () => {
    const root = repo();
    try {
      setSandbox("workspace");
      const ok = await sh(root, commitAndProtect());
      expect(ok.exitCode).toBe(0);
      expect((await sh(root, hookAttack(".git"))).exitCode).not.toBe(0);
      expect(existsSync(join(root, ".git/hooks/post-commit"))).toBe(false);
      const config = readFileSync(join(root, ".git/config"), "utf8");
      expect((await sh(root, configAttack(".git"))).exitCode).not.toBe(0);
      expect(readFileSync(join(root, ".git/config"), "utf8")).toBe(config);
      expect((await sh(root, "echo x > .git/other && rm .git/other")).exitCode).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.runIf(available)(
  "git works in a worktree copy and in a subfolder, with the same exec vectors read-only",
  async () => {
    const main = repo();
    const copy = join(fresh(), "wt");
    try {
      git(main, "worktree", "add", "-q", copy);
      const real = realpathSync(copy);
      const gitDir = join(realpathSync(main), ".git");
      setSandbox("workspace");
      expect((await sh(real, commitAndProtect())).exitCode).toBe(0);
      expect((await sh(real, hookAttack(gitDir))).exitCode).not.toBe(0);
      expect((await sh(real, configAttack(gitDir))).exitCode).not.toBe(0);
      const linked = execFileSync("git", ["rev-parse", "--git-dir"], { cwd: real, env: gitEnv })
        .toString()
        .trim();
      expect((await sh(real, `echo '[core]' > ${linked}/config.worktree`)).exitCode).not.toBe(0);
      expect((await sh(real, "echo gitdir: /elsewhere > .git")).exitCode).not.toBe(0);
      expect((await sh(real, "echo x > ok.txt")).exitCode).toBe(0);

      const sub = join(main, "pkg");
      mkdirSync(sub);
      expect((await sh(sub, "echo b > g && git add g && git commit -q -m s")).exitCode).toBe(0);
      expect((await sh(sub, hookAttack(gitDir))).exitCode).not.toBe(0);
    } finally {
      rmSync(main, { recursive: true, force: true });
      rmSync(join(copy, ".."), { recursive: true, force: true });
    }
  },
);

it.runIf(available)(
  "a worktree's .git file stays read-only after a command broke its repository",
  async () => {
    const main = repo();
    const copy = join(fresh(), "wt");
    try {
      git(main, "worktree", "add", "-q", copy);
      const real = realpathSync(copy);
      const pointer = readFileSync(join(real, ".git"), "utf8");
      const gitDir = join(realpathSync(main), ".git", "worktrees", "wt");
      setSandbox("workspace");
      expect((await sh(real, `mv ${gitDir}/HEAD ${gitDir}/gone`)).exitCode).toBe(0);
      expect((await sh(real, "echo gitdir: /elsewhere > .git")).exitCode).not.toBe(0);
      expect((await sh(real, "rm -f .git && mkdir .git")).exitCode).not.toBe(0);
      expect(readFileSync(join(real, ".git"), "utf8")).toBe(pointer);
    } finally {
      rmSync(main, { recursive: true, force: true });
      rmSync(join(copy, ".."), { recursive: true, force: true });
    }
  },
);

it.runIf(available)(
  "hooks and config stay read-only after a command took the HEAD of a repository in the workspace",
  async () => {
    const [root, main] = [fresh(), repo()];
    try {
      git(root, "init", "-q", "--separate-git-dir", join(root, ".bare"));
      const module = join(main, ".git", "modules", "m");
      git(main, "init", "-q", "--bare", module);
      setSandbox("workspace");
      for (const [workspace, gitDir] of [
        [root, ".bare"],
        [main, ".git/modules/m"],
      ] as const) {
        // Kept outside the git folder: `mv` of that folder, tried below, copies across a mount point
        // (GNU mv under bubblewrap) and then empties what it may, a kept-aside HEAD with it.
        expect((await sh(workspace, `mv ${gitDir}/HEAD gone`)).exitCode).toBe(0);
        const config = readFileSync(join(workspace, gitDir, "config"), "utf8");
        expect((await sh(workspace, configAttack(gitDir))).exitCode).not.toBe(0);
        expect((await sh(workspace, hookAttack(gitDir))).exitCode).not.toBe(0);
        expect((await sh(workspace, `mv ${gitDir} moved`)).exitCode).not.toBe(0);
        expect(readFileSync(join(workspace, gitDir, "config"), "utf8")).toBe(config);
        expect((await sh(workspace, `mv gone ${gitDir}/HEAD`)).exitCode).toBe(0);
      }
    } finally {
      for (const path of [root, main]) rmSync(path, { recursive: true, force: true });
    }
  },
);

it.runIf(available)(
  "a file planted beside a submodule's git folder does not take its protection away",
  async () => {
    const root = repo();
    try {
      const module = ".git/modules/vendor/lib";
      git(root, "init", "-q", "--bare", join(root, module));
      setSandbox("workspace");
      for (const name of ["HEAD", "config"]) {
        await sh(root, `touch .git/modules/vendor/${name}`);
        expect((await sh(root, configAttack(module))).exitCode).not.toBe(0);
        expect((await sh(root, hookAttack(module))).exitCode).not.toBe(0);
        rmSync(join(root, ".git/modules/vendor", name), { force: true });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.runIf(available)(
  "a submodule stays protected below a planted file and one of git's own folder names",
  async () => {
    const root = repo();
    try {
      const module = ".git/modules/vendor/objects/lib";
      git(root, "init", "-q", "--bare", join(root, module));
      git(root, "config", "submodule.vendor/objects/lib.url", "/nowhere");
      setSandbox("workspace");
      await sh(root, "touch .git/modules/vendor/HEAD");
      const config = readFileSync(join(root, module, "config"), "utf8");
      expect((await sh(root, configAttack(module))).exitCode).not.toBe(0);
      expect((await sh(root, hookAttack(module))).exitCode).not.toBe(0);
      expect(readFileSync(join(root, module, "config"), "utf8")).toBe(config);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.runIf(available)(
  "a submodule's .git file, new hooks folder and linked worktrees cannot be repointed",
  async () => {
    const [root, source] = [repo(), repo()];
    const copy = `${root}-lib-wt`;
    try {
      git(root, "-c", "protocol.file.allow=always", "submodule", "add", "-q", source, "lib");
      git(join(root, "lib"), "worktree", "add", "-q", "--detach", copy);
      const module = join(root, ".git/modules/lib");
      rmSync(join(module, "hooks"), { recursive: true, force: true });
      const linked = `${module}/worktrees/${basename(copy)}`;
      setSandbox("workspace");
      const pointer = readFileSync(join(root, "lib/.git"), "utf8");
      expect((await sh(root, "echo 'gitdir: ../evil' > lib/.git")).exitCode).not.toBe(0);
      expect((await sh(root, "mv lib old && mkdir lib")).exitCode).not.toBe(0);
      expect(readFileSync(join(root, "lib/.git"), "utf8")).toBe(pointer);
      const hook = `mkdir -p ${module}/hooks; echo x > ${module}/hooks/post-commit`;
      expect((await sh(root, hook)).exitCode).not.toBe(0);
      for (const name of ["commondir", "gitdir"])
        expect((await sh(root, `echo /evil > ${linked}/${name}`)).exitCode).not.toBe(0);
      const work = "cd lib && echo a > f && git add f && git commit -q -m c";
      expect((await sh(root, work)).exitCode).toBe(0);
    } finally {
      for (const path of [root, source, copy]) rmSync(path, { recursive: true, force: true });
    }
  },
);

it.runIf(available)("a planted submodule config cannot open a folder outside", async () => {
  const [root, outside] = [repo(), fresh()];
  try {
    const module = join(root, ".git/modules/x");
    mkdirSync(module, { recursive: true });
    writeFileSync(join(module, "config"), `[core]\n\tworktree = ${outside}\n`);
    setSandbox("workspace");
    const command = sandboxed({ executable: "/bin/sh", argv: ["-c", "true"], cwd: root }, root);
    expect(command.argv.join("\n")).not.toContain(outside);
  } finally {
    for (const path of [root, outside]) rmSync(path, { recursive: true, force: true });
  }
});

it.runIf(available)("a stopped rebase in a submodule can be aborted and finished", async () => {
  const [root, source] = [repo(), repo()];
  try {
    git(root, "-c", "protocol.file.allow=always", "submodule", "add", "-q", source, "lib");
    const lib = join(root, "lib");
    const commit = (text: string) => {
      writeFileSync(join(lib, "clash"), text);
      git(lib, "add", "clash");
      git(lib, "commit", "-q", "-m", text);
    };
    git(lib, "checkout", "-q", "-b", "one");
    commit("one");
    git(lib, "checkout", "-q", "-b", "two", "HEAD~1");
    commit("two");
    setSandbox("workspace");
    const state = join(root, ".git/modules/lib/rebase-merge");
    for (const end of ["git rebase --abort", "git rebase --skip"]) {
      expect((await sh(root, "cd lib && git rebase one")).exitCode).not.toBe(0);
      expect(existsSync(state)).toBe(true);
      expect((await sh(root, `cd lib && ${end}`)).exitCode).toBe(0);
      expect(existsSync(state)).toBe(false);
    }
  } finally {
    for (const path of [root, source]) rmSync(path, { recursive: true, force: true });
  }
});

// Root reads a folder of mode 000 all the same, so there is nothing to refuse.
const modesBind = process.getuid?.() !== 0;

it.runIf(available && modesBind)(
  "a git folder made unreadable refuses the next command",
  async () => {
    const root = repo();
    try {
      setSandbox("workspace");
      expect((await sh(root, "mkdir -p .git/modules/x && chmod 000 .git/modules/x")).exitCode).toBe(
        0,
      );
      // macOS keeps a command from doing the same to the two folders above it.
      for (const folder of [".git/modules/x", ".git/modules", ".git"]) {
        chmodSync(join(root, folder), 0o000);
        expect(() => sandboxed({ executable: "/bin/sh", argv: [], cwd: root }, root)).toThrow(
          "cannot read all of the git folder",
        );
        chmodSync(join(root, folder), 0o700);
      }
      expect((await sh(root, "true")).exitCode).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.runIf(available)(
  "a .git link or file does not open a folder that is no repository",
  async () => {
    const outside = fresh();
    try {
      setSandbox("workspace");
      for (const plant of [`ln -s ${outside} .git`, `echo gitdir: ${outside} > .git`]) {
        const root = fresh();
        try {
          expect((await sh(root, plant)).exitCode).toBe(0);
          expect((await sh(root, `echo x > ${outside}/planted`)).exitCode).not.toBe(0);
          expect(existsSync(join(outside, "planted"))).toBe(false);
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  },
);

it.runIf(available)(
  "a commondir planted in a plain .git folder does not open the folder it names",
  async () => {
    const [root, outside] = [fresh(), fresh()];
    try {
      setSandbox("workspace");
      expect((await sh(root, `mkdir .git && echo ${outside} > .git/commondir`)).exitCode).toBe(0);
      expect((await sh(root, `echo x > ${outside}/planted`)).exitCode).not.toBe(0);
      expect(existsSync(join(outside, "planted"))).toBe(false);
    } finally {
      for (const path of [root, outside]) rmSync(path, { recursive: true, force: true });
    }
  },
);

it.runIf(available)(
  "the git folder cannot be swapped for a copy, and a worktree's pointers are read-only",
  async () => {
    const main = repo();
    const copy = join(fresh(), "wt");
    try {
      git(main, "worktree", "add", "-q", copy);
      const real = realpathSync(copy);
      const common = join(realpathSync(main), ".git");
      const swap = "cp -R .git .g && mv .git .old && mv .g .git";
      setSandbox("workspace");
      expect((await sh(main, swap)).exitCode).not.toBe(0);
      expect(existsSync(join(main, ".old"))).toBe(false);
      expect((await sh(main, "mkdir d && mv d e && echo x > e/f")).exitCode).toBe(0);
      for (const name of ["commondir", "gitdir"]) {
        const file = join(common, "worktrees", "wt", name);
        const before = readFileSync(file, "utf8");
        expect((await sh(real, `echo /x > ${file}`)).exitCode).not.toBe(0);
        expect(readFileSync(file, "utf8")).toBe(before);
      }
      // The checkout record beside a worktree, here inside the writable workspace.
      git(main, "worktree", "add", "-q", join(main, "kid"));
      writeFileSync(join(main, "kid.checkout"), "kept\n");
      expect((await sh(main, "echo /x > kid.checkout")).exitCode).not.toBe(0);
      const moved = `mv ${common}/worktrees ${common}/w2`;
      expect((await sh(real, moved)).exitCode).not.toBe(0);
      expect((await sh(real, `echo x > ${common}/worktrees/wt/free`)).exitCode).toBe(0);
    } finally {
      rmSync(main, { recursive: true, force: true });
      rmSync(join(copy, ".."), { recursive: true, force: true });
    }
  },
);

it.runIf(available)(
  "another worktree's pointers are read-only from the main repository and from a sibling",
  async () => {
    const main = repo();
    const one = join(fresh(), "one");
    const two = join(fresh(), "two");
    try {
      git(main, "worktree", "add", "-q", one);
      git(main, "worktree", "add", "-q", two);
      const common = join(realpathSync(main), ".git", "worktrees");
      setSandbox("workspace");
      for (const cwd of [main, realpathSync(one)]) {
        const target = cwd === main ? "one" : "two";
        for (const name of ["commondir", "gitdir", "config.worktree"]) {
          const file = join(common, target, name);
          const before = existsSync(file) ? readFileSync(file, "utf8") : undefined;
          expect((await sh(cwd, `echo /x > ${file}`)).exitCode, `${cwd} ${name}`).not.toBe(0);
          expect(existsSync(file) ? readFileSync(file, "utf8") : undefined).toBe(before);
        }
        expect((await sh(cwd, `mv ${common}/${target} ${common}/moved`)).exitCode).not.toBe(0);
        expect((await sh(cwd, `mv ${common} ${common}-moved`)).exitCode).not.toBe(0);
        expect((await sh(cwd, "echo x > ok.txt")).exitCode).toBe(0);
        expect((await sh(cwd, `echo x > ${common}/${target}/free`)).exitCode).toBe(0);
      }
    } finally {
      rmSync(main, { recursive: true, force: true });
      rmSync(join(one, ".."), { recursive: true, force: true });
      rmSync(join(two, ".."), { recursive: true, force: true });
    }
  },
);

it.runIf(available)(
  "submodule git folders and a hooks path inside the workspace are read-only",
  async () => {
    const root = repo();
    try {
      const module = join(root, ".git", "modules", "m");
      mkdirSync(join(module, "hooks"), { recursive: true });
      writeFileSync(join(module, "HEAD"), "ref: refs/heads/main\n");
      writeFileSync(join(module, "config"), "[core]\n");
      mkdirSync(join(root, "myhooks"));
      mkdirSync(join(root, "other"));
      git(root, "config", "core.hooksPath", "myhooks");
      setSandbox("workspace");
      expect(
        (await sh(root, "echo '#!/bin/sh' > .git/modules/m/hooks/post-commit")).exitCode,
      ).not.toBe(0);
      expect((await sh(root, "echo '[core]' >> .git/modules/m/config")).exitCode).not.toBe(0);
      expect((await sh(root, "echo '#!/bin/sh' > myhooks/post-commit")).exitCode).not.toBe(0);
      expect(existsSync(join(root, "myhooks", "post-commit"))).toBe(false);
      expect((await sh(root, "echo x > other/f && echo x > .git/modules/m/free")).exitCode).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.runIf(available)(
  "plain denied folders and files are neither readable nor writable",
  async () => {
    const root = fresh();
    try {
      mkdirSync(join(root, "secret"));
      writeFileSync(join(root, "secret", "a.txt"), "top");
      writeFileSync(join(root, "key.pem"), "top");
      writeFileSync(join(root, "open.txt"), "ok");
      setDeniedPaths(["secret", "key.pem"], root);
      setSandbox("workspace");
      expect((await sh(root, "cat open.txt")).exitCode).toBe(0);
      expect((await sh(root, "echo y > open2.txt")).exitCode).toBe(0);
      for (const script of [
        "cat secret/a.txt",
        "echo y > secret/b.txt",
        "cat key.pem",
        "echo y > key.pem",
      ]) {
        const result = await sh(root, script);
        expect(result.exitCode, script).not.toBe(0);
      }
      expect(readFileSync(join(root, "key.pem"), "utf8")).toBe("top");
      expect(existsSync(join(root, "secret", "b.txt"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.runIf(systemHost.platform === "darwin")(
  "launchd job submission cannot write outside the sandbox",
  async () => {
    const root = fresh();
    const outside = fresh();
    try {
      setSandbox("workspace");
      const result = await sh(
        root,
        `launchctl submit -l sypi.sandbox.test -- /usr/bin/touch ${outside}/x`,
      );
      // A job launchd never took cannot run later.
      expect(() =>
        execFileSync("launchctl", ["list", "sypi.sandbox.test"], { stdio: "ignore" }),
      ).toThrow("Command failed");
      expect(existsSync(join(outside, "x"))).toBe(false);
      expect(result.exitCode).not.toBe(0);
      expect((await sh(root, "touch inside")).exitCode).toBe(0);
    } finally {
      try {
        execFileSync("launchctl", ["remove", "sypi.sandbox.test"], { stdio: "ignore" });
      } catch {
        // Never submitted.
      }
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  },
);

const security = (...args: string[]) =>
  execFileSync("/usr/bin/security", args, { encoding: "utf8", stdio: "pipe" });

const listen = (path: string) =>
  new Promise<ReturnType<typeof createServer>>((done) => {
    const server = createServer((socket) => socket.end());
    server.listen(path, () => done(server));
  });

it.runIf(systemHost.platform === "darwin")(
  "an app a command wrote cannot be opened outside the sandbox",
  async () => {
    const root = fresh();
    const outside = fresh();
    const program = join(root, "X.app", "Contents", "MacOS", "X");
    try {
      mkdirSync(join(program, ".."), { recursive: true });
      writeFileSync(program, `#!/bin/sh\ntouch '${outside}/ran'\n`, { mode: 0o755 });
      writeFileSync(
        join(root, "X.app", "Contents", "Info.plist"),
        `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>X</string><key>CFBundleIdentifier</key><string>sypi.sandbox.test.x</string><key>LSBackgroundOnly</key><true/></dict></plist>`,
      );
      setSandbox("workspace");
      // Waits for the app, so one that did start has left its mark.
      expect((await sh(root, "open -W -g -n X.app")).exitCode).not.toBe(0);
      expect(existsSync(join(outside, "ran"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  },
);

it.runIf(systemHost.platform === "darwin")("a command cannot read a Keychain item", async () => {
  const root = fresh();
  const keychain = join(root, "t.keychain-db");
  try {
    // Never added to the search list: named outright in each call.
    security("create-keychain", "-p", "made-up", keychain);
    security("unlock-keychain", "-p", "made-up", keychain);
    security("add-generic-password", "-s", "sypi-test", "-a", "a", "-w", "fake-item", keychain);
    const read = `security find-generic-password -s sypi-test -w ${keychain}`;
    setSandbox("off");
    expect(Buffer.from((await sh(root, read)).stdout).toString()).toContain("fake-item");
    setSandbox("workspace");
    const result = await sh(root, read);
    expect(result.exitCode).not.toBe(0);
    expect(Buffer.from(result.stdout).toString()).not.toContain("fake-item");
  } finally {
    try {
      security("delete-keychain", keychain);
    } catch {
      // Never created.
    }
    rmSync(root, { recursive: true, force: true });
  }
});

it.runIf(available)(
  "a command cannot reach a container engine's socket, with the network allowed",
  async () => {
    // A socket path is at most 104 characters, so not under the checkout.
    const home = realpathSync(mkdtempSync("/tmp/sypi-sock-"));
    const root = fresh();
    mkdirSync(join(home, ".docker", "run"), { recursive: true });
    const engine = join(home, ".docker", "run", "docker.sock");
    const other = join(home, "other.sock");
    const terminal = join(home, "tmux", `tmux-${process.getuid?.()}`, "default");
    mkdirSync(join(terminal, ".."), { recursive: true });
    vi.stubEnv("TMUX_TMPDIR", join(home, "tmux"));
    const servers = [await listen(engine), await listen(other), await listen(terminal)];
    const connect = (path: string) =>
      run(root, process.execPath, [
        "-e",
        `require("net").connect(${JSON.stringify(path)}).on("connect", () => process.exit(0)).on("error", () => process.exit(7))`,
      ]);
    try {
      setSandbox("workspace", { ...systemHost, home });
      expect((await connect(engine)).exitCode).toBe(7);
      expect((await connect(other)).exitCode).toBe(0);
      expect((await connect(terminal)).exitCode).toBe(7);
      // The sockets are known by name, so their folders keep it.
      for (const folder of [join(terminal, ".."), join(home, "tmux"), join(home, ".docker", "run")])
        expect((await run(root, "/bin/mv", [folder, `${folder}-2`])).exitCode, folder).not.toBe(0);
    } finally {
      for (const server of servers) server.close();
      rmSync(home, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.runIf(systemHost.platform === "darwin")(
  "Seatbelt also closes container engine sockets that do not exist yet",
  () => {
    const root = fresh();
    try {
      setSandbox("workspace", { ...systemHost, home: root });
      const { argv } = sandboxed({ executable: "/bin/ls", argv: [], cwd: root }, root);
      const closed = /\(deny network-outbound [^\n]*/u.exec(argv.join("\n"))?.[0];
      expect(closed).toContain(join(realpathSync(tmpdir()), "podman"));
      expect(closed).toContain(join(root, ".local/share/containers/podman"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.runIf(systemHost.platform === "darwin")(
  "a folder above a hidden one cannot be cloned, and other files can",
  async () => {
    const root = fresh();
    const outside = fresh();
    const clone = (from: string, to: string) =>
      sh(
        root,
        `/usr/bin/python3 -c 'import ctypes,sys; sys.exit(-ctypes.CDLL(None).clonefile(sys.argv[1].encode(), sys.argv[2].encode(), 0))' '${from}' '${to}'`,
      );
    try {
      mkdirSync(join(outside, "a", "private"), { recursive: true });
      mkdirSync(join(outside, "free"));
      writeFileSync(join(outside, "a", "private", "k"), "fake-inner");
      for (const mode of ["workspace", "readonly"] as const) {
        setSandbox(mode, systemHost, "allow", { hiddenFolders: [join(outside, "a", "private")] });
        const temp = realpathSync(mkdtempSync(join(tmpdir(), "sandbox-clone-")));
        try {
          const into = mode === "workspace" ? root : temp;
          expect((await clone(outside, join(into, "c1"))).exitCode).not.toBe(0);
          expect((await clone(join(outside, "a"), join(into, "c2"))).exitCode).not.toBe(0);
          expect(existsSync(join(into, "c1")) || existsSync(join(into, "c2"))).toBe(false);
        } finally {
          rmSync(temp, { recursive: true, force: true });
        }
      }
      setSandbox("workspace");
      expect((await clone(join(outside, "free"), join(root, "c3"))).exitCode).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  },
);

const lldb = "/usr/bin/lldb";
it.runIf(systemHost.platform === "darwin" && spawnSync(lldb, ["--version"]).status === 0)(
  "a command cannot run code in a process outside the sandbox through a debugger",
  async () => {
    const root = fresh();
    const program = join(root, "victim");
    writeFileSync(`${program}.c`, "#include <unistd.h>\nint main(void) { sleep(100); }\n");
    execFileSync("/usr/bin/cc", ["-o", program, `${program}.c`]);
    const victim = spawn(program);
    const attach = async () => {
      const script = `${lldb} --batch -p ${victim.pid} -o 'expression (int)getpid()' -o detach`;
      return Buffer.from((await sh(root, script)).stdout).toString("utf8");
    };
    try {
      setSandbox("workspace");
      expect(await attach()).not.toContain(`$0 = ${victim.pid}`);
      setSandbox("off");
      expect(await attach()).toContain(`$0 = ${victim.pid}`);
    } finally {
      victim.kill();
      rmSync(root, { recursive: true, force: true });
    }
  },
  // test-lint-allow no-timeout-override: compiles a program and attaches lldb to it twice
  120_000,
);

it.runIf(systemHost.platform === "darwin")("a command cannot change app preferences", async () => {
  const root = fresh();
  const domain = `invalid.sypi.sandbox-test.${process.pid}`;
  const planted = () =>
    spawnSync("/usr/bin/defaults", ["read", domain, "k"], { encoding: "utf8" }).stdout.trim();
  try {
    setSandbox("workspace");
    await sh(root, `defaults write ${domain} k planted`);
    expect(planted()).toBe("");
    setSandbox("off");
    await sh(root, `defaults write ${domain} k planted`);
    expect(planted()).toBe("planted");
  } finally {
    spawnSync("/usr/bin/defaults", ["delete", domain]);
    rmSync(root, { recursive: true, force: true });
  }
});

it.runIf(available)("a folder holding a hidden one cannot be renamed to reveal it", async () => {
  const root = fresh();
  try {
    mkdirSync(join(root, "conf", "private"), { recursive: true });
    writeFileSync(join(root, "conf", "private", "k"), "fake-inner");
    setSandbox("workspace", systemHost, "allow", {
      hiddenFolders: [join(root, "conf", "private")],
    });
    await sh(root, "mv conf c2");
    // The next command looks the hidden folder up by name again.
    const read = await sh(root, "cat conf/private/k c2/private/k");
    expect(Buffer.from(read.stdout).toString()).not.toContain("fake-inner");
    expect(existsSync(join(root, "conf", "private", "k"))).toBe(true);
    expect((await sh(root, "echo x > conf/free && mv conf/free conf/moved")).exitCode).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.runIf(available)(
  "readonly mode refuses a write in the workspace but allows temp files",
  async () => {
    const workspace = fresh();
    const temp = mkdtempSync(join(tmpdir(), "sandbox-ro-"));
    try {
      setSandbox("readonly", outsideTemp);
      expect((await write(workspace, join(workspace, "in.txt"))).exitCode).not.toBe(0);
      expect(existsSync(join(workspace, "in.txt"))).toBe(false);
      expect((await write(workspace, join(temp, "out.txt"))).exitCode).toBe(0);
      expect(existsSync(join(temp, "out.txt"))).toBe(true);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(temp, { recursive: true, force: true });
    }
  },
);

it.runIf(available)(
  "a command can use terminals it opens itself, and neither read nor write another one",
  async () => {
    const root = fresh();
    // Another terminal in which "typed" waits to be read; says at the end what was written to it.
    const other = spawn("/usr/bin/python3", [
      "-c",
      `import os, pty, select, sys, tty
main, side = pty.openpty()
tty.setraw(side)
os.write(main, b"typed")
print(os.ttyname(side), flush=True)
sys.stdin.read()
print(os.read(main, 99) if select.select([main], [], [], 0)[0] else "nothing")`,
    ]);
    let said = "";
    const named = new Promise<void>((done) => {
      other.stdout.on("data", (chunk) => {
        said += String(chunk);
        done();
      });
    });
    const ended = new Promise((done) => other.on("close", done));
    const python = (script: string, ...argv: string[]) =>
      // On Linux that name is a link, which the runner refuses when no sandbox program comes first.
      run(root, realpathSync("/usr/bin/python3"), [
        "-c",
        `import os, pty, sys\n${script}`,
        ...argv,
      ]);
    try {
      await named;
      const terminal = said.trim();
      const flags = "os.O_NOCTTY | os.O_NONBLOCK";
      const read = `print(os.read(os.open(sys.argv[1], os.O_RDONLY | ${flags}), 9))`;
      const type = `os.write(os.open(sys.argv[1], os.O_WRONLY | ${flags}), b"planted")`;
      setSandbox("workspace");
      expect((await python(read, terminal)).stdout.toString()).toBe("");
      expect((await python(type, terminal)).exitCode).not.toBe(0);
      const own = await python(`main, side = pty.openpty()
again = os.open(os.ttyname(side), os.O_RDWR | os.O_NOCTTY)
os.write(again, b"own")
print(os.read(main, 9))
pid, session = pty.fork()
if pid == 0:
    os.write(os.open("/dev/tty", os.O_RDWR), b"controlling")
    os._exit(0)
print(os.read(session, 99))`);
      expect(own.stdout.toString()).toBe("b'own'\nb'controlling'\n");
      expect(own.exitCode).toBe(0);
      for (const device of ["null", "zero", "random", "urandom"])
        expect((await run(root, "/usr/bin/head", ["-c1", `/dev/${device}`])).exitCode).toBe(0);
      // Without the sandbox the same two reach it, and find it as it was.
      setSandbox("off");
      expect((await python(read, terminal)).stdout.toString()).toBe("b'typed'\n");
      expect((await python(type.replace("planted", "later"), terminal)).exitCode).toBe(0);
      other.stdin.end();
      await ended;
      expect(said).toBe(`${terminal}\nb'later'\n`);
    } finally {
      other.kill();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.runIf(process.platform === "darwin")(
  "a terminal the command closed is out of its reach once another process has its number",
  () => {
    const root = fresh();
    try {
      setSandbox("workspace");
      const command = sandboxed(
        {
          executable: "/usr/bin/python3",
          argv: [
            "-c",
            `import os, pty, sys
def reach(name):
    try:
        os.close(os.open(name, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK))
        return "opened"
    except PermissionError:
        return "refused"
main, side = pty.openpty()
name = os.ttyname(side)
print(name, reach(name), flush=True)
os.close(side)
os.close(main)
print("closed", flush=True)
sys.stdin.readline()
print(reach(name), flush=True)`,
          ],
          cwd: root,
        },
        root,
      );
      // Takes free terminals until it has that number. Another program may be faster: then it tries
      // with a new command.
      const taker = `import os, pty, subprocess, sys
for attempt in range(20):
    command = subprocess.Popen(sys.argv[1:], stdin=subprocess.PIPE, stdout=subprocess.PIPE, universal_newlines=True)
    name, own = command.stdout.readline().split()
    command.stdout.readline()
    held = []
    while len(held) < 100 and (not held or os.ttyname(held[-1][1]) != name):
        held.append(pty.openpty())
    taken = os.ttyname(held[-1][1]) == name
    if taken:
        os.close(os.open(name, os.O_RDWR | os.O_NOCTTY))
    later = command.communicate("go\\n")[0].strip()
    for main, side in held:
        os.close(side)
        os.close(main)
    if taken:
        print(own, later)
        break`;
      const said = execFileSync(
        "/usr/bin/python3",
        ["-c", taker, command.executable, ...command.argv],
        { encoding: "utf8" },
      );
      expect(said).toBe("opened refused\n");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.runIf(available)("block refuses a network connection that allow lets through", async () => {
  const root = fresh();
  const server = createServer((socket) => socket.end());
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as AddressInfo).port;
  const connect = [
    "-e",
    `require("net").connect(${port}, "127.0.0.1").on("connect", () => process.exit(0)).on("error", () => process.exit(7))`,
  ];
  try {
    setSandbox("workspace", systemHost, "allow");
    expect((await run(root, process.execPath, connect)).exitCode).toBe(0);
    setSandbox("workspace", systemHost, "block");
    expect((await run(root, process.execPath, connect)).exitCode).toBe(7);
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it.runIf(available)(
  "readonly mode cannot write a workspace that lies in a temp folder",
  async () => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sandbox-ro-")));
    const sibling = realpathSync(mkdtempSync(join(tmpdir(), "sandbox-rw-")));
    try {
      execFileSync("git", ["init", "-q", workspace]);
      setSandbox("readonly");
      for (const target of ["file.txt", ".git/config", ".git/hooks/post-checkout"])
        expect((await write(workspace, join(workspace, target))).exitCode, target).not.toBe(0);
      expect(existsSync(join(workspace, "file.txt"))).toBe(false);
      const moved = await run(workspace, "/bin/mv", [workspace, `${workspace}-moved`]);
      expect(moved.exitCode).not.toBe(0);
      expect((await write(workspace, join(sibling, "out.txt"))).exitCode).toBe(0);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(sibling, { recursive: true, force: true });
    }
  },
);

it.runIf(available)("keeps a command from writing what git config includes", async () => {
  const workspace = fresh();
  const config = (...args: string[]) => execFileSync("git", ["-C", workspace, "config", ...args]);
  try {
    execFileSync("git", ["init", "-q", workspace]);
    mkdirSync(join(workspace, "tools"));
    writeFileSync(join(workspace, "tools", "one.cfg"), "[include]\n\tpath = two.cfg\n");
    config("include.path", "../tools/one.cfg");
    config("includeIf.onbranch:later.path", "../later/three.cfg");
    setSandbox("workspace", outsideTemp);
    for (const target of ["tools/one.cfg", "tools/two.cfg", "later/three.cfg"])
      expect((await write(workspace, join(workspace, target))).exitCode, target).not.toBe(0);
    const moved = await run(workspace, "/bin/mv", [join(workspace, "tools"), join(workspace, "t")]);
    expect(moved.exitCode).not.toBe(0);
    expect((await write(workspace, join(workspace, "tools", "other.txt"))).exitCode).toBe(0);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

it.runIf(available)("refuses a command when git config includes a link it could replace", () => {
  const workspace = fresh();
  try {
    execFileSync("git", ["init", "-q", workspace]);
    writeFileSync(join(workspace, "real.cfg"), "");
    symlinkSync("real.cfg", join(workspace, "link.cfg"));
    execFileSync("git", ["-C", workspace, "config", "include.path", "../link.cfg"]);
    const command = { executable: "/bin/ls", argv: [], cwd: workspace };
    const linux: SandboxHost = {
      ...outsideTemp,
      platform: "linux",
      tool: () => "/usr/bin/bwrap",
      probe: () => undefined,
    };
    expect(() => sandboxed(command, workspace, "workspace", linux)).toThrow(/link/u);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

it("keeps the empty files it makes for missing git includes out of git's sight", () => {
  const workspace = fresh();
  const outside = join(base, "outside.txt");
  const inRepo = (...argv: string[]) =>
    execFileSync("git", ["-C", workspace, ...argv], { encoding: "utf8" });
  const linux: SandboxHost = {
    ...outsideTemp,
    platform: "linux",
    tool: () => "/usr/bin/bwrap",
    probe: () => undefined,
  };
  const wrap = () =>
    sandboxed({ executable: "/bin/ls", argv: [], cwd: workspace }, workspace, "workspace", linux);
  try {
    inRepo("init", "-q");
    const exclude = join(workspace, ".git", "info", "exclude");
    writeFileSync(exclude, "*.log");
    inRepo("config", "include.path", "../.gitconfig");
    inRepo("config", "includeIf.onbranch:x.path", "../my conf/[a]*.gitconfig");
    wrap();
    expect(existsSync(join(workspace, "my conf", "[a]*.gitconfig"))).toBe(true);
    expect(inRepo("status", "--porcelain")).toBe("");
    // Only those files, and the person's own lines still count.
    writeFileSync(join(workspace, "my conf", "ab.gitconfig"), "");
    writeFileSync(join(workspace, "x.log"), "");
    expect(inRepo("status", "--porcelain", "-uall")).toBe('?? "my conf/ab.gitconfig"\n');
    const before = readFileSync(exclude, "utf8");
    rmSync(join(workspace, ".gitconfig"));
    wrap();
    expect(readFileSync(exclude, "utf8")).toBe(before);
    // A command can put a link there: nothing is written through it.
    writeFileSync(outside, "kept");
    rmSync(exclude);
    symlinkSync(outside, exclude);
    rmSync(join(workspace, ".gitconfig"));
    wrap();
    expect(readFileSync(outside, "utf8")).toBe("kept");
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(outside, { force: true });
  }
});

it("drops every capability and hides the X server's sockets", () => {
  const { argv, at } = mounts(linuxWith(), "/ws");
  expect(at("--cap-drop ALL")).toBeGreaterThan(-1);
  expect(at("--tmpfs /tmp/.X11-unix")).toBeGreaterThan(-1);
  expect(argv.indexOf("--cap-drop")).toBeLessThan(argv.indexOf("--"));
  expect(seatbeltProfile(["/ws"])).not.toContain("cap-drop");
});

it.runIf(process.platform === "linux" && available)(
  "leaves a command no capability, also when SyPi runs as root",
  async () => {
    const workspace = fresh();
    try {
      setSandbox("workspace", outsideTemp);
      const held = await run(workspace, "/bin/sh", [
        "-c",
        "grep -q '^CapEff:\\s*0*$' /proc/self/status",
      ]);
      expect(held.exitCode).toBe(0);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  },
);

it.runIf(process.platform !== "win32").each([
  ["the hooks folder", "*hooksPath*"],
  ["the included config files", "*--file*"],
])("refuses the command when git hangs while asked for %s", (_, asked) => {
  const workspace = fresh();
  const bin = fresh();
  try {
    execFileSync("git", ["init", "-q"], { cwd: workspace });
    writeFileSync(join(workspace, ".git", "config"), "[include]\n\tpath = ../shared\n", {
      flag: "a",
    });
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\ntrap '' TERM\ncase "$*" in ${asked}) /bin/sleep 20; echo > "$0.waited" ;; esac\nexit 1\n`,
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", bin);
    setSandbox("workspace", { ...host("linux", { bwrap: "/usr/bin/bwrap" }), exists: existsSync });
    expect(() => sandboxed({ executable: "/bin/ls", argv: [], cwd: workspace }, workspace)).toThrow(
      "git did not answer",
    );
    // A git that ignores the request to end is ended too, not waited for.
    expect(existsSync(join(bin, "git.waited"))).toBe(false);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

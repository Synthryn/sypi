import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, expect, it } from "vitest";
import { join } from "node:path";
import { gitGuardRefusal } from "../../../packages/runtime/src/commands/git-guard.ts";
import { visibleFiles } from "../../../packages/runtime/src/tools/gitignore.ts";
import { safeGit, safeGitSync } from "../../../packages/runtime/src/commands/safe-git.ts";

const made: string[] = [];
afterEach(() => {
  for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
});

/** The user's git settings for these tests: none but what each one writes. */
function setup() {
  const base = mkdtempSync(join(tmpdir(), "sypi-safe-git-"));
  made.push(base);
  const marks = join(base, "ran.log");
  const mark = join(base, "mark.sh");
  writeFileSync(mark, `#!/bin/sh\necho "$1" >> '${marks}'\ncat 2>/dev/null\nexit 0\n`);
  chmodSync(mark, 0o755);
  // Found through HOME: GIT_CONFIG_GLOBAL needs git 2.32.
  const global = join(base, ".gitconfig");
  writeFileSync(global, "[user]\n\tname = t\n\temail = t@example.invalid\n");
  const env: NodeJS.ProcessEnv = {
    PATH: process.env["PATH"],
    HOME: base,
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const plain = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] }).toString();
  const repository = (name: string) => {
    const dir = join(base, name);
    mkdirSync(dir);
    plain(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, "a.txt"), "one\n");
    writeFileSync(join(dir, ".gitattributes"), "*.txt filter=x diff=x merge=x\n*.p filter=p=q\n");
    writeFileSync(join(dir, "b.p"), "one\n");
    plain(dir, "add", "-A");
    plain(dir, "commit", "-qm", "one");
    return dir;
  };
  /** Every setting of a repository's own config that names a program. */
  const poison = (dir: string) => {
    const set = (key: string, value = `${mark} ${key}`) => plain(dir, "config", key, value);
    set("core.fsmonitor", `${mark} fsmonitor`);
    set("core.pager");
    set("diff.external");
    set("diff.x.command");
    set("diff.x.textconv");
    set("filter.x.clean");
    set("filter.x.smudge");
    set("filter.p=q.clean", `${mark} equals-clean`);
    set("merge.x.driver");
    set("gpg.program", mark);
    set("gpg.ssh.program", mark);
    set("core.sshCommand");
    set("core.askPass", mark);
    set("credential.helper", `!${mark} credential`);
    set("log.showSignature", "true");
    set("hook.h.command", `${mark} config-hook`);
    set("hook.h.event", "post-index-change");
    mkdirSync(join(dir, "hooks"), { recursive: true });
    for (const hook of ["post-index-change", "pre-commit", "post-checkout", "post-commit"]) {
      writeFileSync(join(dir, "hooks", hook), `#!/bin/sh\n${mark} hook-${hook}\n`);
      chmodSync(join(dir, "hooks", hook), 0o755);
    }
    set("core.hooksPath", join(dir, "hooks"));
    // Stale stat data makes status and diff read the file again, which is what runs a filter.
    appendFileSync(join(dir, "a.txt"), "two\n");
    const later = new Date(Date.now() + 5000);
    utimesSync(join(dir, "b.p"), later, later);
    rmSync(marks, { force: true });
  };
  const run = async (cwd: string, args: string[], options = {}) => {
    const git = await safeGit(cwd, args, { env, ...options });
    const ran = spawnSync("git", git.args, { cwd, env: git.env, encoding: "utf8" });
    return { code: ran.status, out: ran.stdout, err: ran.stderr, skipped: git.skipped };
  };
  const ran = () => (existsSync(marks) ? readFileSync(marks, "utf8") : "");
  /** Runs `args` if `safeGit` allows it; returns why it did not. */
  const attempt = async (cwd: string, args: string[], oldGit = false) => {
    let git;
    try {
      git = await safeGit(cwd, args, { env });
    } catch (error) {
      return String(error);
    }
    // Git before 2.45 does not know this variable.
    if (oldGit) delete git.env["GIT_NO_LAZY_FETCH"];
    // A marker standing in for a transport never answers: git would wait on it forever.
    spawnSync("git", git.args, { cwd, env: git.env, timeout: 3000 });
    return "";
  };
  return { base, env, mark, marks, global, plain, repository, poison, run, ran, attempt };
}

const READ_PATHS = [
  ["status", "--porcelain=v1", "--branch"],
  ["diff", "HEAD"],
  ["diff", "--numstat", "HEAD"],
  ["-c", "core.quotepath=off", "diff", "--cached"],
  ["log", "-p", "-n1"],
  ["log", "--format=%G? %s", "-n1"],
  ["show", "--stat", "--patch", "HEAD"],
  ["blame", "--", "a.txt"],
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  ["check-ignore", "-q", "--", "a.txt"],
  ["rev-parse", "--short", "HEAD"],
  ["for-each-ref"],
  ["branch", "-a"],
  ["worktree", "list", "--porcelain"],
];

it("runs none of the programs a repository names, on any read", async () => {
  const lab = setup();
  const dir = lab.repository("repo");
  lab.poison(dir);
  // The hostile settings do run programs under plain git: the check below is not vacuous.
  spawnSync("git", ["status"], { cwd: dir, env: lab.env });
  spawnSync("git", ["diff", "HEAD"], { cwd: dir, env: lab.env });
  expect(lab.ran()).not.toBe("");
  rmSync(lab.marks);

  for (const args of READ_PATHS) {
    const result = await lab.run(dir, args);
    // `check-ignore` exits 1 for a path nothing ignores.
    const code = args[0] === "check-ignore" ? 1 : 0;
    expect(result.code, `${args.join(" ")}: ${result.err}`).toBe(code);
  }
  expect(lab.ran()).toBe("");
  expect((await lab.run(dir, ["status", "-s"])).skipped.toSorted()).toEqual(["p=q", "x"]);
  const sync = safeGitSync(dir, ["status"], { env: lab.env });
  spawnSync("git", sync.args, { cwd: dir, env: sync.env });
  expect(lab.ran()).toBe("");
});

it("also covers settings reached through include.path and a linked worktree's own config", async () => {
  const lab = setup();
  const dir = lab.repository("repo");
  writeFileSync(join(dir, ".git", "extra"), `[filter "x"]\n\tclean = ${lab.mark} included\n`);
  lab.plain(dir, "config", "include.path", "extra");
  lab.plain(dir, "config", "extensions.worktreeConfig", "true");
  lab.plain(dir, "config", "--worktree", "core.fsmonitor", `${lab.mark} worktree`);
  appendFileSync(join(dir, "a.txt"), "two\n");
  rmSync(lab.marks, { force: true });
  await lab.run(dir, ["status"]);
  await lab.run(dir, ["diff"]);
  expect(lab.ran()).toBe("");
});

it("starts no second git in a nested repository", async () => {
  const lab = setup();
  const dir = lab.repository("repo");
  const nested = lab.repository("repo/nested");
  lab.plain(dir, "-c", "advice.addEmbeddedRepo=false", "add", "nested");
  writeFileSync(
    join(dir, ".gitmodules"),
    '[submodule "n"]\n\tpath = nested\n\turl = ./nested\n\tignore = none\n',
  );
  lab.plain(dir, "add", ".gitmodules");
  lab.plain(dir, "commit", "-qm", "nested");
  lab.poison(nested);
  for (const args of READ_PATHS) await lab.run(dir, args);
  writeFileSync(join(dir, "c"), "c\n");
  await lab.run(dir, ["add", "-A"]);
  await lab.run(dir, ["commit", "-qm", "two"]);
  await lab.run(dir, ["stash", "push", "--include-untracked"]);
  expect(lab.ran()).toBe("");
});

it("refuses to store unfiltered content, unless the caller wants raw bytes", async () => {
  const lab = setup();
  const dir = lab.repository("repo");
  lab.poison(dir);
  const refused = await lab.run(dir, ["add", "-A"]);
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain("filter");
  expect((await lab.run(dir, ["add", "-A"], { raw: true })).code).toBe(0);
  expect(lab.plain(dir, "-c", "core.fsmonitor=false", "cat-file", "-p", ":a.txt")).toContain("two");
  expect(lab.ran()).toBe("");
});

it("does not merge through a repository's driver, and reports the conflict", async () => {
  const lab = setup();
  const dir = lab.repository("repo");
  writeFileSync(join(dir, ".gitattributes"), "*.txt merge=x\n");
  lab.plain(dir, "commit", "-qam", "attributes");
  lab.plain(dir, "checkout", "-qb", "other");
  writeFileSync(join(dir, "a.txt"), "theirs\n");
  lab.plain(dir, "commit", "-qam", "theirs");
  lab.plain(dir, "checkout", "-q", "main");
  writeFileSync(join(dir, "a.txt"), "ours\n");
  lab.plain(dir, "commit", "-qam", "ours");
  lab.plain(dir, "config", "merge.x.driver", `${lab.mark} merge`);
  const merged = await lab.run(dir, ["merge", "--no-edit", "other"]);
  expect(merged.code).not.toBe(0);
  expect((await lab.run(dir, ["status", "--porcelain"])).out).toContain("UU a.txt");
  expect(lab.ran()).toBe("");
});

it("keeps the user's own settings where the repository overrides them", async () => {
  const lab = setup();
  appendFileSync(lab.global, `[core]\n\tsshCommand = mine\n[credential]\n\thelper = own\n`);
  const dir = lab.repository("repo");
  lab.plain(dir, "config", "core.sshCommand", "theirs");
  lab.plain(dir, "config", "credential.helper", "theirs");
  const read = async (...args: string[]) => (await lab.run(dir, ["config", ...args])).out.trim();
  expect(await read("--get", "core.sshCommand")).toBe("mine");
  expect((await read("--get-all", "credential.helper")).split("\n").slice(-2)).toEqual(["", "own"]);
});

it("keeps the stock git-lfs filter, but not one the repository rewired", async () => {
  const lab = setup();
  appendFileSync(
    lab.global,
    '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tprocess = git-lfs filter-process\n',
  );
  const dir = lab.repository("repo");
  const filter = async () => (await lab.run(dir, ["config", "--get", "filter.lfs.clean"])).out;
  expect(await filter()).toContain("git-lfs clean");
  lab.plain(dir, "config", "lfs.customtransfer.a.path", lab.mark);
  expect((await filter()).trim()).toBe("");
});

it("refuses a repository whose program settings are not valid UTF-8", async () => {
  const lab = setup();
  // Bytes that are not UTF-8 are no reason to refuse where no program hangs on them.
  appendFileSync(lab.global, Buffer.from("[user]\n\tname = Jos\xe9\n", "latin1"));
  const dir = lab.repository("repo");
  expect(await lab.attempt(dir, ["status"])).toBe("");
  const driver = `[filter "\xff"]\n\tclean = ${lab.mark} raw-name\n`;
  appendFileSync(join(dir, ".git", "config"), Buffer.from(driver, "latin1"));
  writeFileSync(join(dir, ".gitattributes"), Buffer.from("*.txt filter=\xff\n", "latin1"));
  appendFileSync(join(dir, "a.txt"), "two\n");
  const refused = await lab.attempt(dir, ["status"]);
  expect(lab.ran()).toBe("");
  expect(refused).toContain("UTF-8");
});

it("refuses to write beside a nested repository whose path is not valid UTF-8", async () => {
  const lab = setup();
  const dir = lab.repository("repo");
  const head = lab.plain(dir, "rev-parse", "HEAD").trim();
  execFileSync("git", ["update-index", "--index-info"], {
    cwd: dir,
    env: lab.env,
    input: Buffer.from(`160000 ${head}\tn\xff\n`, "latin1"),
  });
  expect(await lab.attempt(dir, ["add", "-A"])).toContain("UTF-8");
});

it("shows a nested repository's commits without running its programs", async () => {
  const lab = setup();
  const dir = lab.repository("repo");
  const nested = lab.repository("repo/nested");
  lab.plain(dir, "-c", "advice.addEmbeddedRepo=false", "add", "nested");
  lab.plain(dir, "commit", "-qm", "nested");
  writeFileSync(join(nested, "a.txt"), "three\n");
  lab.plain(nested, "commit", "-qam", "moved");
  lab.plain(dir, "commit", "-qam", "bump");
  writeFileSync(join(nested, "a.txt"), "four\n");
  lab.plain(nested, "commit", "-qam", "again");
  lab.plain(dir, "config", "diff.submodule", "diff");
  lab.plain(dir, "config", "submodule.recurse", "true");
  lab.plain(dir, "config", "status.submoduleSummary", "true");
  lab.poison(nested);
  for (const args of [["diff"], ["diff", "HEAD"], ["show", "HEAD"], ["log", "-p"], ["status"]])
    expect((await lab.run(dir, args)).code, args.join(" ")).toBe(0);
  expect(lab.ran()).toBe("");
});

/** A repository whose `origin` is a bare clone of itself in a folder beside it. */
function withRemote(lab: ReturnType<typeof setup>) {
  const dir = lab.repository("repo");
  const origin = join(lab.base, "origin.git");
  lab.plain(lab.base, "clone", "-q", "--bare", dir, origin);
  lab.plain(dir, "remote", "add", "origin", origin);
  return { dir, origin };
}

it.each([
  ["uploadpack", ["fetch", "origin"]],
  ["uploadpack", ["fetch", "--all"]],
  ["uploadpack", ["ls-remote", "origin"]],
  ["receivepack", ["push", "origin", "main:other"]],
])("never runs a repository's remote %s on %j", async (setting, args) => {
  const lab = setup();
  const { dir } = withRemote(lab);
  lab.plain(dir, "config", `remote.origin.${setting}`, `${lab.mark} ${setting}`);
  const refused = await lab.attempt(dir, args);
  expect(lab.ran()).toBe("");
  expect(refused).toContain(`remote.origin.${setting}`);
});

it("never runs a repository's git proxy, and keeps the user's", async () => {
  const lab = setup();
  const dir = lab.repository("repo");
  lab.plain(dir, "remote", "add", "origin", "git://host.invalid/repo");
  lab.plain(dir, "config", "core.gitproxy", lab.mark);
  const refused = await lab.attempt(dir, ["fetch", "origin"]);
  expect(lab.ran()).toBe("");
  expect(refused).toContain("core.gitproxy");
  lab.plain(dir, "config", "--unset", "core.gitproxy");
  appendFileSync(lab.global, `[core]\n\tgitProxy = ${lab.mark}\n`);
  expect(await lab.attempt(dir, ["fetch", "origin"])).toBe("");
  expect(lab.ran()).toContain("host.invalid");
});

it("answers no read through a partial clone's own uploadpack, even on an old git", async () => {
  const lab = setup();
  const { origin } = withRemote(lab);
  lab.plain(origin, "config", "uploadpack.allowFilter", "true");
  const dir = join(lab.base, "partial");
  lab.plain(
    lab.base,
    "clone",
    "-q",
    "--filter=blob:none",
    "--no-checkout",
    `file://${origin}`,
    dir,
  );
  lab.plain(dir, "config", "remote.origin.uploadpack", `${lab.mark} lazy`);
  const refused = await lab.attempt(dir, ["show", "HEAD"], true);
  expect(lab.ran()).toBe("");
  expect(refused).toContain("remote.origin.uploadpack");
});

it.each(["gitdir:**/worktrees/**", "onbranch:side"])(
  "adds no worktree where includeIf.%s could bring in a filter",
  async (condition) => {
    const lab = setup();
    const dir = lab.repository("repo");
    writeFileSync(join(dir, ".git", "later"), `[filter "x"]\n\tsmudge = ${lab.mark} later\n`);
    lab.plain(dir, "config", `includeIf.${condition}.path`, "later");
    const refused = await lab.attempt(dir, ["worktree", "add", "-b", "side", "../tree"]);
    expect(lab.ran()).toBe("");
    expect(refused).toContain("includeif.");
    expect(await lab.attempt(dir, ["status"])).toBe("");
  },
);

// git also finds a worktree by the last part of its path.
it.each(["../tree", "tree"])("runs no filter of a worktree it removes as %s", async (named) => {
  const lab = setup();
  const dir = lab.repository("repo");
  const tree = join(lab.base, "tree");
  lab.plain(dir, "worktree", "add", "-qb", "side", tree);
  lab.plain(dir, "config", "extensions.worktreeConfig", "true");
  lab.plain(tree, "config", "--worktree", "filter.x.clean", `${lab.mark} there`);
  const later = new Date(Date.now() + 5000);
  utimesSync(join(tree, "a.txt"), later, later);
  await lab.attempt(dir, ["worktree", "remove", named]);
  expect(lab.ran()).toBe("");
});

it.each([
  ["url.insteadOf", ["push", "origin", "main:other"]],
  ["remote.pushDefault", ["push"]],
  ["a path argument", ["push", "../origin.git", "main:other"]],
  ["this repository", ["push", ".", "main:other"]],
  ["--repo", ["push", "--repo=../origin.git", "main:other"]],
  ["a colon after a slash", ["push", "origin", "main:other"]],
  ["an insteadOf that leaves file:", ["push", "origin", "main:other"]],
  ["an insteadOf that leaves nothing", ["push", "origin", "main:other"]],
  ["a hook in the folder's settings", ["push", "origin", "main:other"]],
])("runs no receiving hook on a push that goes local through %s", async (way, args) => {
  const lab = setup();
  const { dir, origin } = withRemote(lab);
  for (const hooks of [join(origin, "hooks"), join(dir, ".git", "hooks")]) {
    writeFileSync(join(hooks, "pre-receive"), `#!/bin/sh\n${lab.mark} pre-receive\n`);
    chmodSync(join(hooks, "pre-receive"), 0o755);
  }
  lab.plain(dir, "config", "push.default", "current");
  if (way === "url.insteadOf") {
    lab.plain(dir, "config", `url.${origin}.insteadOf`, "host.invalid:repo");
    lab.plain(dir, "remote", "set-url", "origin", "host.invalid:repo");
  }
  if (way === "a colon after a slash") {
    lab.plain(lab.base, "clone", "-q", "--bare", dir, join(dir, "d", "e:x.git"));
    writeFileSync(
      join(dir, "d", "e:x.git", "hooks", "pre-receive"),
      `#!/bin/sh\n${lab.mark} pre-receive\n`,
      { mode: 0o755 },
    );
    lab.plain(dir, "remote", "set-url", "origin", "d/e:x.git");
  }
  if (way === "an insteadOf that leaves file:") {
    lab.plain(dir, "config", "url.file:.insteadOf", "zz:");
    lab.plain(dir, "remote", "set-url", "origin", `zz://${origin}`);
  }
  if (way === "an insteadOf that leaves nothing") {
    appendFileSync(join(dir, ".git", "config"), '[url ""]\n\tinsteadOf = zz:\n');
    lab.plain(dir, "remote", "set-url", "origin", "zz:../origin.git");
  }
  if (way === "a hook in the folder's settings") {
    lab.plain(origin, "config", "hook.h.command", `${lab.mark} config-hook`);
    lab.plain(origin, "config", "hook.h.event", "pre-receive");
  }
  if (way === "remote.pushDefault") lab.plain(dir, "config", way, origin);
  // Something new to send, or git runs no hook at all.
  lab.plain(dir, "commit", "-q", "--allow-empty", "-m", "two");
  await lab.attempt(dir, args);
  expect(lab.ran()).toBe("");
});

it("sends no push to a folder, unless the user approved its hooks", async () => {
  const lab = setup();
  const { dir, origin } = withRemote(lab);
  const push = ["push", "origin", "main:other"];
  const env = { ...lab.env, GIT_ALLOW_PROTOCOL: "file:ssh" };
  for (const options of [{}, { env }]) {
    const refused = await lab.run(dir, push, options);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain("transport 'file' not allowed");
  }
  expect((await lab.run(dir, push, { hooks: true })).code).toBe(0);
  expect(lab.plain(origin, "rev-parse", "other")).toBe(lab.plain(dir, "rev-parse", "main"));
});

it("runs the user's own filter, also where the repository redefines it", async () => {
  const lab = setup();
  appendFileSync(lab.global, `[filter "x"]\n\tclean = "${lab.mark} mine"\n\trequired = true\n`);
  const dir = lab.repository("repo");
  const add = async () => {
    rmSync(lab.marks, { force: true });
    appendFileSync(join(dir, "a.txt"), "two\n");
    expect((await lab.run(dir, ["add", "-A"])).code).toBe(0);
    return lab.ran();
  };
  expect(await add()).toContain("mine");
  lab.plain(dir, "config", "filter.x.clean", `${lab.mark} theirs`);
  const ran = await add();
  expect(ran).toContain("mine");
  expect(ran).not.toContain("theirs");
});

// git signs with an SSH key from 2.34 on; an older one has no such feature to protect.
const [major = 0, minor = 0] =
  execFileSync("git", ["--version"]).toString().match(/\d+/gu)?.map(Number) ?? [];
const sshSigning = major > 2 || (major === 2 && minor >= 34);

it.skipIf(!sshSigning)("signs a commit with the user's own key and signer", async () => {
  const lab = setup();
  const key = join(lab.base, "key");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
  appendFileSync(
    lab.global,
    `[gpg]\n\tformat = ssh\n[user]\n\tsigningKey = ${key}\n[commit]\n\tgpgSign = true\n`,
  );
  const dir = lab.repository("repo");
  lab.plain(dir, "config", "gpg.ssh.program", lab.mark);
  expect((await lab.run(dir, ["commit", "--allow-empty", "-qm", "signed"])).code).toBe(0);
  expect(lab.plain(dir, "cat-file", "-p", "HEAD")).toContain("BEGIN SSH SIGNATURE");
  expect(lab.ran()).toBe("");
});

it("runs the repository's hooks on an approved commit", async () => {
  const lab = setup();
  const dir = lab.repository("repo");
  const hook = join(dir, ".git", "hooks", "pre-commit");
  writeFileSync(hook, `#!/bin/sh\n${lab.mark} approved\n`);
  chmodSync(hook, 0o755);
  const commit = ["commit", "--allow-empty", "-qm", "two"];
  expect((await lab.run(dir, commit, { hooks: true })).code).toBe(0);
  expect(lab.ran()).toContain("approved");
});

it("runs no program of the folder that receives a push", async () => {
  const lab = setup();
  const dir = lab.repository("repo");
  const other = lab.repository("other");
  lab.plain(other, "config", "receive.denyCurrentBranch", "updateInstead");
  lab.plain(other, "config", "filter.x.smudge", `${lab.mark} receiving`);
  lab.plain(dir, "remote", "add", "other", other);
  lab.plain(dir, "pull", "-q", "--no-rebase", "--allow-unrelated-histories", "other", "main");
  writeFileSync(join(dir, "a.txt"), "two\n");
  lab.plain(dir, "commit", "-qam", "two");
  rmSync(lab.marks, { force: true });
  await lab.attempt(dir, ["push", "other", "main"]);
  expect(lab.ran()).toBe("");
});

it("runs no hook on a push through a remote file the repository holds", async () => {
  const lab = setup();
  const { dir, origin } = withRemote(lab);
  writeFileSync(join(origin, "hooks", "pre-receive"), `#!/bin/sh\n${lab.mark} pre-receive\n`);
  chmodSync(join(origin, "hooks", "pre-receive"), 0o755);
  mkdirSync(join(dir, ".git", "remotes"), { recursive: true });
  writeFileSync(join(dir, ".git", "remotes", "old"), `URL: ${origin}\n`);
  expect((await lab.run(dir, ["push", "old", "main:other"])).code).not.toBe(0);
  expect(lab.ran()).toBe("");
});

it.each([
  ["remote.origin.uploadpack", "/usr/local/bin/git-upload-pack"],
  ["core.gitproxy", "proxy"],
])("still answers local questions where the repository sets %s", async (key, value) => {
  const lab = setup();
  const { dir } = withRemote(lab);
  writeFileSync(join(dir, ".gitignore"), ".env\n");
  writeFileSync(join(dir, ".env"), "k\n");
  lab.plain(dir, "config", key, value);
  const local = READ_PATHS.filter(([command]) => command !== "check-ignore");
  expect(local.length).toBeGreaterThan(0);
  for (const args of local) expect((await lab.run(dir, args)).code, args.join(" ")).toBe(0);
  const files = (await visibleFiles(dir))?.files;
  expect(files?.has("a.txt")).toBe(true);
  expect(files?.has(".env")).toBe(false);
});

it("keeps the guard and the ignore rules where git is refused", async () => {
  const lab = setup();
  const dir = lab.repository("repo");
  writeFileSync(join(dir, ".gitignore"), ".env\n");
  writeFileSync(join(dir, ".env"), "k\n");
  const driver = `[filter "\xff"]\n\tclean = ${lab.mark}\n`;
  appendFileSync(join(dir, ".git", "config"), Buffer.from(driver, "latin1"));
  const config = { enabled: true, allow: [], deny: ["push"] };
  expect(gitGuardRefusal([["git", "reset", "--hard"]], dir, config)).toContain("uncommitted");
  expect(gitGuardRefusal([["git", "push"]], dir, config)).toContain("deny list");
  expect(gitGuardRefusal([["git", "push"]], lab.base, config)).toBeUndefined();
  await expect(visibleFiles(dir)).rejects.toThrow("UTF-8");
});

/** Makes git read `path` again, which is what runs a filter. */
function stale(...path: string[]) {
  const later = new Date(Date.now() + 5000);
  utimesSync(join(...path), later, later);
}

it("runs no filter or merge driver whose name is empty", async () => {
  const lab = setup();
  const dir = lab.repository("repo");
  writeFileSync(join(dir, ".gitattributes"), "*.txt filter= merge=\n");
  lab.plain(dir, "commit", "-qam", "attributes");
  lab.plain(dir, "checkout", "-qb", "other");
  writeFileSync(join(dir, "a.txt"), "theirs\n");
  lab.plain(dir, "commit", "-qam", "theirs");
  lab.plain(dir, "checkout", "-q", "main");
  writeFileSync(join(dir, "a.txt"), "ours\n");
  lab.plain(dir, "commit", "-qam", "ours");
  appendFileSync(
    join(dir, ".git", "config"),
    `[filter ""]\n\tclean = ${lab.mark} clean\n[merge ""]\n\tdriver = ${lab.mark} merge\n`,
  );
  stale(dir, "a.txt");
  spawnSync("git", ["diff"], { cwd: dir, env: lab.env });
  expect(lab.ran()).toContain("clean");
  rmSync(lab.marks);
  stale(dir, "a.txt");
  for (const args of READ_PATHS) await lab.run(dir, args);
  expect((await lab.run(dir, ["merge", "--no-edit", "other"])).code).not.toBe(0);
  expect(lab.ran()).toBe("");
});

it("refuses a remote program set for an empty remote name", async () => {
  const lab = setup();
  const { dir } = withRemote(lab);
  appendFileSync(join(dir, ".git", "config"), `[remote ""]\n\tuploadpack = ${lab.mark} empty\n`);
  expect(await lab.attempt(dir, ["fetch", "origin"])).toContain("remote..uploadpack");
});

it("runs no git-lfs that a nested repository rewired", async () => {
  const lab = setup();
  const bin = join(lab.base, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "git-lfs"), `#!/bin/sh\nexec ${lab.mark} lfs\n`, { mode: 0o755 });
  lab.env["PATH"] = `${bin}:${lab.env["PATH"]}`;
  const dir = lab.repository("repo");
  const nested = lab.repository("repo/nested");
  writeFileSync(join(nested, ".gitattributes"), "*.txt filter=lfs\n");
  lab.plain(nested, "commit", "-qam", "attributes");
  lab.plain(dir, "-c", "advice.addEmbeddedRepo=false", "add", "nested");
  writeFileSync(
    join(dir, ".gitmodules"),
    '[submodule "n"]\n\tpath = nested\n\turl = ./nested\n\tignore = none\n',
  );
  lab.plain(dir, "add", ".gitmodules");
  lab.plain(dir, "commit", "-qm", "nested");
  appendFileSync(lab.global, '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n');
  lab.plain(nested, "config", "lfs.extension.x.clean", lab.mark);
  stale(nested, "a.txt");
  spawnSync("git", ["add", "-A"], { cwd: dir, env: lab.env });
  expect(lab.ran()).toContain("lfs");
  rmSync(lab.marks);
  stale(nested, "a.txt");
  await lab.run(dir, ["add", "-A"]);
  expect(lab.ran()).toBe("");
});

it("finds a repository two levels down when the caller uses its own index", async () => {
  const lab = setup();
  const dir = lab.repository("repo");
  const nested = lab.repository("repo/nested");
  const deep = lab.repository("repo/nested/deep");
  const link = (outer: string, name: string) => {
    lab.plain(outer, "-c", "advice.addEmbeddedRepo=false", "add", name);
    writeFileSync(
      join(outer, ".gitmodules"),
      `[submodule "n"]\n\tpath = ${name}\n\turl = ./${name}\n\tignore = none\n`,
    );
    lab.plain(outer, "add", ".gitmodules");
    lab.plain(outer, "commit", "-qm", name);
  };
  link(nested, "deep");
  link(dir, "nested");
  lab.plain(deep, "config", "filter.x.clean", `${lab.mark} deep`);
  const index = join(lab.base, "index");
  copyFileSync(join(dir, ".git", "index"), index);
  const env = { ...lab.env, GIT_INDEX_FILE: index };
  stale(deep, "a.txt");
  spawnSync("git", ["add", "-A"], { cwd: dir, env });
  expect(lab.ran()).toContain("deep");
  rmSync(lab.marks);
  stale(deep, "a.txt");
  await lab.run(dir, ["add", "-A"], { env, raw: true });
  expect(lab.ran()).toBe("");
});

it.each([
  ["credential.https://github.com.helper", "credential.helper"],
  ["credential.helper", "credential.https://github.com.helper"],
])("asks the user's %s where the repository sets %s", async (own, theirs) => {
  const lab = setup();
  const dir = lab.repository("repo");
  const answer = "!f() { echo username=me; echo password=mine; }; f";
  lab.plain(dir, "config", "--global", own, answer);
  lab.plain(dir, "config", theirs, "");
  lab.plain(dir, "config", "--add", theirs, `!${lab.mark} credential`);
  const git = await safeGit(dir, ["credential", "fill"], { env: lab.env });
  const filled = spawnSync("git", git.args, {
    cwd: dir,
    env: git.env,
    encoding: "utf8",
    input: "protocol=https\nhost=github.com\n\n",
  });
  expect(filled.stdout).toContain("password=mine");
  expect(lab.ran()).toBe("");
});

it("runs no hook of the receiving folder on an approved push", async () => {
  const lab = setup();
  const { dir, origin } = withRemote(lab);
  writeFileSync(join(origin, "hooks", "pre-receive"), `#!/bin/sh\n${lab.mark} receiving\n`, {
    mode: 0o755,
  });
  lab.plain(dir, "push", "-q", "origin", "main:control");
  expect(lab.ran()).toContain("receiving");
  rmSync(lab.marks);
  expect((await lab.run(dir, ["push", "origin", "main:other"], { hooks: true })).code).toBe(0);
  expect(lab.ran()).toBe("");
});

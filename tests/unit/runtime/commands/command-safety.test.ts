import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { matchedDenyPattern } from "../../../../packages/runtime/src/commands/command-deny.ts";
import {
  commandPieces,
  splitAndChain,
} from "../../../../packages/runtime/src/commands/compound-command.ts";
import { criticalCommandReason } from "../../../../packages/runtime/src/commands/critical-command.ts";
import {
  gitGuardRefusal,
  type GitGuardConfig,
} from "../../../../packages/runtime/src/commands/git-guard.ts";

const critical = (executable: string, ...argv: string[]) =>
  criticalCommandReason(commandPieces(executable, argv));

describe("critical commands", () => {
  it.each([
    ["/bin/rm", ["-rf", "/"]],
    ["/bin/rm", ["-r", "-f", "~"]],
    ["/bin/rm", ["-fr", "$HOME/"]],
    ["/bin/rm", ["--recursive", homedir()]],
    ["/bin/rm", ["-rf", "/usr/"]],
    ["/bin/chmod", ["-R", "777", "/"]],
    ["/usr/bin/git", ["push", "--force"]],
    ["/usr/bin/git", ["-C", "x", "push", "-f", "origin"]],
    ["/usr/bin/git", ["push", "--force-with-lease"]],
    ["/usr/bin/git", ["push", "origin", "+main"]],
    ["/bin/dd", ["if=/dev/zero", "of=/dev/sda"]],
    ["/sbin/mkfs.ext4", ["/dev/sda1"]],
    ["/bin/sh", ["-c", "ls && rm -rf ~"]],
    ["/bin/bash", ["-c", "echo $(git push -f)"]],
    ["/usr/bin/env", ["FOO=1", "rm", "-rf", "/"]],
  ])("%s %j is critical", (executable, argv) => {
    expect(critical(executable, ...argv)).toBeTypeOf("string");
  });

  it.each([
    ["/bin/rm", ["-rf", "./build"]],
    ["/bin/rm", ["-rf", "~/project/build"]],
    ["/bin/rm", ["file.txt"]],
    ["/bin/rm", ["/"]],
    ["/usr/bin/git", ["push"]],
    ["/usr/bin/git", ["push", "-u", "origin", "main"]],
    ["/usr/bin/git", ["status"]],
    ["/bin/dd", ["if=/dev/zero", "of=./disk.img"]],
    ["/bin/sh", ["-c", "ls && git push origin main"]],
  ])("%s %j is not", (executable, argv) => {
    expect(critical(executable, ...argv)).toBeUndefined();
  });
});

describe("wrapper programs with options", () => {
  it.each([
    ["/usr/bin/nice", ["-n", "10", "git", "push", "--force"]],
    ["/usr/bin/nice", ["-n10", "git", "push", "--force"]],
    ["/usr/bin/env", ["-u", "HOME", "git", "push", "--force"]],
    ["/usr/bin/env", ["-C", "sub", "git", "push", "-f"]],
    ["/bin/sh", ["-c", "exec -a x rm -rf ~"]],
    ["/bin/dash", ["-c", "ls && rm -rf ~"]],
    ["/usr/bin/fish", ["-c", "rm -rf ~"]],
    ["/usr/bin/env", ["-S", "git push --force"]],
    ["/usr/bin/nice", ["--bogus", "ls"]],
  ])("%s %j is critical", (executable, argv) => {
    expect(critical(executable, ...argv)).toBeTypeOf("string");
  });

  it.each([
    ["/usr/bin/nice", ["-n", "10", "ls"]],
    ["/usr/bin/nice", ["-10", "ls"]],
    ["/usr/bin/env", ["-u", "HOME", "ls"]],
    ["/usr/bin/env", ["-i", "FOO=1", "git", "push"]],
    ["/bin/sh", ["-c", "exec -a x ls"]],
    ["/usr/bin/time", ["-p", "ls"]],
  ])("%s %j is not", (executable, argv) => {
    expect(critical(executable, ...argv)).toBeUndefined();
  });

  it("the deny list and the git guard see the program behind option values", () => {
    expect(denied("/usr/bin/nice", ["-n", "10", "git", "push", "--force"], "git push")).toBe(
      "git push",
    );
    expect(denied("/usr/bin/nice", ["-n", "10", "ls"], "git push")).toBeUndefined();
  });
});

describe("a deny entry's reason", () => {
  it("is returned with the matched pattern", () => {
    const pieces = commandPieces("/usr/bin/git", ["push"]);
    expect(matchedDenyPattern(pieces, ["git push => ask Jarod to push"])).toEqual({
      pattern: "git push",
      reason: "ask Jarod to push",
    });
  });
});

const denied = (executable: string, argv: string[], ...patterns: string[]) =>
  matchedDenyPattern(commandPieces(executable, argv), patterns)?.pattern;

describe("standing deny patterns", () => {
  it("match an argv prefix and nothing looser", () => {
    expect(denied("/usr/bin/git", ["push", "origin"], "git push")).toBe("git push");
    expect(denied("/usr/bin/git", ["-C", "x", "push"], "git push")).toBe("git push");
    expect(denied("/opt/tools/curl", ["-X", "POST", "u"], "/opt/tools/curl -X POST")).toBeDefined();
    expect(denied("/bin/sh", ["-c", "make && git push"], "git push")).toBe("git push");
    expect(denied("/usr/bin/git", ["pull"], "git push")).toBeUndefined();
    expect(denied("/usr/bin/git", ["pushd"], "git push")).toBeUndefined();
    expect(denied("/usr/bin/git", ["push"], "git push --force")).toBeUndefined();
    expect(denied("/usr/bin/git", ["push"], "g.t push", "git .*")).toBeUndefined();
    expect(denied("/usr/local/bin/curl", ["u"], "/usr/bin/curl")).toBeUndefined();
  });
});

describe("&& chains", () => {
  it("split on && with quotes respected", () => {
    expect(splitAndChain(`make build && echo "a && b" && 'git' push`)).toEqual([
      ["make", "build"],
      ["echo", "a && b"],
      ["git", "push"],
    ]);
  });

  it.each([
    "a; b",
    "a | b",
    "a & b",
    "a || b",
    "a > out",
    "echo $(id)",
    "echo `id`",
    'echo "$(id)"',
    "echo $HOME",
    "ls *",
    "a &&",
    "&& a",
    "echo 'open",
    "a\nb",
  ])("refuse %j as opaque", (script) => {
    expect(splitAndChain(script)).toBeUndefined();
  });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    stdio: "ignore",
  });
const on: GitGuardConfig = { enabled: true, allow: [], deny: [] };
const refusal = (cwd: string, argv: string[], config = on) =>
  gitGuardRefusal(commandPieces("/usr/bin/git", argv), cwd, config);
const dirty = (cwd: string) => writeFileSync(join(cwd, "a.txt"), `${Math.random()}\n`);

describe("git guard", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-git-guard-"));
  const main = join(root, "main");
  const linked = join(root, "linked");
  const plain = join(root, "plain");
  mkdirSync(main);
  mkdirSync(plain);
  git(main, "init", "-q");
  writeFileSync(join(main, "a.txt"), "one\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "init");
  git(main, "worktree", "add", "-q", linked);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("refuses discarding commands over uncommitted changes in a main checkout only", () => {
    expect(refusal(main, ["reset", "--hard"])).toBeUndefined();
    dirty(main);
    dirty(linked);
    for (const argv of [
      ["reset", "--hard"],
      ["stash"],
      ["checkout", "--", "a.txt"],
      ["restore", "a.txt"],
      ["-C", main, "reset", "--hard"],
    ])
      expect(refusal(main, argv), argv.join(" ")).toContain("main checkout");
    expect(refusal(linked, ["reset", "--hard"])).toBeUndefined();
    expect(refusal(plain, ["reset", "--hard"])).toBeUndefined();
    expect(refusal(main, ["reset", "--hard"], { ...on, enabled: false })).toBeUndefined();
    expect(refusal(main, ["reset", "--hard"], { ...on, allow: ["reset --hard"] })).toBeUndefined();
    expect(refusal(main, ["status"])).toBeUndefined();
    expect(refusal(main, ["stash", "list"])).toBeUndefined();
    expect(refusal(main, ["reset", "--soft", "HEAD~1"])).toBeUndefined();
    expect(refusal(main, ["checkout", "-b", "topic"])).toBeUndefined();
    expect(refusal(main, ["restore", "--staged", "a.txt"])).toBeUndefined();
  });

  it("refuses clean only when untracked files exist, and a deny-listed command always", () => {
    git(main, "checkout", "-q", "--", "a.txt");
    expect(refusal(main, ["clean", "-fd"])).toBeUndefined();
    writeFileSync(join(main, "new.txt"), "x\n");
    expect(refusal(main, ["clean", "-fd"])).toContain("git clean");
    expect(refusal(main, ["clean", "-n"])).toBeUndefined();
    rmSync(join(main, "new.txt"));
    const deny = { ...on, deny: ["rebase"] };
    expect(refusal(main, ["rebase", "main"], deny)).toContain("deny list");
    expect(refusal(linked, ["rebase", "main"], deny)).toBeUndefined();
    expect(refusal(main, ["rebase", "main"], { ...deny, allow: ["rebase"] })).toContain(
      "deny list",
    );
  });
});

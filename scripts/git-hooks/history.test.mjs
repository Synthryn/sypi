import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const HISTORY = join(ROOT, "scripts/git-hooks/history.mjs");

function fixture() {
  const tempDirectory = mkdtempSync(join(tmpdir(), "sypi-history-test-"));
  const directory = join(tempDirectory, "repo");
  const globalConfig = join(tempDirectory, "global.gitconfig");
  const home = join(tempDirectory, "home");
  mkdirSync(directory);
  mkdirSync(home);
  writeFileSync(globalConfig, "");
  const excludedEnv = [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_REPLACE_REF_BASE",
  ];
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/u.test(key) && !excludedEnv.includes(key),
    ),
  );
  Object.assign(env, {
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_NO_LAZY_FETCH: "1",
    GIT_TERMINAL_PROMPT: "0",
    HOME: home,
  });

  const repo = { directory, tempDirectory, env };
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  git(repo, ["config", "user.name", "History fixture"]);
  git(repo, ["config", "user.email", "history@example.invalid"]);
  commitFile(repo, "shared.txt", "shared\n", "fixture base");
  git(repo, ["checkout", "--quiet", "-b", "legacy-side"]);
  commitFile(repo, "legacy-side.txt", "side\n", "legacy side");
  git(repo, ["checkout", "--quiet", "main"]);
  commitFile(repo, "legacy-main.txt", "main\n", "legacy main");
  git(repo, ["merge", "--quiet", "--no-ff", "legacy-side", "-m", "legacy merge"]);
  repo.base = head(repo);
  return repo;
}

function git(repo, args, env = repo.env) {
  const result = gitResult(repo, args, env);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function gitResult(repo, args, env = repo.env) {
  const result = spawnSync("git", ["-C", repo.directory, ...args], {
    encoding: "utf8",
    env,
    maxBuffer: 1_000_000,
    timeout: 10_000,
  });
  if (result.error) throw result.error;
  return result;
}

function commitFile(repo, path, content, message) {
  writeFileSync(join(repo.directory, path), content);
  git(repo, ["add", "--", path]);
  git(repo, ["commit", "--quiet", "-m", message]);
  return head(repo);
}

function head(repo) {
  return git(repo, ["rev-parse", "--verify", "HEAD"]);
}

function history(repo, args, env = repo.env) {
  return spawnSync(process.execPath, [HISTORY, ...args], {
    cwd: repo.directory,
    encoding: "utf8",
    env,
    maxBuffer: 100_000,
    timeout: 10_000,
  });
}

function rebase(repo, onto, oldBase) {
  return gitResult(repo, [
    "-c",
    "rerere.enabled=false",
    "rebase",
    "--merge",
    "--no-autostash",
    "--no-update-refs",
    "--no-rebase-merges",
    "--no-fork-point",
    "--no-autosquash",
    "--reapply-cherry-picks",
    "--empty=stop",
    "--onto",
    onto,
    oldBase,
  ]);
}

function cleanup(repo) {
  rmSync(repo.tempDirectory, { recursive: true, force: true });
}

void test("new range rejects merge parents while preserving historical merges", () => {
  const repo = fixture();
  try {
    const oldMergeParents = git(repo, ["show", "-s", "--format=%P", repo.base]).split(/\s+/u);
    assert.equal(oldMergeParents.length, 2);

    git(repo, ["checkout", "--quiet", "-b", "linear", repo.base]);
    const linear = commitFile(repo, "linear.txt", "linear\n", "SYPI-301: Add a linear change");
    const accepted = history(repo, ["--range", repo.base, linear]);
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.match(accepted.stdout, /accepted 1 new single-parent ticket commit/u);

    git(repo, ["checkout", "--quiet", "-b", "unticketed", repo.base]);
    commitFile(repo, "unticketed.txt", "bad\n", "Add an unticketed change");
    const unticketed = commitFile(repo, "later.txt", "later\n", "SYPI-302: Add a later change");
    const rejectedSubject = history(repo, ["--range", repo.base, unticketed]);
    assert.notEqual(rejectedSubject.status, 0);
    assert.match(rejectedSubject.stderr, /invalid ticket subject/u);

    git(repo, ["checkout", "--quiet", "-b", "merge-ticket", repo.base]);
    git(repo, ["checkout", "--quiet", "-b", "merge-side", repo.base]);
    commitFile(repo, "merge-side.txt", "side\n", "SYPI-303: Add side change");
    git(repo, ["checkout", "--quiet", "merge-ticket"]);
    commitFile(repo, "merge-main.txt", "main\n", "SYPI-303: Add main change");
    git(repo, [
      "merge",
      "--quiet",
      "--no-ff",
      "merge-side",
      "-m",
      "SYPI-303: Merge ticket changes",
    ]);
    const merge = head(repo);
    const rejectedMerge = history(repo, ["--range", repo.base, merge]);
    assert.notEqual(rejectedMerge.status, 0);
    assert.match(rejectedMerge.stderr, /exactly one is required/u);
    assert.equal(head(repo), merge);

    const missing = history(repo, ["--range", repo.base, "0".repeat(40)]);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /git rev-parse failed/u);
  } finally {
    cleanup(repo);
  }
});

void test("linear-policy-uses-actual-commit-objects", () => {
  const repo = fixture();
  try {
    git(repo, ["checkout", "--quiet", "-b", "merge-ticket", repo.base]);
    git(repo, ["checkout", "--quiet", "-b", "merge-side", repo.base]);
    commitFile(repo, "merge-side.txt", "side\n", "SYPI-304: Add side change");
    git(repo, ["checkout", "--quiet", "merge-ticket"]);
    commitFile(repo, "merge-main.txt", "main\n", "SYPI-304: Add main change");
    git(repo, [
      "merge",
      "--quiet",
      "--no-ff",
      "merge-side",
      "-m",
      "SYPI-304: Merge ticket changes",
    ]);
    const merge = head(repo);
    const actualParents = git(repo, ["--no-replace-objects", "show", "-s", "--format=%P", merge]);
    assert.equal(actualParents.split(/\s+/u).length, 2);

    git(repo, ["replace", "--graft", merge, repo.base]);
    const hiddenMerge = history(repo, ["--range", repo.base, merge]);
    assert.notEqual(hiddenMerge.status, 0);
    assert.match(hiddenMerge.stderr, /replacement refs/u);
    assert.notEqual(git(repo, ["for-each-ref", "--format=%(refname)", "refs/replace/"]), "");

    git(repo, ["replace", "-d", merge]);
    const graftPath = git(repo, ["rev-parse", "--git-path", "info/grafts"]);
    writeFileSync(join(repo.directory, graftPath), `${merge} ${repo.base}\n`);
    const grafted = history(repo, ["--range", repo.base, merge]);
    assert.notEqual(grafted.status, 0);
    assert.match(grafted.stderr, /grafts/u);
    assert.equal(readFileSync(join(repo.directory, graftPath), "utf8"), `${merge} ${repo.base}\n`);

    rmSync(join(repo.directory, graftPath));
    const shallowPath = git(repo, ["rev-parse", "--git-path", "shallow"]);
    writeFileSync(join(repo.directory, shallowPath), `${repo.base}\n`);
    const shallow = history(repo, ["--range", repo.base, merge]);
    assert.notEqual(shallow.status, 0);
    assert.match(shallow.stderr, /shallow history/u);
  } finally {
    cleanup(repo);
  }
});

void test("safe rebase refuses dirty work and leaves unrelated refs unchanged", () => {
  const repo = fixture();
  try {
    git(repo, ["checkout", "--quiet", "-b", "ticket", repo.base]);
    const oldTip = commitFile(repo, "ticket.txt", "ticket\n", "SYPI-305: Add ticket change");
    git(repo, ["branch", "ticket-alias", oldTip]);

    git(repo, ["checkout", "--quiet", "main"]);
    const accepted = commitFile(
      repo,
      "accepted.txt",
      "accepted\n",
      "SYPI-306: Add accepted change",
    );
    git(repo, ["checkout", "--quiet", "ticket"]);

    writeFileSync(join(repo.directory, "shared.txt"), "uncommitted\n");
    const dirty = rebase(repo, accepted, repo.base);
    assert.notEqual(dirty.status, 0);
    assert.equal(head(repo), oldTip);
    assert.equal(readFileSync(join(repo.directory, "shared.txt"), "utf8"), "uncommitted\n");

    writeFileSync(join(repo.directory, "shared.txt"), "shared\n");
    const clean = rebase(repo, accepted, repo.base);
    assert.equal(clean.status, 0, clean.stderr);
    assert.equal(git(repo, ["rev-parse", "refs/heads/ticket-alias"]), oldTip);
    const rebased = head(repo);
    assert.notEqual(rebased, oldTip);
    assert.equal(git(repo, ["show", "-s", "--format=%P", rebased]), accepted);
    assert.equal(readFileSync(join(repo.directory, "ticket.txt"), "utf8"), "ticket\n");
    const checked = history(repo, ["--range", accepted, rebased]);
    assert.equal(checked.status, 0, checked.stderr);
  } finally {
    cleanup(repo);
  }
});

void test("conflict abort restores ticket tip and leaves accepted history unchanged", () => {
  const repo = fixture();
  try {
    git(repo, ["checkout", "--quiet", "-b", "ticket", repo.base]);
    const oldTip = commitFile(repo, "shared.txt", "ticket\n", "SYPI-307: Change shared file");
    git(repo, ["checkout", "--quiet", "main"]);
    const accepted = commitFile(repo, "shared.txt", "accepted\n", "SYPI-308: Change shared file");
    git(repo, ["checkout", "--quiet", "ticket"]);

    const conflict = rebase(repo, accepted, repo.base);
    assert.notEqual(conflict.status, 0);
    assert.notEqual(git(repo, ["status", "--porcelain"]), "");
    const aborted = gitResult(repo, ["rebase", "--abort"]);
    assert.equal(aborted.status, 0, aborted.stderr);
    assert.equal(head(repo), oldTip);
    assert.equal(git(repo, ["rev-parse", "refs/heads/main"]), accepted);
    assert.equal(readFileSync(join(repo.directory, "shared.txt"), "utf8"), "ticket\n");
    assert.equal(git(repo, ["status", "--porcelain"]), "");
  } finally {
    cleanup(repo);
  }
});

void test("stale fast forward refuses without modifying either ticket or accepted history", () => {
  const repo = fixture();
  try {
    git(repo, ["checkout", "--quiet", "-b", "ticket", repo.base]);
    const intermediate = commitFile(
      repo,
      "step-one.txt",
      "one\n",
      "SYPI-309: Add intermediate change",
    );
    const candidate = commitFile(repo, "step-two.txt", "two\n", "SYPI-309: Add final change");

    git(repo, ["checkout", "--quiet", "main"]);
    git(repo, ["merge", "--quiet", "--ff-only", intermediate]);
    assert.equal(
      gitResult(repo, ["merge-base", "--is-ancestor", intermediate, candidate]).status,
      0,
      "raw fast-forward is possible from the intermediate target",
    );

    const stale = history(repo, ["--expect-target", "refs/heads/main", repo.base, candidate]);
    assert.notEqual(stale.status, 0);
    assert.match(stale.stderr, /stale target refs\/heads\/main/u);
    assert.equal(git(repo, ["rev-parse", "refs/heads/main"]), intermediate);
    assert.equal(git(repo, ["rev-parse", "refs/heads/ticket"]), candidate);
    assert.equal(head(repo), intermediate);
    assert.equal(git(repo, ["status", "--porcelain"]), "");
  } finally {
    cleanup(repo);
  }
});

void test("rejects an alternate common directory without changing either repository", () => {
  const repo = fixture();
  try {
    git(repo, ["checkout", "--quiet", "-b", "ticket", repo.base]);
    const intermediate = commitFile(
      repo,
      "step-one.txt",
      "one\n",
      "SYPI-310: Add intermediate change",
    );
    const candidate = commitFile(repo, "step-two.txt", "two\n", "SYPI-310: Add final change");

    const permitted = history(repo, ["--expect-target", "refs/heads/main", repo.base, candidate]);
    assert.equal(permitted.status, 0, permitted.stderr);

    const alternateDirectory = join(repo.tempDirectory, "alternate");
    git(repo, [
      "clone",
      "--quiet",
      "--shared",
      "--branch",
      "main",
      repo.directory,
      alternateDirectory,
    ]);
    const alternate = { ...repo, directory: alternateDirectory };
    git(repo, ["checkout", "--quiet", "main"]);
    git(repo, ["merge", "--quiet", "--ff-only", intermediate]);

    const actualTip = git(repo, ["rev-parse", "refs/heads/main"]);
    assert.equal(actualTip, intermediate);
    assert.equal(git(alternate, ["rev-parse", "refs/heads/main"]), repo.base);
    const alternateCommonDir = git(alternate, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]);
    const redirectedEnv = { ...repo.env, GIT_COMMON_DIR: alternateCommonDir };
    assert.equal(
      git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"], redirectedEnv),
      alternateCommonDir,
    );

    const redirected = history(
      repo,
      ["--expect-target", "refs/heads/main", repo.base, candidate],
      redirectedEnv,
    );
    assert.notEqual(redirected.status, 0);
    assert.match(redirected.stderr, /GIT_COMMON_DIR redirects/u);

    assert.equal(git(repo, ["rev-parse", "refs/heads/main"]), actualTip);
    assert.equal(git(repo, ["rev-parse", "refs/heads/ticket"]), candidate);
    assert.equal(git(alternate, ["rev-parse", "refs/heads/main"]), repo.base);
    assert.equal(readFileSync(join(repo.directory, "step-one.txt"), "utf8"), "one\n");
    assert.equal(git(repo, ["status", "--porcelain"]), "");
    assert.equal(git(alternate, ["status", "--porcelain"]), "");
  } finally {
    cleanup(repo);
  }
});

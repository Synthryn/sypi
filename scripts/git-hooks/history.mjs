#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const COMMIT_MSG = fileURLToPath(new URL("./commit-msg", import.meta.url));
const ROUTING_ENV = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_REPLACE_REF_BASE",
];

function fail(message) {
  throw new Error(`history: ${message}`);
}

function git(repo, args, allowedStatuses = [0]) {
  const result = spawnSync("git", ["--no-replace-objects", "-C", repo, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
    maxBuffer: 1_000_000,
  });
  if (result.error) fail(`cannot run git ${args[0]}: ${result.error.message}`);
  if (!allowedStatuses.includes(result.status)) {
    fail(`git ${args[0]} failed: ${(result.stderr || `exit ${result.status}`).trim()}`);
  }
  return { status: result.status, stdout: result.stdout };
}

function repositoryRoot() {
  for (const key of ROUTING_ENV) {
    if (process.env[key]) fail(`${key} redirects repository operations`);
  }
  return git(process.cwd(), ["rev-parse", "--show-toplevel"]).stdout.trim();
}

function checkHistoryView(repo) {
  if (git(repo, ["rev-parse", "--is-shallow-repository"]).stdout.trim() !== "false") {
    fail("shallow history is incomplete");
  }
  const replacements = git(repo, [
    "for-each-ref",
    "--format=%(refname)",
    "refs/replace/",
  ]).stdout.trim();
  if (replacements) fail("replacement refs make the history view unavailable");

  const grafts = git(repo, ["rev-parse", "--git-path", "info/grafts"]).stdout.trim();
  if (existsSync(resolve(repo, grafts))) fail("grafts make the history view unavailable");
}

function objectFormat(repo) {
  const format = git(repo, ["rev-parse", "--show-object-format"]).stdout.trim();
  if (format !== "sha1" && format !== "sha256") fail(`unsupported object format: ${format}`);
  return format === "sha1" ? 40 : 64;
}

function requireCommit(repo, value, label, oidLength) {
  if (typeof value !== "string" || !new RegExp(`^[0-9a-f]{${oidLength}}$`, "u").test(value)) {
    fail(`${label} must be a full commit object ID`);
  }
  const resolved = git(repo, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${value}^{commit}`,
  ]).stdout.trim();
  if (resolved !== value) fail(`${label} is not a direct commit object`);
  return value;
}

function isAncestor(repo, ancestor, descendant) {
  return git(repo, ["merge-base", "--is-ancestor", ancestor, descendant], [0, 1]).status === 0;
}

function commitRecords(repo, base, candidate) {
  const output = git(repo, [
    "log",
    "--reverse",
    "--topo-order",
    "--format=%H%x00%P%x00%s%x00",
    `${base}..${candidate}`,
  ]).stdout;
  const fields = output.split("\0");
  const records = [];
  for (let index = 0; index + 2 < fields.length; index += 3) {
    const oid = fields[index].trim();
    if (!oid) continue;
    records.push({
      oid,
      parents: fields[index + 1].trim().split(/\s+/u).filter(Boolean),
      subject: fields[index + 2],
    });
  }
  if (records.length === 0) fail("candidate contains no commits after the explicit base");
  return records;
}

function validateSubjects(records) {
  const directory = mkdtempSync(join(tmpdir(), "sypi-history-"));
  const messageFile = join(directory, "MESSAGE");
  try {
    for (const { oid, subject } of records) {
      writeFileSync(messageFile, `${subject}\n`);
      const result = spawnSync(process.execPath, [COMMIT_MSG, messageFile], {
        encoding: "utf8",
        env: process.env,
        maxBuffer: 100_000,
      });
      if (result.error || result.status !== 0) {
        fail(
          `commit ${oid} has an invalid ticket subject: ${(result.stderr || result.error?.message || "rejected").trim()}`,
        );
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function validateRange(repo, baseValue, candidateValue) {
  checkHistoryView(repo);
  const oidLength = objectFormat(repo);
  const base = requireCommit(repo, baseValue, "base", oidLength);
  const candidate = requireCommit(repo, candidateValue, "candidate", oidLength);
  if (!isAncestor(repo, base, candidate)) fail("explicit base is not an ancestor of the candidate");

  const records = commitRecords(repo, base, candidate);
  for (const { oid, parents } of records) {
    if (parents.length !== 1)
      fail(`new commit ${oid} has ${parents.length} parents; exactly one is required`);
  }
  validateSubjects(records);
  return records.length;
}

function checkExpectedTarget(repo, ref, expectedValue, candidateValue) {
  checkHistoryView(repo);
  if (typeof ref !== "string" || !ref.startsWith("refs/heads/")) {
    fail("expected target must be a full local branch ref");
  }
  git(repo, ["check-ref-format", ref]);
  const oidLength = objectFormat(repo);
  const expected = requireCommit(repo, expectedValue, "expected target", oidLength);
  const candidate = requireCommit(repo, candidateValue, "candidate", oidLength);
  const current = git(repo, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${ref}^{commit}`,
  ]).stdout.trim();
  if (current !== expected) fail(`stale target ${ref}: expected ${expected}, found ${current}`);
  if (!isAncestor(repo, expected, candidate))
    fail("candidate cannot fast-forward from the expected target");
}

function main(args) {
  const repo = repositoryRoot();
  if (args[0] === "--range" && args.length === 3) {
    const count = validateRange(repo, args[1], args[2]);
    console.log(
      `history: accepted ${count} new single-parent ticket commit${count === 1 ? "" : "s"}`,
    );
    return;
  }
  if (args[0] === "--expect-target" && args.length === 4) {
    checkExpectedTarget(repo, args[1], args[2], args[3]);
    console.log(
      `history: ${args[1]} still matches its expected tip and candidate is fast-forwardable`,
    );
    return;
  }
  fail(
    "usage: history.mjs --range <base-oid> <candidate-oid> | --expect-target <local-ref> <expected-oid> <candidate-oid>",
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

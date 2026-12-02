import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const parse = createRequire(import.meta.url)("yaml").parse;
const workflow = parse(
  readFileSync(new URL("../../../.forgejo/workflows/ci.yml", import.meta.url), "utf8"),
);
const step = workflow.jobs.check.steps.find((s) => s.name === "record changed-path classification");

const run = (cwd, args, env = {}) =>
  spawnSync("git", args, { cwd, encoding: "utf8", env: { PATH: process.env.PATH, ...env } });

// An isolated two-commit repository; scripts/check-changed.mjs is a controlled stub that stands in
// for the helper's --plan boundary, while the actual inline workflow script classifies its output.
function fixture(helper) {
  const dir = mkdtempSync(join(tmpdir(), "sypi-profile-"));
  const id = [
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.invalid",
    "-c",
    "commit.gpgsign=false",
  ];
  run(dir, ["init", "-q"]);
  writeFileSync(join(dir, "a"), "1");
  run(dir, [...id, "add", "-A"]);
  run(dir, [...id, "commit", "-qm", "base"]);
  mkdirSync(join(dir, "scripts"));
  if (helper !== undefined) writeFileSync(join(dir, "scripts", "check-changed.mjs"), helper);
  writeFileSync(join(dir, "a"), "2");
  run(dir, [...id, "add", "-A"]);
  run(dir, [...id, "commit", "-qm", "head"]);
  const head = run(dir, ["rev-parse", "HEAD"]).stdout.trim();
  const base = run(dir, ["rev-parse", "HEAD~1"]).stdout.trim();
  return { dir, base, head };
}

function classify({ tier = "dev", helper, base, head, mutate }) {
  const f = fixture(helper);
  try {
    const env = {
      PATH: process.env.PATH,
      TIER: tier,
      EVENT_NAME: "pull_request",
      BASE_SHA: base ?? f.base,
      HEAD_SHA: head ?? f.head,
    };
    if (mutate) mutate(env, f);
    const result = spawnSync("/bin/bash", ["-e", "-o", "pipefail", "-c", step.run], {
      cwd: f.dir,
      env,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
}

const plan = (extra = {}) =>
  `console.log(JSON.stringify(${JSON.stringify({
    broaderQualificationRequired: false,
    paths: ["a"],
    selectedTests: ["a.test.ts"],
    reasons: [],
    ...extra,
  })}));`;

void test("a verified narrow plan on dev is recorded as narrow with its selections", () => {
  const record = classify({ helper: plan() });
  assert.equal(record.profile, "narrow");
  assert.deepEqual(record.selectedTests, ["a.test.ts"]);
});

void test("a broad plan keeps its reasons", () => {
  const record = classify({
    helper: plan({ broaderQualificationRequired: true, reasons: ["shared path"] }),
  });
  assert.equal(record.profile, "broad");
  assert.deepEqual(record.reasons, ["shared path"]);
});

void test("staging and master are always full and never consult the helper", () => {
  for (const tier of ["staging", "master"]) {
    const record = classify({ tier, helper: "process.exit(9);" });
    assert.equal(record.profile, "full", tier);
  }
});

void test("missing, failing, malformed or empty classifier output falls back to broad", () => {
  for (const helper of [
    undefined,
    "process.exit(2);",
    "console.log('not json');",
    plan({ broaderQualificationRequired: "no" }),
    plan({ selectedTests: [1] }),
    plan({ paths: "a" }),
  ]) {
    const record = classify({ helper });
    assert.equal(record.profile, "broad", String(helper));
    assert.ok(record.reasons.length > 0);
  }
});

void test("unknown, malformed, unrelated or all-zero base never classifies as narrow", () => {
  const cases = [
    { base: "" },
    { base: "main" },
    { base: "0".repeat(40) },
    { base: "f".repeat(40) },
    { head: "e".repeat(40) },
  ];
  for (const input of cases) {
    const record = classify({ helper: plan(), ...input });
    assert.equal(record.profile, "broad", JSON.stringify(input));
  }
  // Reversed ancestry: the claimed base is newer than head.
  const reversed = classify({
    helper: plan(),
    mutate: (env, f) => {
      env.BASE_SHA = f.head;
      env.HEAD_SHA = f.base;
    },
  });
  assert.equal(reversed.profile, "broad");
});

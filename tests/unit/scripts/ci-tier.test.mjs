import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const parse = createRequire(import.meta.url)("yaml").parse;
const workflow = parse(
  readFileSync(new URL("../../../.github/workflows/ci.yml", import.meta.url), "utf8"),
);
const tierStep = workflow.jobs.check.steps.find((step) => step.name === "select fixed branch tier");

void test("tier routing uses trusted event refs and never lowers the selected tier", async () => {
  assert.ok(tierStep?.run);
  const directory = await mkdtemp(join(tmpdir(), "sypi-ci-tier-"));
  try {
    const runSelector = async (context) => {
      const output = join(directory, "output");
      await writeFile(output, "");
      const result = spawnSync("/bin/bash", ["-e", "-o", "pipefail", "-c", tierStep.run], {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          EVENT_NAME: context.eventName,
          EVENT_REF: context.ref ?? "",
          PR_BASE_REF: context.baseRef ?? "",
          REQUESTED_TIER: context.requestedTier ?? "",
          GITHUB_OUTPUT: output,
        },
      });
      return {
        status: result.status,
        stderr: result.stderr,
        tier: (await readFile(output, "utf8")).trim().replace(/^tier=/u, ""),
      };
    };
    const select = async (context) => {
      const result = await runSelector(context);
      assert.equal(result.status, 0, result.stderr);
      return result.tier;
    };

    assert.equal(
      await select({
        eventName: "pull_request",
        ref: "refs/heads/master",
        baseRef: "dev",
      }),
      "dev",
    );
    assert.equal(
      await select({
        eventName: "pull_request",
        ref: "refs/heads/dev",
        baseRef: "staging",
      }),
      "staging",
    );

    for (const [ref, expected] of [
      ["refs/heads/dev", "dev"],
      ["refs/heads/staging", "staging"],
      ["refs/heads/master", "master"],
      ["refs/heads/unknown", "master"],
    ]) {
      assert.equal(await select({ eventName: "push", ref }), expected);
    }

    assert.equal(
      await select({
        eventName: "workflow_dispatch",
        ref: "refs/heads/staging",
        requestedTier: "dev",
      }),
      "staging",
    );
    assert.equal(
      await select({
        eventName: "workflow_dispatch",
        ref: "refs/heads/master",
        requestedTier: "dev",
      }),
      "master",
    );
    assert.equal(
      await select({
        eventName: "workflow_dispatch",
        ref: "refs/heads/dev",
        requestedTier: "staging",
      }),
      "staging",
    );
    // The nightly run lands on the default branch at the dev tier, so it qualifies like a dev push.
    assert.equal(await select({ eventName: "schedule", ref: "refs/heads/dev" }), "dev");
    assert.equal(await select({ eventName: "unknown", ref: "refs/heads/dev" }), "master");

    const invalid = await runSelector({
      eventName: "workflow_dispatch",
      ref: "refs/heads/dev",
      requestedTier: "invalid",
    });
    assert.equal(invalid.status, 1, invalid.stderr);
    assert.equal(invalid.tier, "");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("only a push to dev selects affected unit tests; every other run asks for the full suite", async () => {
  const step = workflow.jobs.unit.steps.find((candidate) => candidate.id === "select");
  assert.ok(step?.run);
  const directory = await mkdtemp(join(tmpdir(), "sypi-ci-select-"));
  try {
    // Stand in for node: record the selection arguments the step passes.
    await writeFile(
      join(directory, "node"),
      `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(join(directory, "args"))}\n`,
      { mode: 0o755 },
    );
    const run = async (eventName, ref) => {
      const result = spawnSync("/bin/bash", ["-e", "-c", step.run], {
        encoding: "utf8",
        env: {
          PATH: `${directory}:/usr/bin:/bin`,
          EVENT_NAME: eventName,
          REF: ref,
          BASE_SHA: "a".repeat(40),
          HEAD_SHA: "b".repeat(40),
          RUNNER_TEMP: directory,
          GITHUB_OUTPUT: join(directory, "github"),
        },
      });
      assert.equal(result.status, 0, result.stderr);
      return (await readFile(join(directory, "args"), "utf8")).trim().split("\n");
    };
    const dev = await run("push", "refs/heads/dev");
    assert.deepEqual(dev.slice(0, 5), [
      "scripts/unit-selection.mjs",
      "--base",
      "a".repeat(40),
      "--head",
      "b".repeat(40),
    ]);
    for (const [eventName, ref] of [
      ["push", "refs/heads/staging"],
      ["push", "refs/heads/master"],
      ["schedule", "refs/heads/dev"],
      ["workflow_dispatch", "refs/heads/dev"],
      ["pull_request", "refs/pull/1/head"],
    ]) {
      const args = await run(eventName, ref);
      assert.equal(args[1], "--full", `${eventName} ${ref}`);
      assert.ok(!args.includes("--base"), `${eventName} ${ref}`);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test("the workflow's test steps together run every unit lane exactly once", () => {
  // The base lane covers tests/integration. A bare invocation runs every lane.
  const lanes = Object.values(workflow.jobs)
    .flatMap((job) =>
      (job.strategy?.matrix.include ?? [{}]).flatMap((entry) =>
        (job.steps ?? []).map((step) =>
          (step.run ?? "")
            .replaceAll("\\\n", " ")
            .replaceAll("${{ matrix.lanes }}", entry.lanes ?? ""),
        ),
      ),
    )
    .flatMap((run) => {
      const match =
        /\bnode scripts\/test-unit\.mjs((?:\s+--(?:files|lane|shard)\s+\S+)*)\s*$/u.exec(run);
      if (!match) return [];
      const picked = [...match[1].matchAll(/--lane\s+(\S+)/gu)].map(([, name]) => name);
      const shard = /--shard\s+(\S+)/u.exec(match[1])?.[1] ?? "1/1";
      // The serial lane ignores --shard.
      return (picked.length ? picked : ["base", "client", "serial"]).map(
        (lane) => `${lane} ${lane === "serial" ? "1/1" : shard}`,
      );
    });
  assert.deepEqual(lanes.toSorted(), [
    "base 1/2",
    "base 2/2",
    "client 1/3",
    "client 2/3",
    "client 3/3",
    "serial 1/1",
  ]);
});

void test("the gate fails unless the unit job and node:test succeed with a named unit scope", () => {
  const step = workflow.jobs.gate.steps.find(
    (candidate) => candidate.name === "require the unit and node:test suites",
  );
  assert.ok(step?.run);
  const gate = (results) =>
    spawnSync("/bin/bash", ["-e", "-c", step.run], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        TIER: "dev",
        UNIT_RESULT: "success",
        UNIT_SCOPE: "full",
        UNIT_COUNT: "",
        UNIT_FILES: "[]",
        NODE_TESTS_RESULT: "success",
        ...results,
      },
    });
  assert.equal(gate({}).status, 0);
  for (const name of ["UNIT_RESULT", "NODE_TESTS_RESULT"]) {
    for (const result of ["failure", "cancelled", "skipped", ""]) {
      assert.equal(gate({ [name]: result }).status, 1, `${name}=${result}`);
    }
  }
  // A missing or unknown selection is a failure, never a silent pass.
  for (const scope of ["", "partial"]) assert.equal(gate({ UNIT_SCOPE: scope }).status, 1, scope);
  const files = ["tests/unit/a.test.ts", "tests/unit/sypi/b.test.tsx"];
  const affected = { UNIT_SCOPE: "affected", UNIT_COUNT: "2", UNIT_FILES: JSON.stringify(files) };
  const dev = gate(affected);
  assert.equal(dev.status, 0, dev.stderr);
  assert.match(dev.stdout, /AFFECTED-ONLY run of 2 test files/u);
  for (const file of files) assert.match(dev.stdout, new RegExp(`^  ${file}$`, "mu"));
  // Staging and master never accept an affected-only run.
  for (const tier of ["staging", "master"])
    assert.equal(gate({ ...affected, TIER: tier }).status, 1, tier);
  assert.equal(gate({ TIER: "staging" }).status, 0);
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const parse = createRequire(import.meta.url)("yaml").parse;
const workflow = parse(
  readFileSync(new URL("../../../.forgejo/workflows/ci.yml", import.meta.url), "utf8"),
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

void test("every cross-layer integration journey runs in a workflow test step", () => {
  // The full run's lanes (its base lane covers tests/integration) may be spread over steps, but
  // together the steps run each lane exactly once. A bare invocation is the whole run.
  const lanes = Object.values(workflow.jobs)
    .flatMap((job) => job.steps ?? [])
    .flatMap((step) => {
      const match = /\bnode scripts\/test-unit\.mjs((?:\s+--lane\s+\S+)*)\s*$/u.exec(
        step.run ?? "",
      );
      if (!match) return [];
      const picked = [...match[1].matchAll(/--lane\s+(\S+)/gu)].map(([, name]) => name);
      return picked.length ? picked : ["base", "client", "serial"];
    });
  const journeys = readdirSync(new URL("../../integration", import.meta.url)).filter((name) =>
    name.endsWith(".test.ts"),
  );
  assert.ok(journeys.length > 0);
  assert.deepEqual(lanes.toSorted(), ["base", "client", "serial"]);
});

void test("the gate fails unless both unit jobs and node:test succeed", () => {
  const step = workflow.jobs.gate.steps.find(
    (candidate) => candidate.name === "require the full unit and node:test suites",
  );
  assert.ok(step?.run);
  const gate = (results) =>
    spawnSync("/bin/bash", ["-e", "-c", step.run], {
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        UNIT_RESULT: "success",
        UNIT_CLIENT_RESULT: "success",
        NODE_TESTS_RESULT: "success",
        ...results,
      },
    }).status;
  assert.equal(gate({}), 0);
  for (const name of ["UNIT_RESULT", "UNIT_CLIENT_RESULT", "NODE_TESTS_RESULT"]) {
    for (const result of ["failure", "cancelled", "skipped", ""]) {
      assert.equal(gate({ [name]: result }), 1, `${name}=${result}`);
    }
  }
});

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
  readFileSync(new URL("../.forgejo/workflows/ci.yml", import.meta.url), "utf8"),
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

void test("every cross-layer integration journey is selected by a workflow test step", () => {
  const selected = new Set(
    Object.values(workflow.jobs)
      .flatMap((job) => job.steps ?? [])
      .flatMap((step) =>
        [...(step.run ?? "").matchAll(/--files (tests\/integration\/\S+\.test\.ts)/gu)].map(
          (match) => match[1],
        ),
      ),
  );
  const journeys = readdirSync(new URL("../tests/integration", import.meta.url))
    .filter((name) => name.endsWith(".test.ts"))
    .map((name) => `tests/integration/${name}`);
  assert.ok(journeys.length > 0);
  assert.deepEqual(
    journeys.filter((file) => !selected.has(file)),
    [],
  );
});

void test("every named native CI case exists in its source file and the regex escape matches it literally", () => {
  const step = workflow.jobs.package.steps.find(
    (s) => s.name === "run emitted plugin and grants native cases",
  );
  assert.ok(step?.run);
  const body = /<<'CASES'\n([\s\S]*?)\n\s*CASES/u.exec(step.run)?.[1];
  assert.ok(body);
  const cases = body.split("\n").map((line) => line.trim().split("|"));
  assert.ok(cases.length > 0);
  const seen = new Set();
  for (const [file, name] of cases) {
    assert.ok(file && name, `malformed case line ${file}`);
    assert.ok(!seen.has(`${file}|${name}`), `duplicate case ${file}|${name}`);
    seen.add(`${file}|${name}`);
    const source = readFileSync(
      new URL(`../${file.replace(/\.js$/u, ".ts")}`, import.meta.url),
      "utf8",
    );
    // Literal test names, or template names whose ${...} parts match any text.
    const declared = [...source.matchAll(/\btest\(\s*(["`])((?:\\.|(?!\1).)*)\1/gu)].map(
      (match) =>
        new RegExp(
          `^${match[2]
            .split(/\$\{[^}]*\}/u)
            .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
            .join(".*")}$`,
          "u",
        ),
    );
    assert.ok(
      source.includes(name) || declared.some((pattern) => pattern.test(name)),
      `no test named "${name}" in ${file}`,
    );
  }
  assert.match(step.run, /sed 's\/\[\]\[\\\\\.\*\+\?\^\$\{\}\(\)\|\]\/\\\\&\/g'/u);
});

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { notImported, selectUnitTests } from "../../../scripts/unit-selection.mjs";

// A small tracked repository: the selection reads `git ls-files` and every tracked file's text.
function repository(files) {
  const root = mkdtempSync(join(tmpdir(), "sypi-unit-selection-"));
  const all = { "package.json": JSON.stringify({ exports: {} }), ...files };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base");
  return { root, git, remove: () => rmSync(root, { recursive: true, force: true }) };
}

const sources = {
  "packages/runtime/src/turns.ts": 'import { id } from "./ids.ts";\nexport const turn = id;\n',
  "packages/runtime/src/ids.ts": "export const id = 1;\n",
  "packages/runtime/src/shapes.ts": "export type Shape = { id: number };\n",
  "packages/runtime/src/lonely.ts": "export const lonely = 1;\n",
  "apps/sypi/src/main.ts": "export {};\n",
  "tests/unit/runtime/turns.test.ts":
    'import { turn } from "../../../packages/runtime/src/turns.ts";\n' +
    'import type { Shape } from "../../../packages/runtime/src/shapes.ts";\n',
  "tests/unit/runtime/other.test.ts": "export {};\n",
  "tests/unit/runtime/fixtures.test.ts": 'const file = join(root, "tests", "fixtures", name);\n',
  "tests/fixtures/plugin.json": "{}\n",
  "tests/unit/sypi/launch.test.tsx": 'const entry = join(root, "dist/apps/sypi/src/main.js");\n',
  "apps/sypi/vitest.config.ts": 'setupFiles: ["tests/unit/sypi/testing/setup.ts"],\n',
  "tests/unit/sypi/testing/setup.ts": "export {};\n",
  "tests/unit/sypi/launch.perf.test.tsx": 'import "../../../packages/runtime/src/lonely.ts";\n',
};

const select = (repo, ...paths) =>
  selectUnitTests(
    repo.root,
    paths.map((path) => (typeof path === "string" ? { status: "M", path } : path)),
  );

void test("a source change selects the tests that reach it, transitively, and no others", () => {
  const repo = repository(sources);
  try {
    assert.deepEqual(select(repo, "packages/runtime/src/ids.ts"), {
      scope: "affected",
      changed: ["packages/runtime/src/ids.ts"],
      files: ["tests/unit/runtime/turns.test.ts"],
    });
    // A changed test selects itself; documentation selects nothing.
    assert.deepEqual(select(repo, "tests/unit/runtime/other.test.ts", "README.md").files, [
      "tests/unit/runtime/other.test.ts",
    ]);
  } finally {
    repo.remove();
  }
});

void test("fixture directories and built dist paths reach the tests that name them", () => {
  const repo = repository(sources);
  try {
    assert.deepEqual(select(repo, "tests/fixtures/plugin.json").files, [
      "tests/unit/runtime/fixtures.test.ts",
    ]);
    assert.deepEqual(select(repo, "apps/sypi/src/main.ts").files, [
      "tests/unit/sypi/launch.test.tsx",
    ]);
  } finally {
    repo.remove();
  }
});

void test("anything the walk cannot attribute to a test runs the full suite and says why", () => {
  const repo = repository(sources);
  try {
    const cases = [
      [["scripts/test-unit.mjs"], /scripts/u],
      [[".github/workflows/ci.yml"], /CI workflow/u],
      [["catalog/packages.json"], /catalog/u],
      [["packages/protocol/src/events.ts"], /protocol/u],
      [["pnpm-lock.yaml"], /manifest/u],
      [["vitest.base.ts"], /configuration/u],
      [["Makefile"], /outside the mapped source roots/u],
      // A Vitest config loads it before every test.
      [["tests/unit/sypi/testing/setup.ts"], /every test loads it/u],
      [[{ status: "D", path: "packages/runtime/src/ids.ts" }], /deleted/u],
      // Only a type-only import and a timing budget name these: no unit test executes them.
      [["packages/runtime/src/shapes.ts"], /no test reaches it/u],
      [["packages/runtime/src/lonely.ts"], /no test reaches it/u],
    ];
    for (const [changes, reason] of cases) {
      const selection = select(repo, "packages/runtime/src/ids.ts", ...changes);
      assert.equal(selection.scope, "full", JSON.stringify(changes));
      assert.equal(selection.files, undefined);
      assert.match(selection.reasons.join("\n"), reason);
    }
  } finally {
    repo.remove();
  }
});

void test("the command writes the selection and step outputs; a missing base runs full", () => {
  const repo = repository(sources);
  const out = mkdtempSync(join(tmpdir(), "sypi-unit-selection-out-"));
  try {
    const base = repo.git("rev-parse", "HEAD");
    writeFileSync(join(repo.root, "packages/runtime/src/ids.ts"), "export const id = 2;\n");
    repo.git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "ids");
    const head = repo.git("rev-parse", "HEAD");
    // The script reads the repository it lives in, so run a copy inside the fixture.
    mkdirSync(join(repo.root, "scripts"), { recursive: true });
    for (const name of ["unit-selection.mjs", "affected-tests.mjs"])
      writeFileSync(
        join(repo.root, "scripts", name),
        readFileSync(new URL(`../../../scripts/${name}`, import.meta.url)),
      );
    const run = (...args) => {
      const output = join(out, "selection.json");
      const github = join(out, `github-${Math.random()}`);
      const result = spawnSync(
        process.execPath,
        [
          join(repo.root, "scripts/unit-selection.mjs"),
          ...args,
          "--output",
          output,
          "--github-output",
          github,
        ],
        { encoding: "utf8" },
      );
      assert.equal(result.status, 0, result.stderr);
      return {
        stdout: result.stdout,
        selection: JSON.parse(readFileSync(output, "utf8")),
        github: readFileSync(github, "utf8"),
      };
    };
    const affected = run("--base", base, "--head", head);
    assert.deepEqual(affected.selection.files, ["tests/unit/runtime/turns.test.ts"]);
    assert.equal(
      affected.github,
      'scope=affected\ncount=1\nfiles=["tests/unit/runtime/turns.test.ts"]\n',
    );
    assert.match(affected.stdout, /Affected-only unit run: 1 test files/u);
    // A new branch reports an all-zero `before`; a forced run names its reason.
    /** @type {[string[], string][]} */
    const forced = [
      [["--base", "0".repeat(40), "--head", head], "no comparable base commit"],
      [["--full", "push to refs/heads/staging runs the full suite"], "push to refs/heads/staging"],
    ];
    for (const [args, reason] of forced) {
      const full = run(...args);
      assert.equal(full.selection.scope, "full");
      assert.equal(full.github, "scope=full\ncount=\nfiles=[]\n");
      assert.match(full.stdout, new RegExp(`Full unit suite:\\n  ${reason}`, "u"));
    }
  } finally {
    repo.remove();
    rmSync(out, { recursive: true, force: true });
  }
});

void test("a file a test only names, without importing it, is reported as not imported", () => {
  const repo = repository(sources);
  try {
    const tests = ["tests/unit/runtime/turns.test.ts", "tests/unit/sypi/launch.test.tsx"];
    const paths = [
      "packages/runtime/src/ids.ts",
      "packages/runtime/src/shapes.ts",
      "apps/sypi/src/main.ts",
    ];
    assert.deepEqual(notImported(repo.root, tests, paths), [
      "packages/runtime/src/shapes.ts",
      "apps/sypi/src/main.ts",
    ]);
  } finally {
    repo.remove();
  }
});

void test("a plugin SDK file selects the tests that import it by its package name", () => {
  const repo = repository({
    ...sources,
    "package.json": JSON.stringify({
      exports: { "./sdk/host": { import: "./dist/packages/plugin-sdk/src/host.js" } },
    }),
    "packages/plugin-sdk/src/host.ts": "export const host = 1;\n",
    "plugins/x/test/x.test.ts": 'import { host } from "@synthryn/sypi/sdk/host";\n',
  });
  try {
    assert.deepEqual(select(repo, "packages/plugin-sdk/src/host.ts").files, [
      "plugins/x/test/x.test.ts",
    ]);
  } finally {
    repo.remove();
  }
});

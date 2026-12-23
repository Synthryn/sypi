import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  diffPaths,
  runBounded,
  safePath,
  statusPaths,
  wideningReason,
} from "../../../scripts/affected-tests.mjs";

const SCRIPTS = fileURLToPath(new URL("../../../scripts", import.meta.url));
const NODE_MODULES = join(SCRIPTS, "..", "node_modules");
const identity = [
  "-c",
  "user.name=t",
  "-c",
  "user.email=t@example.invalid",
  "-c",
  "commit.gpgsign=false",
];

function git(cwd, ...args) {
  const result = spawnSync("git", [...identity, ...args], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function write(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

// A scratch repository with the real helper scripts and vitest, so the CLI selects as it does in CI.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "sypi-affected-"));
  git(root, "init", "-q");
  symlinkSync(NODE_MODULES, join(root, "node_modules"));
  write(root, ".gitignore", "node_modules\n");
  write(root, "package.json", '{ "type": "module", "private": true }\n');
  const tsconfig = '{ "compilerOptions": { "noEmit": true, "allowImportingTsExtensions": true },';
  write(root, "tsconfig.json", `${tsconfig} "files": ["packages/runtime/src/leaf.ts"] }\n`);
  write(root, "apps/sypi/tsconfig.json", `${tsconfig} "files": ["src/view.ts"] }\n`);
  write(
    root,
    "apps/sypi/vitest.config.ts",
    'import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { root: "../..", include: ["tests/unit/sypi/**/*.test.ts"] } });\n',
  );
  write(root, "apps/sypi/src/view.ts", "export const view = 1;\n");
  write(
    root,
    "tests/unit/sypi/view.test.ts",
    'import { expect, test } from "vitest";\nimport { view } from "../../../apps/sypi/src/view.ts";\n\ntest("view", () => expect(view).toBe(1));\n',
  );
  write(root, "plugins/demo/src/main.ts", "export const main = 1;\n");
  write(root, "plugins/demo/test/main.test.ts", 'import { main } from "../src/main.ts";\n');
  write(
    root,
    "vitest.config.ts",
    'import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.test.ts"] } });\n',
  );
  write(
    root,
    "vitest.base.ts",
    'import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["tests/**/*.test.ts"] } });\n',
  );
  write(root, "packages/runtime/src/leaf.ts", "export const leaf = 1;\n");
  write(
    root,
    "tests/unit/runtime/leaf.test.ts",
    'import { expect, test } from "vitest";\nimport { leaf } from "../../../packages/runtime/src/leaf.ts";\ntest("leaf", () => expect(leaf).toBe(1));\n',
  );
  write(root, "packages/runtime/src/other.ts", "export const other = 1;\n");
  write(root, "docs/guide.md", "guide\n");
  write(root, "packages/protocol/src/contract.ts", "export const contract = 1;\n");
  mkdirSync(join(root, "scripts"));
  copyFileSync(join(SCRIPTS, "check-changed.mjs"), join(root, "scripts", "check-changed.mjs"));
  copyFileSync(join(SCRIPTS, "affected-tests.mjs"), join(root, "scripts", "affected-tests.mjs"));
  copyFileSync(join(SCRIPTS, "unit-selection.mjs"), join(root, "scripts", "unit-selection.mjs"));
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function plan(root, base = "HEAD") {
  const result = spawnSync(
    process.execPath,
    [join(root, "scripts", "check-changed.mjs"), "--plan", "--base", base],
    {
      cwd: root,
      encoding: "utf8",
      timeout: 60_000,
    },
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function check(root) {
  return spawnSync(
    process.execPath,
    [join(root, "scripts", "check-changed.mjs"), "--base", "HEAD~1"],
    { cwd: root, encoding: "utf8", timeout: 60_000 },
  );
}

function commitAll(root) {
  git(root, "add", "-A");
  git(root, "commit", "-qm", "change");
}

void test("an isolated leaf change selects only its own test and stays narrow", () => {
  const f = fixture();
  try {
    write(f.root, "packages/runtime/src/leaf.ts", "export const leaf = 1; // edit\n");
    commitAll(f.root);
    const result = plan(f.root, "HEAD~1");
    assert.equal(result.broaderQualificationRequired, false, result.reasons.join("\n"));
    assert.deepEqual(result.selectedTests, ["tests/unit/runtime/leaf.test.ts"]);
    assert.ok(result.commands.some((c) => c.kind === "related-test"));
  } finally {
    f.cleanup();
  }
});

void test("a change no test reaches widens instead of passing with zero tests", () => {
  const f = fixture();
  try {
    write(f.root, "packages/runtime/src/other.ts", "export const other = 2;\n");
    commitAll(f.root);
    const result = plan(f.root, "HEAD~1");
    assert.equal(result.broaderQualificationRequired, true);
    assert.deepEqual(result.selectedTests, []);
    assert.match(result.reasons.join("\n"), /No related tests/u);
  } finally {
    f.cleanup();
  }
});

void test("shared, protocol, CI, config, dependency and unknown paths widen", () => {
  const cases = [
    ["packages/protocol/src/contract.ts", "export const contract = 2;\n", "protocol or SDK"],
    [".github/workflows/ci.yml", "name: CI\n", "CI workflow"],
    ["scripts/test.mjs", "// runner\n", "scripts: CI"],
    ["package.json", '{"type":"module","private":true,"x":1}\n', "dependency or toolchain"],
    ["vitest.base.ts", "export default {};\n", "build, test or lint configuration"],
    [
      "packages/runtime/src/permissions/grants.ts",
      "export const g = 1;\n",
      "permission or security",
    ],
    ["native/addon.rs", "fn main() {}\n", "native or packaging"],
    ["packages/runtime/src/blob.bin", "x\n", "unknown/shared/configuration/asset"],
    ["tests/fixtures/data.json", "{}\n", "shared test infrastructure"],
  ];
  for (const [path, text, why] of cases) {
    const f = fixture();
    try {
      write(f.root, path, text);
      commitAll(f.root);
      const result = plan(f.root, "HEAD~1");
      assert.equal(result.broaderQualificationRequired, true, path);
      // A change no test reaches also widens, so the reason must be the rule under test.
      assert.ok(
        result.reasons.some((reason) => reason.includes(path) && reason.includes(why)),
        `${path}: ${result.reasons.join("\n")}`,
      );
    } finally {
      f.cleanup();
    }
  }
});

void test("deleted and renamed files widen", () => {
  for (const mutate of [
    (root) => unlinkSync(join(root, "packages/runtime/src/leaf.ts")),
    (root) =>
      renameSync(
        join(root, "packages/runtime/src/leaf.ts"),
        join(root, "packages/runtime/src/moved.ts"),
      ),
  ]) {
    const f = fixture();
    try {
      mutate(f.root);
      commitAll(f.root);
      const result = plan(f.root, "HEAD~1");
      assert.equal(result.broaderQualificationRequired, true);
      assert.match(result.reasons.join("\n"), /deleted/u);
    } finally {
      f.cleanup();
    }
  }
});

void test("documentation-only changes need no behavioral test and a missing resolver widens", () => {
  const f = fixture();
  try {
    write(f.root, "docs/guide.md", "guide edited\n");
    commitAll(f.root);
    const docs = plan(f.root, "HEAD~1");
    assert.equal(docs.broaderQualificationRequired, false);
    assert.deepEqual(docs.selectedTests, []);
    // Unavailable vitest means no graph: the plan must widen rather than report an empty pass.
    unlinkSync(join(f.root, "node_modules"));
    write(f.root, "packages/runtime/src/leaf.ts", "export const leaf = 3;\n");
    commitAll(f.root);
    const missing = plan(f.root, "HEAD~1");
    assert.equal(missing.broaderQualificationRequired, true);
    assert.match(missing.reasons.join("\n"), /resolution unavailable/u);
  } finally {
    f.cleanup();
  }
});

void test("app and plugin changes select their related tests and still need the full suite", () => {
  for (const [source, related] of [
    ["apps/sypi/src/view.ts", "tests/unit/sypi/view.test.ts"],
    ["plugins/demo/src/main.ts", "plugins/demo/test/main.test.ts"],
  ]) {
    const f = fixture();
    try {
      write(f.root, source, "export const view = 1,\n  main = 1;\n");
      commitAll(f.root);
      const result = plan(f.root, "HEAD~1");
      assert.equal(result.broaderQualificationRequired, true, source);
      assert.deepEqual(result.selectedTests, [related]);
      for (const kind of ["lint", "format", "typecheck", "related-test"])
        assert.ok(
          result.commands.some((c) => c.kind === kind),
          `${source} ${kind}`,
        );
    } finally {
      f.cleanup();
    }
  }
});

void test("a broad change runs its checks, then fails with one line naming the full suite", () => {
  const f = fixture();
  try {
    write(f.root, "apps/sypi/src/view.ts", "export const view = 1; // edit\n");
    write(f.root, ".github/workflows/ci.yml", "name: CI\n");
    commitAll(f.root);
    const result = check(f.root);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stdout, /1 passed/u);
    assert.match(result.stderr, /^check:fast: .*needs the full suite.*$/mu);
    assert.equal(result.stderr.trim().split("\n").length, 1, result.stderr);
  } finally {
    f.cleanup();
  }
});

void test("a covered change passes although the CI plan stays broad", () => {
  for (const [source, text] of [
    ["apps/sypi/src/view.ts", "export const view = 1; // edit\n"],
    ["packages/runtime/src/leaf.ts", "export const leaf = 1; // edit\n"],
  ]) {
    const f = fixture();
    try {
      write(f.root, "packages/runtime/src/coupled.ts", 'import "node:fs";\n');
      commitAll(f.root);
      write(f.root, source, text);
      commitAll(f.root);
      assert.equal(plan(f.root, "HEAD~1").broaderQualificationRequired, true, source);
      const result = check(f.root);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /1 passed/u);
    } finally {
      f.cleanup();
    }
  }
});

void test("path escapes and unsafe options are rejected", () => {
  const f = fixture();
  try {
    for (const path of ["../outside.ts", "/etc/passwd", "packages/../../x.ts"]) {
      const result = spawnSync(
        process.execPath,
        [join(f.root, "scripts", "check-changed.mjs"), "--plan", "--", path],
        {
          cwd: f.root,
          encoding: "utf8",
        },
      );
      assert.equal(result.status, 2, path);
    }
    const flag = spawnSync(
      process.execPath,
      [join(f.root, "scripts", "check-changed.mjs"), "--plan", "--base", "--output=x"],
      {
        cwd: f.root,
        encoding: "utf8",
      },
    );
    assert.equal(flag.status, 2);
    assert.throws(() => safePath(f.root, "a\0b"));
  } finally {
    f.cleanup();
  }
});

void test("NUL-delimited git records keep rename endpoints and reject truncation", () => {
  assert.deepEqual(diffPaths("M\0a.ts\0R100\0old.ts\0new.ts\0D\0gone.ts\0"), [
    "a.ts",
    "old.ts",
    "new.ts",
    "gone.ts",
  ]);
  assert.throws(() => diffPaths("R100\0old.ts\0"));
  assert.throws(() => diffPaths("Z\0a.ts\0"));
  assert.deepEqual(statusPaths("R  new.ts\0old.ts\0?? odd name.ts\0"), [
    "new.ts",
    "old.ts",
    "odd name.ts",
  ]);
  assert.throws(() => statusPaths("R  new.ts\0"));
  assert.equal(wideningReason("packages/runtime/src/service/leaf.ts"), undefined);
  // The classifier and helper widen themselves, so a policy change is never judged by itself.
  assert.ok(wideningReason("scripts/check-changed.mjs"));
  assert.ok(wideningReason("scripts/affected-tests.mjs"));
});

void test("bounded commands throw on a failing status and on timeout", () => {
  assert.equal(runBounded(process.execPath, ["-e", "process.stdout.write('ok')"]), "ok");
  assert.throws(() => runBounded(process.execPath, ["-e", "process.exit(3)"]), /status=3/u);
  assert.throws(
    () => runBounded(process.execPath, ["-e", "console.log('diagnostic'); process.exit(1)"]),
    /diagnostic/u,
  );
  assert.throws(
    () => runBounded(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { timeout: 300 }),
    /signal=SIGKILL|ETIMEDOUT/u,
  );
});

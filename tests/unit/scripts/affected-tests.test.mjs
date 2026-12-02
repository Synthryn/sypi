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

// Scratch repository with the production helper scripts copied in and the real vitest linked, so
// the CLI classifies and selects through its actual production path. Nothing is executed beyond
// --plan, and no test of the host checkout is touched.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "sypi-affected-"));
  git(root, "init", "-q");
  symlinkSync(NODE_MODULES, join(root, "node_modules"));
  write(root, ".gitignore", "node_modules\n");
  write(root, "package.json", '{"type":"module","private":true}\n');
  write(
    root,
    "vitest.config.ts",
    'import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.test.ts"] } });\n',
  );
  write(
    root,
    "vitest.base.ts",
    'import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["packages/**/*.test.ts"] } });\n',
  );
  write(root, "packages/runtime/src/leaf.ts", "export const leaf = 1;\n");
  write(
    root,
    "packages/runtime/src/leaf.test.ts",
    'import { expect, test } from "vitest";\nimport { leaf } from "./leaf.ts";\ntest("leaf", () => expect(leaf).toBe(1));\n',
  );
  write(root, "packages/runtime/src/other.ts", "export const other = 1;\n");
  write(root, "docs/guide.md", "guide\n");
  write(root, "packages/protocol/src/contract.ts", "export const contract = 1;\n");
  copyFileSync(join(SCRIPTS, "check-changed.mjs"), join(root, "scripts-check-changed.mjs"));
  mkdirSync(join(root, "scripts"));
  renameSync(join(root, "scripts-check-changed.mjs"), join(root, "scripts", "check-changed.mjs"));
  copyFileSync(join(SCRIPTS, "affected-tests.mjs"), join(root, "scripts", "affected-tests.mjs"));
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
    assert.deepEqual(result.selectedTests, ["packages/runtime/src/leaf.test.ts"]);
    assert.ok(result.commands.some((c) => c.kind === "selected-test"));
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
    ["packages/protocol/src/contract.ts", "export const contract = 2;\n"],
    [".forgejo/workflows/ci.yml", "name: CI\n"],
    ["scripts/test.mjs", "// runner\n"],
    ["package.json", '{"type":"module","private":true,"x":1}\n'],
    ["vitest.base.ts", "export default {};\n"],
    ["packages/runtime/src/permissions/grants.ts", "export const g = 1;\n"],
    ["native/addon.rs", "fn main() {}\n"],
    ["packages/runtime/src/blob.bin", "x\n"],
    ["tests/fixtures/data.json", "{}\n"],
  ];
  for (const [path, text] of cases) {
    const f = fixture();
    try {
      write(f.root, path, text);
      commitAll(f.root);
      const result = plan(f.root, "HEAD~1");
      assert.equal(result.broaderQualificationRequired, true, path);
      assert.ok(result.reasons.length > 0, path);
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

void test("a non-plan run refuses a broad classification without running commands", () => {
  const f = fixture();
  try {
    write(f.root, "package.json", '{"type":"module","private":true,"x":2}\n');
    commitAll(f.root);
    const result = spawnSync(
      process.execPath,
      [join(f.root, "scripts", "check-changed.mjs"), "--base", "HEAD~1"],
      {
        cwd: f.root,
        encoding: "utf8",
        timeout: 60_000,
      },
    );
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /broaderQualificationRequired":true/u);
  } finally {
    f.cleanup();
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

void test("bounded commands fail honestly on status, timeout and signal", () => {
  assert.equal(runBounded(process.execPath, ["-e", "process.stdout.write('ok')"]), "ok");
  assert.throws(() => runBounded(process.execPath, ["-e", "process.exit(3)"]), /status=3/u);
  assert.throws(
    () => runBounded(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { timeout: 300 }),
    /signal=SIGKILL|ETIMEDOUT/u,
  );
});

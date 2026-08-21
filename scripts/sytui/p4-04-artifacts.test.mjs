import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "../..");
const SCRIPT = resolve(ROOT, "scripts/sytui/p4-04-artifacts.mjs");
const TEST_TMP = realpathSync(tmpdir());
const { canonicalRoot, configuredControlRoot, parseArguments, writeBundle } = await import(
  pathToFileURL(SCRIPT)
);
const { createDedicatedEnvironmentManifest } = await import(
  pathToFileURL(join(ROOT, "packages/sytui-testing/dist/index.js"))
);
const { serializeCanonicalJson, sha256Text } = await import(
  pathToFileURL(join(ROOT, "packages/sytui-spec/dist/index.js"))
);

function hashFile(path) {
  return existsSync(path)
    ? createHash("sha256").update(readFileSync(path)).digest("hex")
    : sha256Text(`missing:${path}`);
}

function implementationArtifactHash() {
  return sha256Text(
    serializeCanonicalJson({
      packageLock: hashFile(join(ROOT, "package-lock.json")),
      benchmark: hashFile(join(ROOT, "packages/sytui-testing/src/benchmarks.ts")),
      dedicated: hashFile(join(ROOT, "packages/sytui-testing/src/dedicated-benchmarks.ts")),
    }),
  );
}

function timingManifest() {
  const routeHash = sha256Text(
    serializeCanonicalJson({
      routeId: "headless-memory",
      topology: "scene-admission -> retained-host -> CellFrame",
      terminal: false,
      network: false,
    }),
  );
  return createDedicatedEnvironmentManifest(
    [
      {
        availability: "available",
        allocator: "V8/Node test allocator",
        dedicatedHost: true,
        environment: {
          architecture: "x64",
          artifactHash: implementationArtifactHash(),
          clock: "performance.now monotonic; wall clock excluded",
          compiler: "TypeScript native-free reference",
          cpu: "dedicated test cpu",
          environmentId: "linux-x64-dedicated",
          memoryBytes: 1,
          os: "linux test",
          powerPolicy: "fixed",
          routeHash,
          runtime: "Node test",
        },
        limitations: [],
        nextCommand: null,
        route: { routeHash, routeId: "headless-memory", topology: "memory" },
        thermalPolicy: "fixed",
        timingGate: true,
        clockMetadata: {
          resolutionMicros: null,
          source: "monotonic",
          traces: "disabled",
          unit: "microseconds",
          wallClock: "excluded",
        },
      },
    ],
    {
      availability: "unavailable",
      correctness: "unavailable",
      limitations: ["test host unavailable"],
      nextCommand: "pwsh -NoProfile -File scripts/sytui/p4-04-windows-diagnostics.ps1",
      performance: "unavailable",
      platform: "windows-x64",
      source: "hermetic test capability probe",
    },
  );
}

test("uses portable defaults and rejects non-canonical output roots", () => {
  const source = readFileSync(SCRIPT, "utf8");
  assert.doesNotMatch(source, /\/Users\/jarod\/Projects\/SyTUI/u);
  const root = mkdtempSync(join(TEST_TMP, "sytui-p4-04-root-"));
  try {
    assert.equal(parseArguments(["--", "--output", root]).output, root);
    assert.throws(
      () => parseArguments(["--", "--output"]),
      /--output requires an absolute directory/u,
    );
    assert.throws(
      () => parseArguments(["--", "--output", "relative-output"]),
      /must be an absolute canonical directory/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("uses the SyPi state root when no SyTUI control root is configured", () => {
  const root = mkdtempSync(join(TEST_TMP, "sytui-p4-04-state-root-"));
  try {
    assert.equal(configuredControlRoot({ SYPI_CODING_AGENT_DIR: root }), root);
    assert.equal(
      configuredControlRoot({
        SYPI_CODING_AGENT_DIR: root,
        SYTUI_CONTROL_ROOT: join(root, "control"),
      }),
      join(root, "control"),
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("rejects a root below an existing symbolic-link ancestor", () => {
  const root = mkdtempSync(join(TEST_TMP, "sytui-p4-04-symlink-root-"));
  const target = join(root, "target");
  const link = join(root, "link");
  const nested = join(link, "nested");
  try {
    mkdirSync(target);
    mkdirSync(join(target, "nested"));
    symlinkSync(target, link, "dir");
    assert.throws(
      () => canonicalRoot(nested, "test root"),
      /test root must not contain symbolic links/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

function run(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60_000,
  });
}

test("production case runner emits accepted-shaped timing artifacts", () => {
  const root = mkdtempSync(join(TEST_TMP, "sytui-p4-04-artifacts-"));
  try {
    const manifestPath = join(root, "environment-manifest.json");
    const output = join(root, "timing-output");
    writeFileSync(manifestPath, `${JSON.stringify(timingManifest(), null, 2)}\n`);
    const result = run(["--", "--manifest", manifestPath, "--output", output]);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).status, "available");
    const report = JSON.parse(readFileSync(join(output, "W00-W11-results.json"), "utf8"));
    const resources = JSON.parse(readFileSync(join(output, "resource-counters.json"), "utf8"));
    assert.equal(report.timingGate, true);
    assert.equal(report.status, "available");
    assert.equal(report.records.length, 12);
    assert.ok(
      report.records.every(
        (record) =>
          record.result.status === "available" &&
          record.result.samples >= 30 &&
          record.samplesMicros.length === record.result.samples &&
          record.caseResults.length === record.cases.length &&
          record.caseResults.every(
            (caseResult) =>
              caseResult.status === "available" &&
              caseResult.samplesMicros.length >= 30 &&
              caseResult.timing.claimed === true &&
              caseResult.timing.status === "enabled",
          ),
      ),
    );
    assert.equal(resources.records.length, report.records.length);
    assert.ok(
      resources.records.every(
        (resource) => resource.caseResources.length === resource.cases.length,
      ),
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("local conditional diagnostics remain fail-closed", () => {
  const root = mkdtempSync(join(TEST_TMP, "sytui-p4-04-conditional-"));
  try {
    const output = join(root, "conditional-output");
    const result = run(["--", "--output", output]);

    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /native-gate artifacts require an available dedicated timing gate/u,
    );
    assert.equal(existsSync(output), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("retains the accepted baseline when rollback restore fails", () => {
  const root = mkdtempSync(join(TEST_TMP, "sytui-p4-04-rollback-"));
  try {
    const output = join(root, "bundle");
    mkdirSync(output, { recursive: true });
    writeFileSync(join(output, "accepted.txt"), "accepted\n");
    let installFailure = true;
    let restoreFailure = true;

    assert.throws(
      () =>
        writeBundle(
          output,
          { replacement: "replacement\n" },
          {
            rename(source, target) {
              if (installFailure && target === output && source.includes(".tmp-")) {
                installFailure = false;
                throw new Error("injected install failure");
              }
              if (restoreFailure && target === output && source.includes(".baseline-")) {
                restoreFailure = false;
                throw new Error("injected restore failure");
              }
              renameSync(source, target);
            },
          },
        ),
      /bundle rollback failed; last accepted bundle retained at .*\.baseline-/u,
    );

    const baselineName = readdirSync(root).find((name) => name.includes(".baseline-"));
    assert.notEqual(baselineName, undefined);
    assert.equal(readFileSync(join(root, baselineName, "accepted.txt"), "utf8"), "accepted\n");
    assert.equal(existsSync(output), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("preserves unrelated files during a successful bundle swap", () => {
  const root = mkdtempSync(join(TEST_TMP, "sytui-p4-04-swap-"));
  try {
    const output = join(root, "bundle");
    mkdirSync(output, { recursive: true });
    writeFileSync(join(output, "unrelated.txt"), "keep\n");

    writeBundle(output, { results: "fresh\n" });

    assert.equal(readFileSync(join(output, "unrelated.txt"), "utf8"), "keep\n");
    assert.equal(readFileSync(join(output, "results"), "utf8"), "fresh\n");
    assert.equal(
      readdirSync(root).some((name) => name.includes(".baseline-")),
      false,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

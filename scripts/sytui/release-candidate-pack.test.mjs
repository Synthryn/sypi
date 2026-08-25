import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import {
  buildArtifactManifest,
  canonicalJson,
  digestText,
  publishReleaseCandidate,
} from "./release-candidate-pack-support.mjs";
import {
  resolveTarballDestination,
  validateReleaseCandidate,
} from "./release-candidate-pack-validation.mjs";
import {
  acquireLock,
  createPublicationParentGuard,
  journalPath,
  lockPath,
  writeJournal,
} from "./release-candidate-pack-publication-safety.mjs";
import { statIdentity } from "./release-candidate-pack-publication-ownership.mjs";
import {
  buildReleaseCandidateReceipt,
  validateReleaseCandidateReceipt,
} from "./release-candidate-pack-receipt.mjs";
import { REQUIRED_CONSUMER_ADAPTER_COVERAGE } from "./release-candidate-pack-consumer-adapters.mjs";
import {
  REQUIRED_CONSUMER_TAKEOVER_COVERAGE,
  validateConsumerTakeoverCoverage,
} from "./release-candidate-pack-consumer-harness.mjs";
import { writeConsumer } from "./release-candidate-pack-consumer.mjs";
import {
  createChildEnvironment,
  redactChildFailure,
  runConsumer,
} from "./release-candidate-pack-process.mjs";

const PACKAGE_NAME = "sytui";
const PACKAGE_VERSION = "0.0.0";
const NODE_ENGINE = ">=22 <25";
const PACKAGE_MANIFEST = Object.freeze({
  name: PACKAGE_NAME,
  version: PACKAGE_VERSION,
  private: true,
  license: "MIT",
  type: "module",
  main: "./dist/index.js",
  types: "./dist/index.d.ts",
  exports: {
    ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
  },
  dependencies: { "@sytui/core": PACKAGE_VERSION },
  engines: { node: NODE_ENGINE },
});
const METADATA = Object.freeze({
  currentChannel: "incubation-alpha",
  packageSet: {
    version: PACKAGE_VERSION,
    private: true,
    nodeEngine: NODE_ENGINE,
    internalDependencyPins: "exact",
    packageNames: [PACKAGE_NAME],
  },
});
const SPEC_MANIFEST = Object.freeze({
  contractId: "sytui.core",
  revision: "0.8",
  semanticHash: "a".repeat(64),
  manifestDigest: "b".repeat(64),
});
const LOCK_RECOVERY_MODULE = pathToFileURL(
  resolvePath(import.meta.dirname, "release-candidate-pack-publication-lock-recovery.mjs"),
).href;
const LOCK_CONTENDER_PROGRAM = `
import { existsSync, writeFileSync } from "node:fs";
import { acquireLock } from ${JSON.stringify(LOCK_RECOVERY_MODULE)};

const [lockPath, output, readyPath, goPath, resultPath] = process.argv.slice(1);
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
writeFileSync(readyPath, String(process.pid) + "\\n", { mode: 0o600 });
for (let attempt = 0; attempt < 500 && !existsSync(goPath); attempt += 1) await sleep(2);
if (!existsSync(goPath)) throw new Error("lock contender barrier timed out");
let outcome = "rejected";
let detail = "";
try {
  const release = acquireLock(lockPath, output);
  release();
  outcome = "entered";
} catch (error) {
  detail = error instanceof Error ? error.message : "unknown lock rejection";
}
writeFileSync(resultPath, JSON.stringify({ detail, outcome }));
`;

function candidate() {
  const metadata = { ...PACKAGE_MANIFEST };
  const tarball = { filename: "sytui-0.0.0.tgz", sha256: "c".repeat(64) };
  return buildArtifactManifest({
    metadata: METADATA,
    packageNames: [PACKAGE_NAME],
    packages: [
      {
        name: PACKAGE_NAME,
        metadata,
        metadataDigest: digestText(canonicalJson(metadata)),
        tarball,
      },
    ],
    specManifest: SPEC_MANIFEST,
  });
}

function publicationFixture(root) {
  const tarballPath = join(root, "sytui-0.0.0.tgz");
  writeFileSync(tarballPath, Buffer.from("packed release candidate fixture\n"));
  const tarball = {
    digest: digestText(readFileSync(tarballPath, "utf8")),
    filename: "sytui-0.0.0.tgz",
    path: tarballPath,
  };
  const artifact = candidate();
  artifact.packages[0].tarball = { filename: tarball.filename, sha256: tarball.digest };
  return {
    artifact,
    receipt: { receiptHash: "r".repeat(64), status: "passed" },
    tarballs: new Map([[PACKAGE_NAME, tarball]]),
  };
}

function startLockContender(lockFile, output, readyPath, goPath, resultPath) {
  const environment = { ...process.env };
  delete environment.OPENROUTER_API_KEY;
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      LOCK_CONTENDER_PROGRAM,
      lockFile,
      output,
      readyPath,
      goPath,
      resultPath,
    ],
    { env: environment, stdio: ["ignore", "ignore", "pipe"] },
  );
  let stderr = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk) => {
    stderr += chunk;
  });
  const completion = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`lock contender exited with ${String(code ?? signal)}: ${stderr}`));
    });
  });
  return Object.freeze({ child, completion });
}

async function waitForFiles(paths) {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (paths.every((path) => existsSync(path))) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error("lock contender barrier timed out");
}

function mappedPublicationParent(logicalParent, boundParent) {
  const boundPath = (path) => join(boundParent, path.slice(logicalParent.length + 1));
  return {
    assertCurrent() {},
    bindPath(path) {
      return boundPath(path);
    },
    createFile(path, payload, mode) {
      const target = boundPath(path);
      writeFileSync(target, payload, { flag: "wx", mode });
      return "1:1";
    },
    readFile(path) {
      return { identity: "1:1", payload: readFileSync(boundPath(path), "utf8") };
    },
    removePath(path) {
      rmSync(boundPath(path), { force: true, recursive: true });
    },
    renamePath(source, target) {
      renameSync(boundPath(source), boundPath(target));
    },
    sync() {},
  };
}

function assertCauseMessage(error, pattern) {
  let current = error;
  while (current instanceof Error) {
    if (pattern.test(current.message)) return;
    current = current.cause;
  }
  assert.fail(`error cause did not match ${String(pattern)}`);
}

test("validates a lockstep private package set and exact spec identity", () => {
  const artifact = candidate();
  const entries = new Map([[PACKAGE_NAME, { manifest: PACKAGE_MANIFEST }]]);
  assert.doesNotThrow(() => validateReleaseCandidate(artifact, METADATA, SPEC_MANIFEST, entries));
  assert.deepEqual(artifact.packageSet.packageNames, [PACKAGE_NAME]);
  assert.equal(artifact.spec.manifestDigest, SPEC_MANIFEST.manifestDigest);
});

test("refuses a spec hash mutation before consumer installation", () => {
  const artifact = candidate();
  const entries = new Map([[PACKAGE_NAME, { manifest: PACKAGE_MANIFEST }]]);
  const mismatched = structuredClone(artifact);
  mismatched.spec.semanticHash = "d".repeat(64);
  assert.throws(
    () => validateReleaseCandidate(mismatched, METADATA, SPEC_MANIFEST, entries),
    /spec identity or hash changed/u,
  );
  assert.equal(artifact.spec.semanticHash, SPEC_MANIFEST.semanticHash);
});

test("refuses a changed internal pin and does not permit a package rollback", () => {
  const artifact = candidate();
  const entries = new Map([[PACKAGE_NAME, { manifest: PACKAGE_MANIFEST }]]);
  const mismatched = structuredClone(artifact);
  mismatched.packages[0].metadata.dependencies["@sytui/core"] = "0.0.1";
  assert.throws(
    () => validateReleaseCandidate(mismatched, METADATA, SPEC_MANIFEST, entries),
    /metadata changed/u,
  );
  assert.equal(artifact.packages[0].metadata.dependencies["@sytui/core"], PACKAGE_VERSION);
});

test("rejects unsafe tarball filenames before candidate admission", () => {
  const entries = new Map([[PACKAGE_NAME, { manifest: PACKAGE_MANIFEST }]]);
  for (const filename of [
    "",
    ".",
    "..",
    "../outside.tgz",
    "nested/outside.tgz",
    "nested\\outside.tgz",
    "/tmp/outside.tgz",
    "C:\\tmp\\outside.tgz",
  ]) {
    const mismatched = candidate();
    mismatched.packages[0].tarball.filename = filename;
    assert.throws(
      () => validateReleaseCandidate(mismatched, METADATA, SPEC_MANIFEST, entries),
      /tarball filename must be a non-empty basename/u,
      filename,
    );
  }
});

test("resolves an accepted tarball filename beneath the tarballs directory", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-tarballs-"));
  const tarballs = join(root, "tarballs");
  try {
    assert.equal(
      resolveTarballDestination(tarballs, "sytui-0.0.0.tgz"),
      join(resolvePath(tarballs), "sytui-0.0.0.tgz"),
    );
    for (const filename of ["../outside.tgz", "nested/outside.tgz", "/tmp/outside.tgz"]) {
      assert.throws(
        () => resolveTarballDestination(tarballs, filename),
        /tarball filename must be a non-empty basename/u,
        filename,
      );
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("keeps release candidate command offline and hook-free", () => {
  const source = [
    "release-candidate-pack.mjs",
    "release-candidate-pack-install.mjs",
    "release-candidate-pack-process.mjs",
    "release-candidate-pack-validation.mjs",
  ]
    .map((name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8"))
    .join("\n");
  assert.match(source, /--ignore-scripts/u);
  assert.match(source, /--registry=/u);
  assert.doesNotMatch(source, /--legacy-peer-deps|--omit=peer/u);
});

test("passes only the release candidate child environment allowlist", () => {
  const canary = "sytui-child-environment-canary";
  const child = createChildEnvironment({
    PATH: "/bin",
    HOME: "/home/runner",
    npm_config_cache: "/tmp/cache",
    npm_config_userconfig: "/tmp/npmrc",
    OPENROUTER_API_KEY: canary,
    AWS_SECRET_ACCESS_KEY: canary,
    HTTP_PROXY: "http://proxy.invalid",
    npm_config_registry: "https://registry.invalid",
    NODE_OPTIONS: "--require=unexpected-module",
    SYTUI_CANARY_SECRET: canary,
  });
  assert.deepEqual(child, {
    PATH: "/bin",
    HOME: "/home/runner",
    npm_config_cache: "/tmp/cache",
    npm_config_userconfig: "/tmp/npmrc",
  });
});

test("keeps child failures redacted and bounded", () => {
  const canary = "sytui-child-failure-canary";
  const message = `${canary}\n${"failure output ".repeat(500)}`;
  const redacted = redactChildFailure(new Error(message), {
    OPENROUTER_API_KEY: canary,
    NODE_OPTIONS: canary,
  });
  assert.doesNotMatch(redacted, new RegExp(canary, "u"));
  assert.match(redacted, /\[truncated\]$/u);
  assert.ok(redacted.length <= 4096);
});

test("does not expose credentials to a release candidate consumer child", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-consumer-env-"));
  const artifact = candidate();
  const artifactDigest = digestText(canonicalJson(artifact));
  const canary = "sytui-consumer-process-canary";
  try {
    writeFileSync(
      join(root, "verify.mjs"),
      `const blocked = ["OPENROUTER_API_KEY", "AWS_SECRET_ACCESS_KEY", "HTTP_PROXY", "NODE_OPTIONS", "SYTUI_CANARY_SECRET"].filter((key) => process.env[key] !== undefined);\nprocess.stdout.write("sytui-release-consumer: " + JSON.stringify({ artifactDigest: ${JSON.stringify(artifactDigest)}, blocked }) + "\\n");\n`,
    );
    const receipt = runConsumer(
      root,
      {
        PATH: process.env.PATH,
        OPENROUTER_API_KEY: canary,
        AWS_SECRET_ACCESS_KEY: canary,
        HTTP_PROXY: "http://proxy.invalid",
        NODE_OPTIONS: canary,
        SYTUI_CANARY_SECRET: canary,
      },
      artifact,
    );
    assert.deepEqual(receipt.blocked, []);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("publishes a complete release candidate and removes its temporary sibling", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-publication-"));
  const output = join(root, "candidate");
  try {
    const fixture = publicationFixture(root);
    publishReleaseCandidate(output, fixture.artifact, fixture.receipt, fixture.tarballs);
    assert.deepEqual(readdirSync(output).toSorted(), [
      ".sytui-release-candidate-owner.json",
      "release-candidate-receipt.json",
      "release-candidate.json",
      "tarballs",
    ]);
    assert.equal(
      readFileSync(join(output, "tarballs", "sytui-0.0.0.tgz"), "utf8"),
      "packed release candidate fixture\n",
    );
    assert.deepEqual(readdirSync(root).toSorted(), ["candidate", "sytui-0.0.0.tgz"]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("upgrades an owned candidate without retaining rollback or journal siblings", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-publication-upgrade-"));
  const output = join(root, "candidate");
  try {
    const first = publicationFixture(root);
    publishReleaseCandidate(output, first.artifact, first.receipt, first.tarballs);
    const second = publicationFixture(root);
    second.receipt = { receiptHash: "s".repeat(64), status: "passed" };
    publishReleaseCandidate(output, second.artifact, second.receipt, second.tarballs);

    assert.equal(
      JSON.parse(readFileSync(join(output, "release-candidate-receipt.json"), "utf8")).receiptHash,
      second.receipt.receiptHash,
    );
    assert.deepEqual(readdirSync(root).toSorted(), ["candidate", "sytui-0.0.0.tgz"]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("recovers an interrupted backup before publishing the next candidate", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-publication-recovery-"));
  const output = join(root, "candidate");
  const backup = join(root, ".candidate.sytui-release-candidate-backup-crash");
  let temporary;
  try {
    const first = publicationFixture(root);
    publishReleaseCandidate(output, first.artifact, first.receipt, first.tarballs);
    renameSync(output, backup);
    temporary = mkdtempSync(join(root, ".candidate.sytui-release-candidate-crash-"));
    writeJournal(journalPath(root, "candidate"), {
      backup,
      output,
      phase: "backup-moved",
      temporary,
    });
    const second = publicationFixture(root);
    const renamed = [];
    publishReleaseCandidate(output, second.artifact, second.receipt, second.tarballs, {
      rename(source, target) {
        renamed.push([source, target]);
        renameSync(source, target);
      },
    });

    assert.deepEqual(renamed[0], [backup, output]);
    assert.equal(existsSync(journalPath(root, "candidate")), false);
    assert.equal(existsSync(backup), false);
    assert.equal(existsSync(temporary), false);
    assert.equal(existsSync(output), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("refuses the repository checkout as a release candidate output", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-publication-root-"));
  try {
    const fixture = publicationFixture(root);
    assert.throws(
      () => publishReleaseCandidate(".", fixture.artifact, fixture.receipt, fixture.tarballs),
      /absolute dedicated artifact directory/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("rejects a nested symlink ancestor before creating an output directory", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-publication-symlink-"));
  const target = join(root, "target");
  const link = join(root, "nested-link");
  const output = join(link, "missing", "candidate");
  mkdirSync(target);
  symlinkSync(target, link, "dir");
  try {
    const fixture = publicationFixture(root);
    assert.throws(
      () => publishReleaseCandidate(output, fixture.artifact, fixture.receipt, fixture.tarballs),
      /symbolic link/u,
    );
    assert.deepEqual(readdirSync(target), []);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("fails closed before journal writes when its parent is replaced by a symlink", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-publication-parent-"));
  const output = join(root, "candidate");
  const movedRoot = mkdtempSync(join(tmpdir(), "sytui-release-publication-moved-"));
  const moved = join(movedRoot, "original");
  const attackerRoot = mkdtempSync(join(tmpdir(), "sytui-release-publication-attacker-"));
  const attackerTarget = join(attackerRoot, "target");
  mkdirSync(attackerTarget);
  const sentinel = join(attackerTarget, "sentinel.txt");
  writeFileSync(sentinel, "attacker sentinel\n");
  let staged = false;
  try {
    const fixture = publicationFixture(root);
    let failure;
    try {
      publishReleaseCandidate(output, fixture.artifact, fixture.receipt, fixture.tarballs, {
        mkdtemp(path) {
          const created = mkdtempSync(path);
          if (!staged) {
            staged = true;
            renameSync(root, moved);
            symlinkSync(attackerTarget, root, "dir");
          }
          return created;
        },
      });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof Error);
    assertCauseMessage(failure, /release candidate publication parent changed/u);
    assert.deepEqual(readdirSync(attackerTarget), ["sentinel.txt"]);
    assert.equal(readFileSync(sentinel, "utf8"), "attacker sentinel\n");
  } finally {
    rmSync(root, { force: true, recursive: true });
    rmSync(movedRoot, { force: true, recursive: true });
    rmSync(attackerRoot, { force: true, recursive: true });
  }
});

test("fails closed after a parent swap between output rename and journal update", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-publication-parent-"));
  const output = join(root, "candidate");
  const movedRoot = mkdtempSync(join(tmpdir(), "sytui-release-publication-moved-"));
  const moved = join(movedRoot, "original");
  const attackerRoot = mkdtempSync(join(tmpdir(), "sytui-release-publication-attacker-"));
  const attackerTarget = join(attackerRoot, "target");
  mkdirSync(attackerTarget);
  const sentinel = join(attackerTarget, "sentinel.txt");
  writeFileSync(sentinel, "attacker sentinel\n");
  let renamed = false;
  try {
    const fixture = publicationFixture(root);
    publishReleaseCandidate(output, fixture.artifact, fixture.receipt, fixture.tarballs);
    const replacement = publicationFixture(root);
    let failure;
    try {
      publishReleaseCandidate(
        output,
        replacement.artifact,
        replacement.receipt,
        replacement.tarballs,
        {
          rename(source, target) {
            renameSync(source, target);
            if (!renamed) {
              renamed = true;
              renameSync(root, moved);
              symlinkSync(attackerTarget, root, "dir");
            }
          },
        },
      );
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof Error);
    assertCauseMessage(failure, /release candidate publication parent changed/u);
    assert.deepEqual(readdirSync(attackerTarget), ["sentinel.txt"]);
    assert.equal(readFileSync(sentinel, "utf8"), "attacker sentinel\n");
  } finally {
    rmSync(root, { force: true, recursive: true });
    rmSync(movedRoot, { force: true, recursive: true });
    rmSync(attackerRoot, { force: true, recursive: true });
  }
});

test("binds recursive cleanup to the original parent during an interleaving swap", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-publication-cleanup-parent-"));
  const output = join(root, "candidate");
  const movedRoot = mkdtempSync(join(tmpdir(), "sytui-release-publication-cleanup-moved-"));
  const moved = join(movedRoot, "original");
  const attackerRoot = mkdtempSync(join(tmpdir(), "sytui-release-publication-cleanup-attacker-"));
  const attackerTarget = join(attackerRoot, "target");
  mkdirSync(attackerTarget);
  const sentinel = join(attackerTarget, "sentinel.txt");
  writeFileSync(sentinel, "attacker sentinel\n");
  let swapped = false;
  try {
    const fixture = publicationFixture(root);
    publishReleaseCandidate(output, fixture.artifact, fixture.receipt, fixture.tarballs);
    const replacement = publicationFixture(root);
    let failure;
    try {
      publishReleaseCandidate(
        output,
        replacement.artifact,
        replacement.receipt,
        replacement.tarballs,
        {
          remove(path, options) {
            if (!swapped) {
              swapped = true;
              renameSync(root, moved);
              symlinkSync(attackerTarget, root, "dir");
            }
            rmSync(path, options);
          },
        },
      );
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof Error);
    assertCauseMessage(failure, /release candidate publication parent changed/u);
    assert.deepEqual(readdirSync(attackerTarget), ["sentinel.txt"]);
    assert.equal(readFileSync(sentinel, "utf8"), "attacker sentinel\n");
  } finally {
    rmSync(root, { force: true, recursive: true });
    rmSync(movedRoot, { force: true, recursive: true });
    rmSync(attackerRoot, { force: true, recursive: true });
  }
});

test("retains an output replacement when its identity changes before backup move", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-publication-output-race-"));
  const output = join(root, "candidate");
  const parked = join(root, "parked-owned");
  let swapped = false;
  try {
    const first = publicationFixture(root);
    publishReleaseCandidate(output, first.artifact, first.receipt, first.tarballs);
    const next = publicationFixture(root);
    let failure;
    try {
      publishReleaseCandidate(output, next.artifact, next.receipt, next.tarballs, {
        rename(source, target) {
          if (!swapped && source === output) {
            swapped = true;
            renameSync(output, parked);
            mkdirSync(output);
            writeFileSync(join(output, "do-not-delete.txt"), "caller data\n");
          }
          renameSync(source, target);
        },
      });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof Error);
    assertCauseMessage(failure, /candidate output changed while being moved/u);
    const retained = readdirSync(root).find((name) =>
      name.includes("sytui-release-candidate-backup-"),
    );
    assert.ok(retained !== undefined);
    assert.equal(readFileSync(join(root, retained, "do-not-delete.txt"), "utf8"), "caller data\n");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("refuses a caller output created after the initial absence check", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-publication-install-race-"));
  const output = join(root, "candidate");
  let staged = false;
  try {
    const fixture = publicationFixture(root);
    let failure;
    try {
      publishReleaseCandidate(output, fixture.artifact, fixture.receipt, fixture.tarballs, {
        mkdtemp(path) {
          const temporary = mkdtempSync(path);
          if (!staged) {
            staged = true;
            mkdirSync(output);
            writeFileSync(join(output, "caller-data.txt"), "caller data\n");
          }
          return temporary;
        },
      });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof Error);
    assertCauseMessage(failure, /output appeared before installation/u);
    assert.equal(readFileSync(join(output, "caller-data.txt"), "utf8"), "caller data\n");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("retains a caller replacement after post-install identity drift", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-publication-post-install-race-"));
  const output = join(root, "candidate");
  const parked = join(root, "parked-candidate");
  let swapped = false;
  try {
    const first = publicationFixture(root);
    publishReleaseCandidate(output, first.artifact, first.receipt, first.tarballs);
    const replacement = publicationFixture(root);
    const realRename = renameSync;
    let failure;
    try {
      publishReleaseCandidate(
        output,
        replacement.artifact,
        replacement.receipt,
        replacement.tarballs,
        {
          rename(source, target) {
            realRename(source, target);
            if (!swapped && target === output && source !== output) {
              swapped = true;
              realRename(output, parked);
              mkdirSync(output);
              writeFileSync(join(output, "caller-data.txt"), "caller data\n");
            }
          },
        },
      );
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof Error);
    assertCauseMessage(failure, /rollback refused to replace changed candidate output/u);
    assert.equal(readFileSync(join(output, "caller-data.txt"), "utf8"), "caller data\n");
    assert.ok(readdirSync(root).some((name) => name.includes("sytui-release-candidate-backup-")));
    assert.ok(existsSync(parked));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("keeps a replaced lock owner intact when the original owner releases", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-lock-replaced-"));
  const output = join(root, "candidate");
  const path = lockPath(root, "candidate");
  try {
    const release = acquireLock(path, output);
    const replacementToken = "b".repeat(64);
    rmSync(path, { force: true });
    writeFileSync(
      path,
      `${JSON.stringify({
        kind: "sytui-release-candidate-lock",
        output,
        ownerToken: replacementToken,
        pid: process.pid,
        schemaVersion: 1,
      })}\n`,
      { mode: 0o600 },
    );
    release();
    assert.equal(JSON.parse(readFileSync(path, "utf8")).ownerToken, replacementToken);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("rejects a stale lock without taking it over", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-lock-stale-"));
  const output = join(root, "candidate");
  const path = lockPath(root, "candidate");
  const staleToken = "a".repeat(64);
  try {
    writeFileSync(
      path,
      `${JSON.stringify({
        kind: "sytui-release-candidate-lock",
        output,
        ownerToken: staleToken,
        pid: 2_147_483_647,
        schemaVersion: 1,
      })}\n`,
      { mode: 0o600 },
    );
    assert.throws(
      () => acquireLock(path, output),
      /existing publication lock; remove it only after verifying no publisher is active/u,
    );
    assert.equal(JSON.parse(readFileSync(path, "utf8")).ownerToken, staleToken);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("synchronizes three stale-lock contenders and admits none", async () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-lock-concurrent-"));
  const output = join(root, "candidate");
  const path = lockPath(root, "candidate");
  const goPath = join(root, "go");
  const staleToken = "c".repeat(64);
  const contenders = [0, 1, 2].map((index) => ({
    readyPath: join(root, `ready-${String(index)}`),
    resultPath: join(root, `result-${String(index)}.json`),
  }));
  const started = [];
  try {
    writeFileSync(
      path,
      `${JSON.stringify({
        kind: "sytui-release-candidate-lock",
        output,
        ownerToken: staleToken,
        pid: 2_147_483_647,
        schemaVersion: 1,
      })}\n`,
      { mode: 0o600 },
    );
    for (const contender of contenders) {
      started.push(
        startLockContender(path, output, contender.readyPath, goPath, contender.resultPath),
      );
    }
    await waitForFiles(contenders.map((contender) => contender.readyPath));
    writeFileSync(goPath, "go\n", { mode: 0o600 });
    await Promise.all(started.map(({ completion }) => completion));
    const results = contenders.map((contender) =>
      JSON.parse(readFileSync(contender.resultPath, "utf8")),
    );
    assert.equal(results.filter((result) => result.outcome === "entered").length, 0);
    assert.ok(
      results.every(
        (result) =>
          result.outcome === "rejected" &&
          /existing publication lock; remove it only after verifying no publisher is active/u.test(
            result.detail,
          ),
      ),
    );
    assert.equal(JSON.parse(readFileSync(path, "utf8")).ownerToken, staleToken);
  } finally {
    for (const { child } of started) child.kill();
    rmSync(root, { force: true, recursive: true });
  }
});

test("binds journal and lock mutations to the admitted parent", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-publication-binding-"));
  const bound = mkdtempSync(join(tmpdir(), "sytui-release-publication-bound-"));
  const logicalLock = join(root, "candidate.lock");
  const logicalJournal = join(root, "candidate.journal");
  const output = join(root, "candidate");
  const parentGuard = mappedPublicationParent(root, bound);
  try {
    const release = acquireLock(logicalLock, output, parentGuard);
    assert.equal(existsSync(logicalLock), false);
    assert.equal(existsSync(join(bound, "candidate.lock")), true);
    release();
    assert.equal(existsSync(join(bound, "candidate.lock")), false);

    writeJournal(
      logicalJournal,
      { backup: null, output, phase: "prepared", temporary: join(root, "temporary") },
      parentGuard,
    );
    assert.equal(existsSync(logicalJournal), false);
    assert.equal(existsSync(join(bound, "candidate.journal")), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
    rmSync(bound, { force: true, recursive: true });
  }
});

test("keeps descriptor-bound lock release away from a swapped parent", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-lock-parent-swap-"));
  const movedRoot = mkdtempSync(join(tmpdir(), "sytui-release-lock-parent-moved-"));
  const moved = join(movedRoot, "original");
  const attackerRoot = mkdtempSync(join(tmpdir(), "sytui-release-lock-parent-attacker-"));
  const attackerTarget = join(attackerRoot, "target");
  mkdirSync(attackerTarget);
  const sentinel = join(attackerTarget, "sentinel.txt");
  writeFileSync(sentinel, "attacker sentinel\n");
  const rootStats = lstatSync(root);
  const baseGuard = createPublicationParentGuard(root, realpathSync(root), statIdentity(rootStats));
  let swapped = false;
  const parentGuard = {
    ...baseGuard,
    renamePath(source, target, replace) {
      baseGuard.renamePath(source, target, replace);
      if (!swapped) {
        swapped = true;
        renameSync(root, moved);
        symlinkSync(attackerTarget, root, "dir");
      }
    },
  };
  const path = lockPath(root, "candidate");
  try {
    const release = acquireLock(path, join(root, "candidate"), parentGuard);
    assert.doesNotThrow(() => release());
    assert.equal(swapped, true);
    assert.equal(readFileSync(sentinel, "utf8"), "attacker sentinel\n");
    assert.deepEqual(readdirSync(attackerTarget), ["sentinel.txt"]);
  } finally {
    baseGuard.close();
    rmSync(root, { force: true, recursive: true });
    rmSync(movedRoot, { force: true, recursive: true });
    rmSync(attackerRoot, { force: true, recursive: true });
  }
});

test("keeps descriptor-bound journal replacement away from a swapped parent", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-journal-parent-swap-"));
  const movedRoot = mkdtempSync(join(tmpdir(), "sytui-release-journal-parent-moved-"));
  const moved = join(movedRoot, "original");
  const attackerRoot = mkdtempSync(join(tmpdir(), "sytui-release-journal-parent-attacker-"));
  const attackerTarget = join(attackerRoot, "target");
  mkdirSync(attackerTarget);
  const sentinel = join(attackerTarget, "sentinel.txt");
  writeFileSync(sentinel, "attacker sentinel\n");
  const baseGuard = createPublicationParentGuard(
    root,
    realpathSync(root),
    statIdentity(lstatSync(root)),
  );
  let swapped = false;
  const parentGuard = {
    ...baseGuard,
    renamePath(source, target, replace) {
      baseGuard.renamePath(source, target, replace);
      if (!swapped) {
        swapped = true;
        renameSync(root, moved);
        symlinkSync(attackerTarget, root, "dir");
      }
    },
  };
  try {
    assert.throws(
      () =>
        writeJournal(
          join(root, "candidate.journal"),
          {
            backup: null,
            output: join(root, "candidate"),
            phase: "prepared",
            temporary: join(root, "temporary"),
          },
          parentGuard,
        ),
      /release candidate publication parent changed/u,
    );
    assert.equal(swapped, true);
    assert.equal(readFileSync(sentinel, "utf8"), "attacker sentinel\n");
    assert.deepEqual(readdirSync(attackerTarget), ["sentinel.txt"]);
  } finally {
    baseGuard.close();
    rmSync(root, { force: true, recursive: true });
    rmSync(movedRoot, { force: true, recursive: true });
    rmSync(attackerRoot, { force: true, recursive: true });
  }
});

test("preserves an unowned existing directory instead of replacing it", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-publication-unowned-"));
  const output = join(root, "unowned");
  mkdirSync(output);
  const sentinel = join(output, "keep-me.txt");
  writeFileSync(sentinel, "caller data\n");
  try {
    const fixture = publicationFixture(root);
    assert.throws(
      () => publishReleaseCandidate(output, fixture.artifact, fixture.receipt, fixture.tarballs),
      /not a SyTUI-owned artifact directory/u,
    );
    assert.equal(readFileSync(sentinel, "utf8"), "caller data\n");
    assert.deepEqual(readdirSync(output).toSorted(), ["keep-me.txt"]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("restores the accepted output when publication installation fails", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-publication-"));
  const output = join(root, "candidate");
  try {
    const fixture = publicationFixture(root);
    publishReleaseCandidate(output, fixture.artifact, fixture.receipt, fixture.tarballs);
    writeFileSync(join(output, "accepted.txt"), "accepted release candidate\n");
    const replacement = publicationFixture(root);
    const realRename = renameSync;
    let renameCalls = 0;
    assert.throws(
      () =>
        publishReleaseCandidate(
          output,
          replacement.artifact,
          replacement.receipt,
          replacement.tarballs,
          {
            rename(source, target) {
              renameCalls += 1;
              if (renameCalls === 2) throw new Error("injected publication failure");
              realRename(source, target);
            },
          },
        ),
      /injected publication failure/u,
    );
    assert.equal(
      readFileSync(join(output, "accepted.txt"), "utf8"),
      "accepted release candidate\n",
    );
    assert.deepEqual(readdirSync(root).toSorted(), ["candidate", "sytui-0.0.0.tgz"]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("retains the rollback directory when publication recovery fails", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-release-publication-"));
  const output = join(root, "candidate");
  try {
    const fixture = publicationFixture(root);
    publishReleaseCandidate(output, fixture.artifact, fixture.receipt, fixture.tarballs);
    writeFileSync(join(output, "accepted.txt"), "accepted release candidate\n");
    const replacement = publicationFixture(root);
    const realRename = renameSync;
    let renameCalls = 0;
    let failure;
    try {
      publishReleaseCandidate(
        output,
        replacement.artifact,
        replacement.receipt,
        replacement.tarballs,
        {
          rename(source, target) {
            renameCalls += 1;
            if (renameCalls === 2 || renameCalls === 3) {
              throw new Error("injected publication or recovery failure");
            }
            realRename(source, target);
          },
        },
      );
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof Error);
    assert.match(failure.message, /previous output retained at .+release-candidate-backup-/u);
    const backupName = readdirSync(root).find((name) => name.includes("release-candidate-backup-"));
    assert.ok(backupName !== undefined);
    const backupPath = join(root, backupName);
    assert.equal(existsSync(backupPath), true);
    assert.equal(existsSync(output), false);
    assert.equal(
      readFileSync(join(backupPath, "accepted.txt"), "utf8"),
      "accepted release candidate\n",
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("binds comprehensive consumer evidence to the exact packed artifact", () => {
  const artifact = candidate();
  const consumer = {
    artifactDigest: digestText(canonicalJson(artifact)),
    integratedSoak: {
      coverage: [
        "diff",
        "editor",
        "event-queue",
        "markdown",
        "packed-createApp",
        "packed-runApp",
        "raw-pointer-bytes",
        "recovery",
        "resize-events",
        "serialized-writes",
        "streaming",
        "teardown",
        "virtualized",
      ],
      reportHash: "d".repeat(64),
      status: "passed",
      trusted: false,
      workloads: ["packed-create-app", "packed-run-app", "streaming-virtualized", "content-editor"],
    },
    packageCount: 1,
    packageDigests: { sytui: "c".repeat(64) },
    spec: artifact.spec,
    status: "passed",
    takeover: {
      interactionCoverage: [...REQUIRED_CONSUMER_TAKEOVER_COVERAGE],
      lifecycle: "passed",
      semanticCoverage: [
        "activation",
        "hit-dispatch",
        "pointer-capture",
        "drag-dispatch",
        "callback-counts",
        "pointer-metadata",
        "touch-identity",
        "touch-cancel",
        "touch-multi-contact",
      ],
      semantic: {
        activation: {
          activated: true,
          callbackCount: 1,
          commandCount: 1,
          hitDispatched: true,
          pointer: { device: "mouse", phase: "release", pointerId: 11 },
          targetMatched: true,
        },
        drag: {
          callbackCount: 2,
          captured: true,
          commandCount: 2,
          hitDispatched: true,
          pointer: { device: "mouse", phase: "move", pointerId: 12 },
          targetMatched: true,
        },
        touch: {
          cancelPhase: "cancel",
          cancelled: true,
          contactPolicy: "single-primary",
          device: "touch",
          identityPreserved: true,
          multiContactRejected: true,
          pointerId: 21,
        },
      },
      adapterCoverage: REQUIRED_CONSUMER_ADAPTER_COVERAGE,
      adapters: {
        auth: {
          events: [
            "malformed-rejected",
            "handler-unavailable",
            "cancelled",
            "disposed",
            "redacted-failure",
          ],
        },
        settings: {
          events: ["malformed-rejected", "submit-unavailable", "disposed", "redacted-failure"],
        },
        extensions: {
          events: ["malformed-rejected", "capability-unavailable", "closed", "redacted-failure"],
        },
        "external-editor": {
          events: [
            "malformed-rejected",
            "failed-bridge",
            "cancelled",
            "disposed",
            "redacted-failure",
          ],
        },
        rollback: {
          events: ["malformed-rejected", "rollback-unavailable", "settled", "redacted-failure"],
        },
      },
      writes: 2,
    },
  };
  const receipt = buildReleaseCandidateReceipt({ artifact, consumer });
  assert.equal(validateReleaseCandidateReceipt(receipt, artifact).status, "passed");
  assert.throws(() => validateReleaseCandidateReceipt(undefined, artifact), /receipt is required/u);
  const stale = structuredClone(receipt);
  stale.artifactDigest = "e".repeat(64);
  assert.throws(() => validateReleaseCandidateReceipt(stale, artifact), /receipt is stale/u);
  const incomplete = structuredClone(receipt);
  incomplete.integratedSoak.coverage.pop();
  incomplete.receiptHash = digestText(
    canonicalJson(
      Object.fromEntries(Object.entries(incomplete).filter(([key]) => key !== "receiptHash")),
    ),
  );
  assert.throws(
    () => validateReleaseCandidateReceipt(incomplete, artifact),
    /path coverage is incomplete/u,
  );
  const incompleteTakeover = structuredClone(receipt);
  incompleteTakeover.consumer.takeover.interactionCoverage.pop();
  incompleteTakeover.receiptHash = digestText(
    canonicalJson(
      Object.fromEntries(
        Object.entries(incompleteTakeover).filter(([key]) => key !== "receiptHash"),
      ),
    ),
  );
  assert.throws(
    () => validateReleaseCandidateReceipt(incompleteTakeover, artifact),
    /takeover interaction coverage is incomplete/u,
  );
  const incompleteSemantic = structuredClone(receipt);
  incompleteSemantic.consumer.takeover.semanticCoverage.pop();
  incompleteSemantic.receiptHash = digestText(
    canonicalJson(
      Object.fromEntries(
        Object.entries(incompleteSemantic).filter(([key]) => key !== "receiptHash"),
      ),
    ),
  );
  assert.throws(
    () => validateReleaseCandidateReceipt(incompleteSemantic, artifact),
    /takeover semantic coverage is incomplete/u,
  );
  const forgedSemantic = structuredClone(receipt);
  forgedSemantic.consumer.takeover.semantic.activation.activated = false;
  forgedSemantic.receiptHash = digestText(
    canonicalJson(
      Object.fromEntries(Object.entries(forgedSemantic).filter(([key]) => key !== "receiptHash")),
    ),
  );
  assert.throws(
    () => validateReleaseCandidateReceipt(forgedSemantic, artifact),
    /activation evidence is incomplete/u,
  );
  const parserOnly = structuredClone(receipt);
  parserOnly.consumer.takeover.semantic.activation.activated = false;
  parserOnly.consumer.takeover.semantic.activation.hitDispatched = false;
  parserOnly.consumer.takeover.semantic.activation.targetMatched = false;
  parserOnly.consumer.takeover.semantic.drag.captured = false;
  parserOnly.consumer.takeover.semantic.drag.hitDispatched = false;
  parserOnly.consumer.takeover.semantic.drag.targetMatched = false;
  parserOnly.consumer.takeover.semantic.touch.identityPreserved = false;
  parserOnly.consumer.takeover.semantic.touch.cancelled = false;
  parserOnly.consumer.takeover.semantic.touch.multiContactRejected = false;
  assert.throws(
    () => validateConsumerTakeoverCoverage(parserOnly.consumer.takeover),
    /activation evidence is incomplete/u,
  );
  const incompleteAdapters = structuredClone(receipt);
  incompleteAdapters.consumer.takeover.adapterCoverage.pop();
  incompleteAdapters.receiptHash = digestText(
    canonicalJson(
      Object.fromEntries(
        Object.entries(incompleteAdapters).filter(([key]) => key !== "receiptHash"),
      ),
    ),
  );
  assert.throws(
    () => validateReleaseCandidateReceipt(incompleteAdapters, artifact),
    /adapter coverage is incomplete/u,
  );
});

test("writes a digest-bound consumer harness instead of an unbound registry probe", () => {
  const artifact = candidate();
  const directory = mkdtempSync(join(tmpdir(), "sytui-release-consumer-"));
  const packs = mkdtempSync(join(tmpdir(), "sytui-release-packs-"));
  const tarballPath = join(packs, "sytui-0.0.0.tgz");
  writeFileSync(tarballPath, Buffer.from("packed consumer fixture\n"));
  const tarball = {
    digest: digestText(readFileSync(tarballPath).toString()),
    filename: "sytui-0.0.0.tgz",
    path: tarballPath,
  };
  try {
    writeConsumer(directory, [PACKAGE_NAME], {
      artifact: {
        ...artifact,
        packages: artifact.packages.map((record) => ({
          ...record,
          tarball: { filename: tarball.filename, sha256: tarball.digest },
        })),
      },
      tarballs: new Map([[PACKAGE_NAME, tarball]]),
    });
    const source = readFileSync(join(directory, "verify.mjs"), "utf8");
    assert.match(source, /runIntegratedSoak/u);
    assert.match(source, /candidate-tarballs/u);
    assert.match(source, /noColor/u);
    assert.match(source, /resize-20-columns/u);
    assert.match(source, /pointerStep/u);
    assert.match(source, /clickRelease\.value\.pointer\?\.activated === true/u);
    assert.match(source, /dragMove\.value\.pointer\?\.captured === true/u);
    assert.match(source, /wheelDispatch\.value\.event\.action === "wheel"/u);
    assert.match(source, /touchPress\.value\.event\.contactPolicy === "single-primary"/u);
    assert.match(source, /touchCancel\.value\.pointer\?\.cancelled === true/u);
    assert.match(source, /semanticCoverage/u);
    assert.match(source, /touchCancel/u);
    assert.match(source, /multiContact/u);
    assert.match(source, /pointerId/u);
    assert.match(source, /adapterCoverage/u);
    assert.match(source, /SYTUI_AUTH_HANDLER_UNAVAILABLE/u);
    assert.match(source, /SYTUI_COMPONENT_CAPABILITY_DENIED/u);
    assert.match(source, /focusStep/u);
    assert.match(source, /accessibility/u);
    assert.match(source, /process\.memoryUsage\(\)/u);
    assert.equal((source.match(/process\.memoryUsage\(\)/gu) ?? []).length, 8);
    assert.match(
      source,
      /current\.stream\.dispose\(\);\s*const after = process\.memoryUsage\(\);\s*return execution/gu,
    );
    assert.doesNotMatch(source, /heapUsedBytes: 1,\s*rssBytes: 1/u);
    assert.equal(
      readFileSync(join(directory, "candidate-tarballs", tarball.filename), "utf8"),
      "packed consumer fixture\n",
    );
  } finally {
    rmSync(directory, { force: true, recursive: true });
    rmSync(packs, { force: true, recursive: true });
  }
});

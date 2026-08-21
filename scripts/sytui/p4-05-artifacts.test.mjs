import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  assertPinnedSignature,
  bindingIdentity,
  bindingObject,
  implementationArtifact,
  implementationBindingFields,
  parseArguments,
  performanceEvidenceFields,
  portableStateRoot,
  sha256Json,
  trustedPerformanceEvidence,
  verifyPinnedSignedCommit,
  writeBundle,
} from "./p4-05-artifacts.mjs";

function temporaryDirectory() {
  return mkdtempSync(join(realpathSync(tmpdir()), "sytui-p4-05-artifacts-"));
}

function currentCommit() {
  return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}

function previousCommit() {
  return execFileSync("git", ["rev-parse", "HEAD^"], { encoding: "utf8" }).trim();
}

function staleCommitFor(path) {
  const currentBytes = readFileSync(new URL(`../../${path}`, import.meta.url));
  const commits = execFileSync("git", ["log", "--format=%H", "--", path], {
    encoding: "utf8",
  })
    .trim()
    .split(/\s+/u)
    .filter((commit) => commit.length > 0);
  for (const commit of commits) {
    const immutableBytes = execFileSync("git", ["show", `${commit}:${path}`]);
    if (!immutableBytes.equals(currentBytes)) return commit;
  }
  throw new Error(`no stale immutable commit found for ${path}`);
}

function binding(overrides = {}) {
  const spec = JSON.parse(
    readFileSync(new URL("../../spec/sytui/manifest.json", import.meta.url), "utf8"),
  );
  return {
    candidatePaths: ["layout"],
    implementationCommit: currentCommit(),
    implementationId: "immutable-fixture",
    profileId: "fixture-profile",
    routeHash: "c".repeat(64),
    semanticHash: spec.semanticHash,
    semanticInputsHash: "b".repeat(64),
    sourcePaths: ["packages/sytui-testing/src/dirty-equivalence.ts"],
    runnerPaths: ["scripts/sytui/p4-05-focused.mjs"],
    ...overrides,
  };
}

function evidenceReceipt(boundBinding, overrides = {}) {
  const evidence = [
    {
      class: "sparse",
      cleanCpuMicros: 100,
      cleanMemoryBytes: 1_000,
      cleanP95Micros: 100,
      dirtyCpuMicros: 70,
      dirtyMemoryBytes: 1_000,
      dirtyP95Micros: 70,
      workloadId: "sparse-layout",
    },
  ];
  const receipt = {
    artifactHash: boundBinding.artifactHash,
    evidence: Object.freeze(evidence),
    evidenceCommit: previousCommit(),
    evidenceDigest: sha256Json(evidence),
    evidencePath: "scripts/sytui/p4-05-artifacts.test.mjs",
    implementationCommit: boundBinding.implementationCommit,
    implementationHash: boundBinding.implementationHash,
    schemaVersion: 2,
    ticket: "P4-05",
    ...overrides,
  };
  return receipt;
}

test("uses a portable state default and rejects non-canonical output roots", () => {
  const source = readFileSync(new URL("./p4-05-artifacts.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\/Users\/jarod\/Projects\/SyTUI/u);
  const root = temporaryDirectory();
  try {
    assert.equal(portableStateRoot({ SYPI_CODING_AGENT_DIR: root }), root);
    assert.throws(
      () => portableStateRoot({ SYPI_CODING_AGENT_DIR: `${root}/../outside` }),
      /must (?:be an absolute canonical directory|not contain symbolic links)/u,
    );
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

test("rejects an existing directory reached through a symlink ancestor", () => {
  const root = temporaryDirectory();
  const target = join(root, "target");
  const link = join(root, "link");
  const nested = join(target, "nested");
  try {
    mkdirSync(nested, { recursive: true });
    symlinkSync(target, link, "dir");
    assert.throws(
      () => portableStateRoot({ SYPI_CODING_AGENT_DIR: join(link, "nested") }),
      /must not contain symbolic links/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("binding hashes are derived from immutable source bytes", () => {
  const value = bindingObject(binding());
  assert.match(value.implementationHash, /^[a-f0-9]{64}$/u);
  assert.match(value.runnerDigest, /^[a-f0-9]{64}$/u);
  assert.notEqual(value.artifactHash, value.implementationHash);
  assert.throws(
    () => bindingObject(binding({ implementationHash: "f".repeat(64) })),
    /implementationHash does not match immutable implementation source and runner bytes/u,
  );
});

test("implementation identity binds runner bytes and metadata", () => {
  const value = bindingObject(binding());
  const identity = bindingIdentity(value);
  assert.deepEqual(identity?.runnerPaths, ["scripts/sytui/p4-05-focused.mjs"]);
  assert.equal(identity?.bindingHash, value.bindingHash);
  assert.match(identity?.bindingHash ?? "", /^[a-f0-9]{64}$/u);
  assert.notEqual(
    value.implementationHash,
    bindingObject(binding({ runnerPaths: ["scripts/sytui/p4-04-artifacts.mjs"] }))
      .implementationHash,
  );
  assert.notEqual(
    value.bindingHash,
    bindingObject(binding({ profileId: "different-profile" })).bindingHash,
  );
});

test("refuses a runner copied from a stale immutable commit", () => {
  assert.throws(
    () =>
      bindingObject(
        binding({
          implementationCommit: staleCommitFor("scripts/sytui/p4-04-artifacts.mjs"),
          runnerPaths: ["scripts/sytui/p4-04-artifacts.mjs"],
        }),
      ),
    /implementation runner scripts\/sytui\/p4-04-artifacts\.mjs differs from immutable commit/u,
  );
});

test("requires runner dependencies in an implementation binding", () => {
  const { runnerPaths: _runnerPaths, ...withoutRunners } = binding();
  assert.throws(
    () => bindingObject(withoutRunners),
    /implementation binding requires runnerPaths/u,
  );
});

test("producer implementation metadata carries the native gate identity", () => {
  const boundBinding = bindingObject(binding());
  const artifact = implementationArtifact(
    { implementation: { implementationId: boundBinding.implementationId } },
    boundBinding,
  );
  assert.deepEqual(
    {
      artifactHash: artifact?.artifactHash,
      implementationCommit: artifact?.implementationCommit,
      profileId: artifact?.profileId,
      routeHash: artifact?.routeHash,
      semanticHash: artifact?.semanticHash,
      semanticInputsHash: artifact?.semanticInputsHash,
      runnerPaths: artifact?.runnerPaths,
      sourceDigest: artifact?.sourceDigest,
    },
    {
      artifactHash: boundBinding.artifactHash,
      implementationCommit: boundBinding.implementationCommit,
      profileId: boundBinding.profileId,
      routeHash: boundBinding.routeHash,
      semanticHash: boundBinding.semanticHash,
      semanticInputsHash: boundBinding.semanticInputsHash,
      runnerPaths: boundBinding.runnerPaths,
      sourceDigest: boundBinding.sourceDigest,
    },
  );
  assert.deepEqual(
    implementationBindingFields(boundBinding).implementationBinding,
    bindingIdentity(boundBinding),
  );
});

test("serializes the binding identity even for a conditional artifact", () => {
  const boundBinding = bindingObject(binding());
  const artifact = implementationArtifact({ implementation: null }, boundBinding);
  assert.equal(artifact?.implementationHash, boundBinding.implementationHash);
  assert.equal(artifact?.bindingHash, boundBinding.bindingHash);
  assert.deepEqual(artifact?.runnerPaths, boundBinding.runnerPaths);
});

test("keeps the conditional path when no trusted performance receipt exists", () => {
  const result = trustedPerformanceEvidence(undefined, null);
  assert.deepEqual(result.entries, []);
  assert.equal(result.authority, null);
});

test("refuses raw performance measurements without an immutable receipt", () => {
  const boundBinding = bindingObject(binding());
  assert.throws(
    () => trustedPerformanceEvidence([{ workloadId: "fabricated" }], boundBinding),
    /performance evidence admission is disabled in production/u,
  );
});

test("refuses caller-controlled authority paths even when their claims match", () => {
  const root = temporaryDirectory();
  try {
    const boundBinding = bindingObject(binding());
    const receipt = evidenceReceipt(boundBinding);
    const authorityPath = join(root, "evidence-authority.json");
    writeFileSync(authorityPath, '{"accepted":true}\n');
    assert.throws(
      () => trustedPerformanceEvidence(receipt, boundBinding, { authorityPath }),
      /caller-controlled performance authority paths are refused/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("does not admit an attacker-owned control root or signer", () => {
  const root = temporaryDirectory();
  try {
    const boundBinding = bindingObject(binding());
    const receipt = evidenceReceipt(boundBinding);
    const authorityDirectory = join(root, "artifacts", "P4-05");
    mkdirSync(authorityDirectory, { recursive: true });
    const attackerSignerHome = join(root, "attacker-signer");
    mkdirSync(attackerSignerHome);
    const attackerGitConfig = join(root, "attacker-gitconfig");
    writeFileSync(attackerGitConfig, "[gpg]\n\tprogram = attacker-signer\n");
    writeFileSync(
      join(authorityDirectory, "evidence-authority.json"),
      `${JSON.stringify({
        accepted: true,
        artifactHash: boundBinding.artifactHash,
        evidenceCommit: receipt.evidenceCommit,
        evidenceDigest: receipt.evidenceDigest,
        evidencePath: receipt.evidencePath,
        implementationCommit: boundBinding.implementationCommit,
        implementationHash: boundBinding.implementationHash,
        schemaVersion: 1,
        ticket: "P4-05",
      })}\n`,
    );
    const moduleUrl = new URL("./p4-05-artifacts.mjs", import.meta.url).href;
    const source = `import { trustedPerformanceEvidence } from ${JSON.stringify(moduleUrl)};
const binding = JSON.parse(process.env.BINDING_JSON);
const receipt = JSON.parse(process.env.RECEIPT_JSON);
try {
  trustedPerformanceEvidence(receipt, binding);
  process.exitCode = 0;
} catch (error) {
  process.stderr.write(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}`;
    let failure;
    try {
      execFileSync(process.execPath, ["--input-type=module", "-e", source], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          BINDING_JSON: JSON.stringify(boundBinding),
          RECEIPT_JSON: JSON.stringify(receipt),
          GIT_CONFIG_GLOBAL: attackerGitConfig,
          GIT_CONFIG_NOSYSTEM: "1",
          GNUPGHOME: attackerSignerHome,
          SYTUI_CONTROL_ROOT: root,
        },
        stdio: ["ignore", "ignore", "pipe"],
      });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof Error);
    assert.match(failure.stderr?.toString("utf8") ?? "", /caller-selected SYTUI_CONTROL_ROOT/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("rejects any locally verifiable commit without a pinned signer", () => {
  assert.throws(
    () => verifyPinnedSignedCommit("a".repeat(40), "attacker-owned signed commit"),
    /no configuration-independent pinned signer\/trust root is configured/u,
  );
});

test("rejects unsigned verification output", () => {
  assert.throws(
    () => assertPinnedSignature("[GNUPG:] NEWSIG", "a".repeat(40), "unsigned commit"),
    /unsigned or has no valid GPG signature/u,
  );
});

test("rejects verification output from the wrong signer", () => {
  const output = [
    `[GNUPG:] VALIDSIG ${"a".repeat(40)} 2026-08-21 0 4 0 1 10 ${"a".repeat(40)}`,
    "[GNUPG:] TRUST_FULLY 0 pgp",
  ].join("\n");
  assert.throws(
    () => assertPinnedSignature(output, "b".repeat(40), "wrong-key commit"),
    /outside the pinned signer/u,
  );
});

test("does not add performance identity to the conditional artifact", () => {
  assert.deepEqual(performanceEvidenceFields({ authority: null, entries: [] }), {});
});

test("rejects evidence before inspecting caller-provided bytes", () => {
  const root = temporaryDirectory();
  try {
    const boundBinding = bindingObject(binding());
    const receipt = evidenceReceipt(boundBinding);
    const changed = {
      ...receipt,
      evidence: [{ ...receipt.evidence[0], dirtyP95Micros: 1 }],
    };
    assert.throws(
      () => trustedPerformanceEvidence(changed, boundBinding),
      /performance evidence admission is disabled in production/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("writeBundle replaces a bundle as one directory and preserves unrelated files", () => {
  const root = temporaryDirectory();
  const output = join(root, "P4-05");
  try {
    writeFileSync(join(root, "seed"), "seed\n");
    writeBundle(output, {
      "dirty-equivalence-report.json": "old-equivalence\n",
      "value-gate-results.json": "old-value\n",
    });
    writeFileSync(join(output, "entry.json"), "accepted-entry\n");

    writeBundle(output, {
      "dirty-equivalence-report.json": "new-equivalence\n",
      "value-gate-results.json": "new-value\n",
    });

    assert.equal(
      readFileSync(join(output, "dirty-equivalence-report.json"), "utf8"),
      "new-equivalence\n",
    );
    assert.equal(readFileSync(join(output, "value-gate-results.json"), "utf8"), "new-value\n");
    assert.equal(readFileSync(join(output, "entry.json"), "utf8"), "accepted-entry\n");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("writeBundle restores the old bundle when directory installation fails", () => {
  const root = temporaryDirectory();
  const output = join(root, "P4-05");
  try {
    writeBundle(output, {
      "dirty-equivalence-report.json": "old-equivalence\n",
      "value-gate-results.json": "old-value\n",
    });
    const realRename = renameSync;
    let renameCalls = 0;
    assert.throws(
      () =>
        writeBundle(
          output,
          {
            "dirty-equivalence-report.json": "new-equivalence\n",
            "value-gate-results.json": "new-value\n",
          },
          {
            rename(source, target) {
              renameCalls += 1;
              if (renameCalls === 2) throw new Error("injected install failure");
              realRename(source, target);
            },
          },
        ),
      /injected install failure/u,
    );
    assert.equal(
      readFileSync(join(output, "dirty-equivalence-report.json"), "utf8"),
      "old-equivalence\n",
    );
    assert.equal(readFileSync(join(output, "value-gate-results.json"), "utf8"), "old-value\n");
    assert.deepEqual(readdirSync(root), ["P4-05"]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("retains the last accepted backup when recovery itself fails", () => {
  const root = temporaryDirectory();
  const output = join(root, "P4-05");
  try {
    writeBundle(output, { "dirty-equivalence-report.json": "accepted\n" });
    const realRename = renameSync;
    let renameCalls = 0;
    let failure;
    try {
      writeBundle(
        output,
        { "dirty-equivalence-report.json": "rejected\n" },
        {
          rename(source, target) {
            renameCalls += 1;
            if (renameCalls === 2 || renameCalls === 3) {
              throw new Error("injected install or recovery failure");
            }
            realRename(source, target);
          },
        },
      );
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof Error);
    assert.match(failure.message, /accepted backup retained at .+P4-05\.backup-/u);
    const backupPath = failure.message.slice(failure.message.indexOf(" at ") + 4);
    assert.equal(existsSync(backupPath), true);
    assert.equal(
      readFileSync(join(backupPath, "dirty-equivalence-report.json"), "utf8"),
      "accepted\n",
    );
    assert.equal(existsSync(output), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

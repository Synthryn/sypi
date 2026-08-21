import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { bindingObject, writeBundle } from "./p4-05-artifacts.mjs";

function temporaryDirectory() {
  return mkdtempSync(join(tmpdir(), "sytui-p4-05-artifacts-"));
}

function currentCommit() {
  return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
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
    ...overrides,
  };
}

test("binding hashes are derived from immutable source bytes", () => {
  const value = bindingObject(binding());
  assert.match(value.implementationHash, /^[a-f0-9]{64}$/u);
  assert.equal(value.artifactHash, value.implementationHash);
  assert.throws(
    () => bindingObject(binding({ implementationHash: "f".repeat(64) })),
    /implementationHash does not match immutable implementation source bytes/u,
  );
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

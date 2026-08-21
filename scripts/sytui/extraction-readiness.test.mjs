import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";

import {
  collectExtractionInventory,
  evaluateDependencyClosure,
  evaluateImports,
  evaluatePublicExports,
  writeExtractionReports,
} from "./extraction-readiness.mjs";

const ROOT = join(import.meta.dirname, "../..");

function packageRecord(name, dependencies) {
  return { name, dependencies };
}

test("inventories the closed package graph without hashing files", () => {
  const inventory = collectExtractionInventory(ROOT);

  assert.equal(inventory.schemaVersion, 1);
  assert.equal(inventory.kind, "sytui-extraction-readiness-inventory");
  assert.equal(inventory.acceptance, false);
  assert.equal(inventory.hashing, "not-performed");
  assert.equal(inventory.packages.length, 13);
  assert.deepEqual(inventory.dependencyClosure.findings, []);
  assert.deepEqual(inventory.publicExports.findings, []);
  assert.equal(
    inventory.criteria.find((criterion) => criterion.id === "public-boundary")?.status,
    "passed",
  );
  assert.equal(
    inventory.criteria.find((criterion) => criterion.id === "packed-consumers")?.status,
    "blocked",
  );
  assert.equal(inventory.status, "blocked");
});

test("rejects missing, non-lockstep, and cyclic internal dependencies", () => {
  const result = evaluateDependencyClosure([
    packageRecord("@sytui/one", [
      { field: "dependencies", name: "@sytui/missing", version: "0.1.0" },
      { field: "dependencies", name: "@sytui/two", version: "0.1.0" },
    ]),
    packageRecord("@sytui/two", [{ field: "dependencies", name: "@sytui/one", version: "0.0.0" }]),
  ]);

  assert.ok(result.findings.some((finding) => finding.code === "INTERNAL_DEPENDENCY_MISSING"));
  assert.ok(result.findings.some((finding) => finding.code === "INTERNAL_DEPENDENCY_NOT_LOCKSTEP"));
  assert.ok(result.findings.some((finding) => finding.code === "INTERNAL_DEPENDENCY_CYCLE"));
  assert.deepEqual(result.closure["@sytui/one"], ["@sytui/missing", "@sytui/two"]);
});

test("requires explicit dist-only public exports", () => {
  const findings = evaluatePublicExports([
    {
      name: "@sytui/bad",
      files: ["README.md"],
      exports: {
        ".": { import: "./src/index.js" },
        "./private": "./private.js",
      },
    },
  ]);

  assert.ok(findings.some((finding) => finding.code === "PUBLIC_EXPORT_TARGET"));
  assert.ok(findings.some((finding) => finding.code === "PACKAGE_FILES_INCOMPLETE"));
});

test("distinguishes public package imports from workspace paths", () => {
  const packages = [
    {
      name: "@sytui/core",
      exports: { ".": { import: "./dist/index.js" }, "./package.json": "./package.json" },
    },
  ];
  const result = evaluateImports(
    packages,
    [
      { file: "consumer.ts", specifier: "@sytui/core" },
      { file: "consumer.ts", specifier: "@sytui/core/private" },
      { file: "vitest.config.ts", specifier: "<relative SyTUI package path>" },
      { file: "consumer.ts", specifier: "vitest" },
    ],
    "consumer",
  );

  assert.deepEqual(
    result.imports.filter((record) => record.public).map((record) => record.specifier),
    ["@sytui/core"],
  );
  assert.equal(
    result.findings.filter((finding) => finding.code === "UNEXPORTED_PUBLIC_IMPORT").length,
    1,
  );
  assert.equal(
    result.findings.filter((finding) => finding.code === "PRIVATE_PACKAGE_IMPORT").length,
    1,
  );
});

test("writes deterministic dry-run reports without acceptance or hashes", () => {
  const output = mkdtempSync(join(tmpdir(), "sytui-extraction-readiness-"));
  try {
    const inventory = collectExtractionInventory(ROOT);
    const names = writeExtractionReports(output, inventory);

    assert.deepEqual(names, [
      "public-import-report.json",
      "packed-consumer-report.json",
      "criteria-checklist.json",
      "extraction-dry-run.md",
    ]);
    const checklist = JSON.parse(readFileSync(join(output, "criteria-checklist.json"), "utf8"));
    assert.equal(checklist.acceptance, false);
    assert.equal(Object.hasOwn(checklist, "hashes"), false);
    assert.match(
      readFileSync(join(output, "extraction-dry-run.md"), "utf8"),
      /does not extract, install, hash, or accept/u,
    );
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});

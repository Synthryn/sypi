#!/usr/bin/env node

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import {
  canonicalPackageName,
  checkImports,
  discoverPackageDirectories,
  PACKAGE_GRAPH,
} from "./check-boundaries.mjs";

const root = resolve(import.meta.dirname, "../..");

void test("keeps the public facade in the closed boundary graph", () => {
  assert.equal(Object.keys(PACKAGE_GRAPH).length, 14);
  assert.deepEqual(PACKAGE_GRAPH.sytui, [
    "@sytui/controllers",
    "@sytui/core",
    "@sytui/host-node",
    "@sytui/jsx",
    "@sytui/ui",
  ]);
  assert.deepEqual(PACKAGE_GRAPH["sytui-testing"], [
    "@sytui/controllers",
    "@sytui/core",
    "@sytui/jsx",
    "@sytui/spec",
    "@sytui/ui",
    "@sytui/host-node",
  ]);
  assert.equal(canonicalPackageName("sytui"), "sytui");
  assert.equal(canonicalPackageName("sytui-host-node"), "@sytui/host-node");
});

void test("discovers the unscoped facade without admitting unrelated directories", () => {
  const directory = mkdtempSync(join(root, "sytui-boundaries-test-"));
  try {
    for (const name of ["sytui", "sytui-core", "sytui-rogue", "unrelated"]) {
      mkdirSync(join(directory, name));
    }

    assert.deepEqual(discoverPackageDirectories(directory), ["sytui", "sytui-core", "sytui-rogue"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("reports every closed package boundary", () => {
  const output = execFileSync(process.execPath, ["scripts/sytui/check-boundaries.mjs"], {
    cwd: root,
    encoding: "utf8",
  });

  assert.match(output, /sytui-boundaries: 14 package boundaries checked/u);
});

void test("does not invent a scoped name for the public facade", () => {
  assert.notEqual(canonicalPackageName("sytui"), "@sytui/sytui");
  assert.equal(canonicalPackageName("sytui-jsx"), "@sytui/jsx");
});

void test("only permits explicit smoke tests and generated starter imports", () => {
  const directory = mkdtempSync(join(root, "sytui-self-import-test-"));
  const manifest = { name: "@sytui/fixture" };
  try {
    for (const sourceRoot of ["src", "scripts", "test"]) mkdirSync(join(directory, sourceRoot));
    for (const file of ["src/index.ts", "scripts/build.mjs", "test/other.test.mjs"])
      writeFileSync(join(directory, file), 'import { value } from "@sytui/fixture";\n');
    const sourceFindings = [];
    checkImports(directory, manifest, sourceFindings);
    assert.equal(sourceFindings.length, 3);
    assert.deepEqual(
      sourceFindings.map((finding) => finding.rule),
      ["SYTUI-SELF-IMPORT", "SYTUI-SELF-IMPORT", "SYTUI-SELF-IMPORT"],
    );

    for (const sourceRoot of ["src", "scripts", "test"])
      rmSync(join(directory, sourceRoot), { recursive: true });
    mkdirSync(join(directory, "test"));
    for (const file of [
      "public-import.test.mjs",
      "packed-import.test.mjs",
      "starter-import.test.mjs",
    ])
      writeFileSync(join(directory, "test", file), 'await import("@sytui/fixture");\n');
    mkdirSync(join(directory, "scripts"));
    writeFileSync(join(directory, "scripts/pack-check.mjs"), 'await import("@sytui/fixture");\n');
    const smokeFindings = [];
    checkImports(directory, manifest, smokeFindings);
    assert.deepEqual(smokeFindings, []);

    rmSync(join(directory, "test"), { recursive: true });
    mkdirSync(join(directory, "src"));
    writeFileSync(
      join(directory, "src/starter.ts"),
      [
        "function starterAppSource() {",
        'import type { AppSource, RenderContext, UIElement } from "sytui";',
        "}",
        "function starterMainSource() {",
        '  return `import { runApp } from "sytui";',
        "}",
      ].join("\n"),
    );
    const starterManifest = { name: "sytui" };
    const templateFindings = [];
    checkImports(directory, starterManifest, templateFindings);
    assert.deepEqual(templateFindings, []);

    writeFileSync(join(directory, "src/starter-helper.ts"), 'import { value } from "sytui";\n');
    const helperFindings = [];
    checkImports(directory, starterManifest, helperFindings);
    assert.equal(helperFindings.length, 1);
    assert.equal(helperFindings[0]?.rule, "SYTUI-SELF-IMPORT");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

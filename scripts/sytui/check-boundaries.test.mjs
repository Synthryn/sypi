#!/usr/bin/env node

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import {
  canonicalPackageName,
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

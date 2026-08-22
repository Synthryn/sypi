#!/usr/bin/env node

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ADAPTER_PACKAGE_NAMES,
  CORE_PUBLIC_PACKAGE_NAMES,
  PUBLIC_PACKAGE_NAMES,
  REQUIRED_PUBLIC_IMPORTS,
  assertPackageInventory,
  assertRuntimeDependencyGraph,
  packageBuildOrder,
} from "./pack-smoke.mjs";

void test("packs every extraction manifest into offline consumer coverage", () => {
  assert.deepEqual(REQUIRED_PUBLIC_IMPORTS, ["@sytui/spec", "@sytui/core", "@sytui/ui", "sytui"]);
  assert.equal(PUBLIC_PACKAGE_NAMES.length, 14);
  assert.deepEqual(ADAPTER_PACKAGE_NAMES, ["@sytui/react", "@sytui/solid", "@sytui/vue"]);
  assert.equal(CORE_PUBLIC_PACKAGE_NAMES.length, 11);
  assert.ok(PUBLIC_PACKAGE_NAMES.includes("sytui"));

  const order = packageBuildOrder();
  assert.equal(new Set(order).size, order.length);
  assert.deepEqual(new Set(order), new Set(PUBLIC_PACKAGE_NAMES));
  assert.ok(order.indexOf("@sytui/spec") < order.indexOf("@sytui/core"));
  assert.ok(order.indexOf("@sytui/core") < order.indexOf("sytui"));
});

void test("rejects a pack set mutation that drops a declared runtime edge", () => {
  const withoutSpec = PUBLIC_PACKAGE_NAMES.filter((name) => name !== "@sytui/spec");
  assert.throws(
    () => assertPackageInventory(withoutSpec),
    /expected 13 extraction manifests, found 14/,
  );
  assert.throws(
    () => assertRuntimeDependencyGraph(withoutSpec),
    /declares a dependency outside the pack set: @sytui\/spec/,
  );
});

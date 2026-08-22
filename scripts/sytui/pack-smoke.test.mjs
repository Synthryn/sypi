#!/usr/bin/env node

import assert from "node:assert/strict";
import { test } from "node:test";

import { PUBLIC_PACKAGE_NAMES, REQUIRED_PUBLIC_IMPORTS, packageBuildOrder } from "./pack-smoke.mjs";

void test("packs the public roots into an offline consumer", () => {
  assert.deepEqual(REQUIRED_PUBLIC_IMPORTS, ["@sytui/spec", "@sytui/core", "@sytui/ui", "sytui"]);
  assert.equal(PUBLIC_PACKAGE_NAMES.at(-1), "sytui");

  const order = packageBuildOrder();
  assert.equal(new Set(order).size, order.length);
  for (const packageName of PUBLIC_PACKAGE_NAMES) assert.ok(order.includes(packageName));
  assert.ok(order.indexOf("@sytui/spec") < order.indexOf("@sytui/core"));
  assert.ok(order.indexOf("@sytui/core") < order.indexOf("sytui"));
});

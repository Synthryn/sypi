#!/usr/bin/env node

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { runLocalizationSuite } from "../../packages/sytui-testing/src/localization.ts";

const fixturePath = new URL(
  "../../packages/sytui-testing/test/fixtures/localization-cases.json",
  import.meta.url,
);
const localizationCases = JSON.parse(readFileSync(fixturePath, "utf8"));

void test("localizes the thirty seeded defects at the first intended layer", () => {
  const result = runLocalizationSuite(localizationCases);

  assert.equal(result.pass, true);
  assert.equal(result.total, 30);
  assert.ok(result.passed >= result.threshold);
  assert.deepEqual(result.counts, { semantic: 10, "cell-layout": 10, "encoder-session": 10 });
  assert.ok(result.observations.every((observation) => observation.pass));
  assert.ok(result.observations.every((observation) => !observation.unrelatedGoldenChurn));
});

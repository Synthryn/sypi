#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const fixturePath = join(root, "scripts/sytui/error-policy-vectors.json");
const vectors = JSON.parse(readFileSync(fixturePath, "utf8"));
const required = [
  "code",
  "class",
  "terminalOutcome",
  "retryability",
  "mutation",
  "redacted",
  "remedy",
];
const terminalOutcomes = new Set([
  "completed",
  "rejected",
  "failed",
  "cancelled",
  "unavailable",
  "desynchronized",
]);
const seen = new Set();
const findings = [];

for (const vector of vectors) {
  for (const field of required) {
    if (!(field in vector)) findings.push(`${vector.id ?? "unknown"}: missing ${field}`);
  }
  if (seen.has(vector.code))
    findings.push(`${vector.id ?? "unknown"}: duplicate code ${vector.code}`);
  seen.add(vector.code);
  if (!terminalOutcomes.has(vector.terminalOutcome))
    findings.push(`${vector.id ?? "unknown"}: invalid terminal outcome`);
  if (vector.redacted !== true)
    findings.push(`${vector.id ?? "unknown"}: vector is not redaction-safe`);
  if (typeof vector.remedy !== "string" || vector.remedy.length === 0)
    findings.push(`${vector.id ?? "unknown"}: remedy is empty`);
}

if (findings.length > 0) {
  for (const finding of findings) console.error(`sytui-errors: ${finding}`);
  process.exitCode = 1;
} else {
  console.log(`sytui-errors: ${vectors.length} typed failure vectors checked`);
}

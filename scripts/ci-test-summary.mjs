import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function verifyTestSummary(tap, expected, files) {
  const summary = {};
  let fileSuccesses = 0;
  for (const line of tap.split(/\r?\n/u)) {
    const count = /^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$/u.exec(line);
    if (count) {
      if (summary[count[1]] !== undefined) throw new Error("Duplicate TAP summary");
      summary[count[1]] = Number(count[2]);
    }
    const success = /^ok \d+ - (.+)$/u.exec(line);
    if (success && files.some((file) => resolve(file) === resolve(success[1]))) fileSuccesses++;
  }
  if (
    !Number.isSafeInteger(expected) ||
    expected < 1 ||
    !(summary.tests - fileSuccesses >= expected) ||
    !(summary.pass - fileSuccesses >= expected) ||
    summary.fail !== 0 ||
    summary.cancelled !== 0 ||
    summary.skipped !== 0 ||
    summary.todo !== 0
  ) {
    throw new Error(`Expected at least ${expected} executed passing cases, excluding file success`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const tap = readFileSync(0, "utf8");
  process.stdout.write(tap);
  verifyTestSummary(tap, Number(process.argv[2]), process.argv.slice(3));
}

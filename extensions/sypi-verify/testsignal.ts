/**
 * Classify a failing test command's output: `broken-harness` (setup/collection
 * crash, 0 tests collected), `no-tests` (ran clean but found nothing), or
 * `genuine` (>=1 test collected and failed). Only `genuine` should fail the
 * gate. Fail-closed: a parsed collected-test count >0 is always genuine.
 */

export type TestClassification = "broken-harness" | "no-tests" | "genuine";

/** Collected-test count from a jest/vitest summary, or `undefined` if none. */
export function collectedTestCount(output: string): number | undefined {
  // Jest "Tests: 1 failed, 2 passed, 3 total" - `total` is authoritative.
  const jestTotal = /^\s*tests:\s.*?(\d+)\s+total\b/im.exec(output);
  if (jestTotal?.[1] !== undefined) return Number.parseInt(jestTotal[1], 10);

  // Vitest "Tests  2 failed | 3 passed (5)".
  const vitestLine = /^\s*tests\s+(.+)$/im.exec(output);
  if (vitestLine?.[1] !== undefined) {
    const parenTotal = /\((\d+)\)\s*$/.exec(vitestLine[1]);
    if (parenTotal?.[1] !== undefined) return Number.parseInt(parenTotal[1], 10);
    if (/\bno tests\b/i.test(vitestLine[1])) return 0;
    let sum = 0;
    let sawCount = false;
    for (const m of vitestLine[1].matchAll(/(\d+)\s+(?:passed|failed|skipped|todo)\b/gi)) {
      if (m[1] !== undefined) {
        sum += Number.parseInt(m[1], 10);
        sawCount = true;
      }
    }
    if (sawCount) return sum;
  }
  return undefined;
}

/** True when the output carries an explicit "no tests" signal from any runner. */
function saysNoTests(output: string): boolean {
  return (
    /\bno tests? found\b/i.test(output) ||
    /\bno test files? found\b/i.test(output) ||
    /\bno tests? to run\b/i.test(output)
  );
}

/** True when a stack frame points under node_modules/ (harness/setup crash). */
function hasNodeModulesCrash(output: string): boolean {
  return /(?:\bat\s+[^\n]*|\()\bnode_modules[/\\]/i.test(output) || /\/node_modules\//.test(output);
}

/** True when a runner reported failing suites (as distinct from failing tests). */
function hasSuiteFailure(output: string): boolean {
  return (
    /^\s*test suites:\s.*\bfailed\b/im.test(output) ||
    /^\s*test files\s+.*\bfailed\b/im.test(output)
  );
}

/** Classify a nonzero-exit test run; unparseable output with no signal is `genuine`. */
export function classifyTestFailure(output: string): TestClassification {
  const count = collectedTestCount(output);

  if (count !== undefined && count > 0) return "genuine";

  if (hasNodeModulesCrash(output) && (count === 0 || count === undefined)) {
    return "broken-harness";
  }

  if (count === 0) {
    return hasSuiteFailure(output) ? "broken-harness" : "no-tests";
  }

  if (saysNoTests(output)) return "no-tests";

  return "genuine";
}

/**
 * jardopi-verify/testsignal: classify a failing test command's output (T-385).
 *
 * Some work repos ship a `test` script but no runnable tests, or a harness that
 * crashes in setup before collecting anything (a SyntaxError in a node_modules
 * polyfill, a missing transform). Such a nonzero exit is NOT an agent-caused
 * red: no code change can fix it, so re-running the gate on every edit and
 * treating it as a failure is pure noise. This module distinguishes:
 *
 *   - `broken-harness`: 0 tests collected AND a setup/collection crash (a stack
 *     frame under node_modules/, or a failed suite with no tests);
 *   - `no-tests`: the runner ran cleanly but found nothing to run;
 *   - `genuine`: >=1 test was collected and failed (a real, fixable red).
 *
 * The discriminator is the collected-test count: a summary reporting >0 total
 * tests is always treated as genuine (fail-closed to red), so a real failure is
 * never hidden. Covers jest, vitest, and plain-runner summary shapes.
 */

export type TestClassification = "broken-harness" | "no-tests" | "genuine";

/**
 * Parse the count of collected tests from a jest/vitest summary, or `undefined`
 * when no recognizable summary line is present (e.g. the harness crashed before
 * printing one). A count of 0 means the runner finished but collected nothing.
 */
export function collectedTestCount(output: string): number | undefined {
  // Jest: "Tests: 1 failed, 2 passed, 3 total" (the `total` is authoritative).
  const jestTotal = /^\s*tests:\s.*?(\d+)\s+total\b/im.exec(output);
  if (jestTotal?.[1] !== undefined) return Number.parseInt(jestTotal[1], 10);

  // Vitest: "Tests  2 failed | 3 passed (5)" or "Tests  1 passed (1)".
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

/**
 * True when the output shows a crash originating in a dependency: a stack frame
 * pointing under node_modules/. That marks a harness/setup failure the agent's
 * code cannot fix, as opposed to a failing assertion in the repo's own tests.
 */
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

/**
 * Classify a test command that exited nonzero. Only `broken-harness` and
 * `no-tests` are excluded from the gate verdict; `genuine` stays red. When the
 * count cannot be parsed and there is no crash/no-tests signal, the result is
 * `genuine` (fail-closed): a real failure is never silently dropped.
 */
export function classifyTestFailure(output: string): TestClassification {
  const count = collectedTestCount(output);

  // A summary with >0 collected tests and a nonzero exit is a real failure.
  if (count !== undefined && count > 0) return "genuine";

  // A crash inside a dependency with nothing collected is a broken harness,
  // even when no summary line was printed (the runner died before it).
  if (hasNodeModulesCrash(output) && (count === 0 || count === undefined)) {
    return "broken-harness";
  }

  if (count === 0) {
    return hasSuiteFailure(output) ? "broken-harness" : "no-tests";
  }

  // count === undefined here: only an explicit "no tests" marker excludes it.
  if (saysNoTests(output)) return "no-tests";

  return "genuine";
}

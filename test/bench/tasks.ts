/**
 * test/bench/tasks — the canned benchmark task set.
 *
 * A small, fixed set of prompts run identically against every harness under
 * test (§ `harnesses.ts`) so a comparison is apples-to-apples: same prompt, same
 * repo fixture, same done-detection. Each prompt instructs the model to emit a
 * fixed sentinel (`DONE_MARKER`) as its LAST line, which is how the runner
 * detects task completion on the screen grid — the SAME predicate works for the
 * mock model (its canned reply contains the marker) and for a real model (it is
 * told to print it), so the runner never needs harness-specific done logic.
 */

/** The sentinel every task asks the model to print last; the runner's done cue. */
export const DONE_MARKER = "BENCH_DONE";

/** The single file the repo fixture seeds, shared by every harness + task. */
export const FIXTURE_FILE = "hello.js";
export const FIXTURE_CONTENT = `export function greet(name) {\n  return "hello, " + name;\n}\n`;

export interface BenchTask {
  readonly id: string;
  /** The prompt sent verbatim to every harness. */
  readonly prompt: string;
  /** On-screen text that marks the task complete (default: {@link DONE_MARKER}). */
  readonly doneMarker: string;
}

function task(id: string, ask: string): BenchTask {
  return {
    id,
    prompt: `${ask} When finished, print exactly ${DONE_MARKER} on its own line.`,
    doneMarker: DONE_MARKER,
  };
}

/**
 * 2-3 canned tasks (ticket AC): a trivial single-turn reply, a one-tool-call
 * file read, and a pure-reasoning arithmetic turn. Deliberately tiny so a live
 * run is cheap and a mock run is fast.
 */
export const BENCH_TASKS: readonly BenchTask[] = [
  task("greet", "Reply with a one-line greeting."),
  task(
    "read-file",
    `Read the file ${FIXTURE_FILE} in the current directory and name the function it defines.`,
  ),
  task("arith", "Compute 17 * 23 and give only the number."),
];

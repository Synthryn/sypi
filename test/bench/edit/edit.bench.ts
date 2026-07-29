/**
 * The edit benchmark's one collected entry: run the matrix, print the table.
 *
 * `.bench.ts` keeps it out of every other tier's globs, so it is never part of
 * `npm run check` - the corpus's own integrity is asserted by `corpus.test.ts`,
 * which is, and which never touches a model. The default run drives only the
 * deterministic candidate and spends nothing; `EDIT_BENCH_LIVE=1` adds the model
 * candidates and real API calls.
 */
import { expect, test } from "vitest";
import { loadCorpus } from "./corpus.ts";
import { argsFromEnv, candidatesFor, render, runBench } from "./run.ts";

const args = argsFromEnv(process.env);

// Every case is bounded, so the matrix has a ceiling and the timeout is derived
// from it rather than guessed. A guess below the ceiling turns a run the caps
// would have carried to the end back into an outer kill, which is the failure
// the caps exist to remove. `EDIT_BENCH_ONLY` only ever narrows the selection,
// so the whole corpus is the safe estimate.
const CEILING_MS = loadCorpus().length * candidatesFor(args).length * args.caps.maxMs;
const TIMEOUT_MS = Math.max(30 * 60_000, CEILING_MS + 60_000);

test("edit benchmark", { timeout: TIMEOUT_MS }, async () => {
  const report = await runBench(args);
  process.stdout.write(`\n${render(report, args.json)}\n`);

  // The deterministic candidate is a correctness assertion, not a measurement:
  // every recorded solution must still produce the tree its case expects. A
  // model candidate is not asserted on - a model failing a case is the result.
  const recorded = report.results.find((result) => result.candidate === "recorded");
  expect(recorded?.scores.length).toBeGreaterThan(0);
  for (const score of recorded?.scores ?? []) {
    expect(score.success, `${score.id}: ${score.diff ?? "mismatch"}`).toBe(true);
  }
});

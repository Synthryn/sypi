/**
 * test/bench/bench.bench — the vitest entry that runs the benchmark matrix.
 *
 * The bench is driven through vitest (not tsx) so the pty driver's
 * `@xterm/headless` import resolves to the package's ESM build — see `run.ts`
 * for the full rationale. This file is the single collected test: it runs the
 * matrix, prints the table to stdout, and asserts every completed run's own
 * done-predicate was met (in default mock mode that is the jardopi-vs-jardopi
 * baseline). Its own config (`vitest.bench.config.ts`) + `npm run bench`; the
 * `.bench.ts` suffix keeps it out of every other tier's globs, so it is NEVER
 * part of `npm run check`.
 */
import { afterAll, expect, test } from "vitest";
import { killAllSessions } from "../e2e/user/fixtures.ts";
import { argsFromEnv, render, runBench } from "./run.ts";

afterAll(async () => {
  // Backstop: reap any pty the fixtures tracked but a crash left orphaned.
  await killAllSessions();
});

test("benchmark matrix", { timeout: 10 * 60_000 }, async () => {
  const args = argsFromEnv(process.env);
  const results = await runBench(args);
  process.stdout.write(`\n${render(results, args.json)}\n`);

  // Every run that actually executed must have met its done-predicate. In the
  // default (mock) mode this asserts the jardopi baseline booted, took a turn,
  // and rendered the done sentinel — a real pass/fail signal, not just a print.
  expect(results.length).toBeGreaterThan(0);
  for (const r of results) {
    expect(r.ok, `${r.harness}/${r.task}: ${r.error ?? ""}`).toBe(true);
  }
});

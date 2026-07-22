/**
 * test/bench/runner — times one (harness × task) run through the pty rig.
 *
 * The measurement contract, all clocked with `performance.now()` (ms):
 *   - ttfpMs          spawn → first byte from the child (time-to-first-paint).
 *                     `TerminalSession.start` resolves on the first emitted byte,
 *                     so timing `spawn()` IS the first-paint latency.
 *   - firstResponseMs prompt submit → the `firstResponse` predicate holds
 *                     (keystroke → first response paint).
 *   - wallMs          prompt submit → the `done` predicate holds (wall-clock to
 *                     task-done, detected by a screen predicate, never a sleep).
 *   - tokens/cost     scraped from the harness UI at done, when it surfaces them.
 *
 * Sync is always a `waitFor` poll against the grid (inherited from the driver) —
 * no fixed sleeps — so timings reflect what a user would actually see settle.
 */
import type { TerminalSession } from "../e2e/user/driver.ts";
import type { BenchHarness } from "./harnesses.ts";
import type { BenchTask } from "./tasks.ts";

export interface BenchResult {
  readonly harness: string;
  readonly task: string;
  readonly ok: boolean;
  readonly ttfpMs?: number;
  readonly firstResponseMs?: number;
  readonly wallMs?: number;
  readonly tokens?: number;
  readonly cost?: number;
  readonly error?: string;
}

const READY_TIMEOUT_MS = 30_000;
const DONE_TIMEOUT_MS = 60_000;

function ms(from: number): number {
  return Math.round((performance.now() - from) * 10) / 10;
}

/** Run one harness against one task, returning the timed result (never throws). */
export async function runOne(harness: BenchHarness, task: BenchTask): Promise<BenchResult> {
  const base = { harness: harness.name, task: task.id };
  let prepared: Awaited<ReturnType<BenchHarness["prepare"]>> | undefined;
  let session: TerminalSession | undefined;
  try {
    prepared = await harness.prepare(task);

    const spawnStart = performance.now();
    session = await prepared.spawn();
    const ttfpMs = ms(spawnStart);

    await session.waitFor(prepared.ready, {
      timeoutMs: READY_TIMEOUT_MS,
      message: `${harness.name} to become ready`,
    });

    const submitStart = performance.now();
    prepared.submit(session, task.prompt);

    await session.waitFor(prepared.firstResponse, {
      timeoutMs: DONE_TIMEOUT_MS,
      message: `${harness.name} first response`,
    });
    const firstResponseMs = ms(submitStart);

    await session.waitFor(prepared.done, {
      timeoutMs: DONE_TIMEOUT_MS,
      message: `${harness.name} task done`,
    });
    const wallMs = ms(submitStart);

    const metrics = prepared.extract(session.screen());
    return {
      ...base,
      ok: true,
      ttfpMs,
      firstResponseMs,
      wallMs,
      ...(metrics.tokens !== undefined ? { tokens: metrics.tokens } : {}),
      ...(metrics.cost !== undefined ? { cost: metrics.cost } : {}),
    };
  } catch (error) {
    return { ...base, ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    if (session !== undefined) await session.dispose();
    if (prepared !== undefined) await prepared.cleanup();
  }
}

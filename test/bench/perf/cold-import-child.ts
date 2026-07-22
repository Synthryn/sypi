/**
 * test/bench/perf/cold-import-child — fixture spawned as a FRESH process by
 * `cold-import.ts` to time importing the core barrel (`core/index.ts`, T-351's
 * target) with a cold module cache. A warm re-import inside one process is
 * nearly free (Node's module cache), so the only honest way to see the cold
 * cost is a new process per sample timing its OWN import. This file's
 * top-level scope imports nothing from jardopi itself, so only the timed
 * `import()` below pays that cost. Prints `{"ms": <number>}` to stdout.
 */
async function main(): Promise<void> {
  const t0 = performance.now();
  await import("../../../core/index.ts");
  const ms = performance.now() - t0;
  process.stdout.write(JSON.stringify({ ms }));
}

void main();

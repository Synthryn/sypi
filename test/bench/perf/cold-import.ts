/**
 * test/bench/perf/cold-import — times `import("core/index.ts")` (T-351's
 * target) in a FRESH process per sample. Each sample spawns
 * `cold-import-child.ts` through this repo's own `tsx` (already a
 * devDependency, and how `npm run boundaries`/`gen:schema` already run
 * TS directly) so the transpile-on-import cost real Pi pays under jiti is
 * approximated honestly — it is not jiti itself, so the note field on the
 * reported row says so.
 */
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHILD_SCRIPT = join(HERE, "cold-import-child.ts");
const TSX_BIN = join(HERE, "..", "..", "..", "node_modules", ".bin", "tsx");

interface ChildOutput {
  readonly ms: number;
}

function isChildOutput(value: unknown): value is ChildOutput {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { ms?: unknown }).ms === "number"
  );
}

/** Spawn one fresh child process; return its self-measured import wall-time (ms). */
function sampleOnce(): number {
  const out = execFileSync(TSX_BIN, [CHILD_SCRIPT], { encoding: "utf8" });
  const parsed: unknown = JSON.parse(out);
  if (!isChildOutput(parsed)) {
    throw new Error(`cold-import-child: unexpected output ${JSON.stringify(out)}`);
  }
  return parsed.ms;
}

/**
 * Run `n` cold-import samples, each its own process; `warmup` extra spawns
 * are discarded first (OS disk-cache warmup — module-cache coldness is
 * unaffected, since it resets every process either way).
 */
export function coldImportSamples(n: number, warmup: number = 2): number[] {
  for (let i = 0; i < warmup; i += 1) sampleOnce();
  const samples: number[] = [];
  for (let i = 0; i < n; i += 1) samples.push(sampleOnce());
  return samples;
}

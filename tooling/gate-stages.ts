/**
 * The named stages of `npm run check`, and the walker that finds them in a
 * package manifest. Two suites assert against both. One verifies that every stage
 * stays reachable from `check`, one that the commit hook's gate is a strict
 * subset of it. A copy held in either would drift from the other without
 * anything failing.
 */

export const GATE_STAGES = [
  "build:packages",
  "typecheck",
  "typecheck:packages",
  "lint",
  "format:check",
  "boundaries",
  "commands",
  "spec:check",
  "profile:readers",
  "package-gate-policy",
  "color-literals",
  "artifacts:sytui:check",
  "test",
  "test:sytui",
  "test:optional-packages",
  "test:packages",
] as const;

/** run-parallel.mjs takes bare script names after `--limit N`, or at the end. */
const PARALLEL_STAGES = /run-parallel\.mjs(?: --limit \d+)? ([\w:-]+(?: [\w:-]+)*)/u;

/** The stages one script body invokes itself, without following them further. */
export function directStages(body: string): Set<string> {
  const stages = new Set<string>();
  for (const match of body.matchAll(/\bnpm run (\S+)/gu)) {
    if (match[1] !== undefined) stages.add(match[1]);
  }
  const parallel = PARALLEL_STAGES.exec(body)?.[1];
  if (parallel !== undefined) {
    for (const stage of parallel.split(" ")) stages.add(stage);
  }
  return stages;
}

/** Every stage `npm run <name>` reaches, transitively. */
export function reachableStages(
  scripts: Readonly<Record<string, string>>,
  name: string,
  seen: ReadonlySet<string> = new Set(),
): Set<string> {
  if (seen.has(name)) return new Set();
  const stages = new Set<string>();
  for (const invoked of directStages(scripts[name] ?? "")) {
    stages.add(invoked);
    for (const next of reachableStages(scripts, invoked, new Set([...seen, name]))) {
      stages.add(next);
    }
  }
  return stages;
}

/**
 * Benchmarks never run in CI and never run in the green gate. They cost model
 * credits, they are the owner's call to trigger, and a scored run belongs in a
 * deliberate session rather than on every push. CI runs tests and linting.
 *
 * This is a standing rule rather than a preference, so it is asserted rather
 * than left to review: a benchmark step added to a workflow, or a bench script
 * spliced into `check`, fails here.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOWS = join(ROOT, ".github", "workflows");

/** Any way a benchmark could be invoked from a script or a workflow step. */
const BENCH_INVOCATION = /\bnpm run bench|\bvitest[^\n]*bench|\bbench:[a-z]/i;

function workflowFiles(): string[] {
  return readdirSync(WORKFLOWS).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"));
}

describe("benchmarks stay out of CI and out of the gate", () => {
  it.each(workflowFiles())("%s invokes no benchmark", (file) => {
    const text = readFileSync(join(WORKFLOWS, file), "utf8");
    const offending = text
      .split("\n")
      .map((line, i) => [i + 1, line] as const)
      .filter(([, line]) => BENCH_INVOCATION.test(line));
    expect(
      offending.map(([n, line]) => `${file}:${n} - ${line.trim()}`),
      "Benchmarks cost model credits and are triggered deliberately, never by a push.",
    ).toEqual([]);
  });

  it("the green gate runs no benchmark", () => {
    const scripts = (
      JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
        scripts: Record<string, string>;
      }
    ).scripts;

    // Walk `check` transitively: a bench could hide behind any script it calls.
    const seen = new Set<string>();
    const reached: string[] = [];
    const walk = (name: string): void => {
      if (seen.has(name)) return;
      seen.add(name);
      const body = scripts[name];
      if (body === undefined) return;
      reached.push(name);
      for (const match of body.matchAll(/npm run ([a-z0-9:_-]+)/gi)) {
        const called = match[1];
        if (called !== undefined) walk(called);
      }
    };
    walk("check");

    const offending = reached.filter((name) => BENCH_INVOCATION.test(scripts[name] ?? ""));
    expect(offending, "`npm run check` must reach only tests, linting and static checks.").toEqual(
      [],
    );
    const rootConfig = readFileSync(join(ROOT, "vitest.config.ts"), "utf8");
    expect(rootConfig).toContain('"test/edit-benchmark.test.ts"');
  });

  it("still finds the gate, so a rename cannot make this test vacuous", () => {
    const scripts = (
      JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    expect(scripts["check"]).toBeDefined();
    expect(workflowFiles().length).toBeGreaterThan(0);
  });
});

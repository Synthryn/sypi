// Plugin E2E runner, behind `node tests/e2e/core/run.mjs --plugins [ids|tiers|plugin names]`. Separate from the core scenarios:
// nothing here is in tests/e2e/core/scenarios, so the default run and `--coverage` never see it.
//   smoke.<plugin>  Tier 1, one per catalog plugin (smoke.mjs)
//   deep.<name>     Tier 2, daily-coding plugins (deep.mjs)
// A filter matches a scenario id, a tier (`smoke`, `deep`) or a plugin id (`git` runs smoke.git and deep.git*).
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deepScenarios } from "./deep.mjs";
import { sleep } from "./lib.mjs";
import { smokeScenarios } from "./smoke.mjs";

export function pluginScenarios() {
  const all = [...smokeScenarios(), ...deepScenarios()];
  const seen = new Set();
  for (const s of all) {
    if (seen.has(s.id)) throw new Error(`duplicate plugin scenario id ${s.id}`);
    seen.add(s.id);
  }
  return all;
}

class PluginE2EError extends Error {}

/** A new scenario starts only while at least 30% of memory is free (a 16 GB Mac ran out once). */
async function memoryGuard(print) {
  let warned = false;
  for (let waited = 0; waited < 600000; waited += 5000) {
    const free = await new Promise((done) =>
      execFile("memory_pressure", (_, stdout) =>
        done(Number(/free percentage: (\d+)%/u.exec(stdout ?? "")?.[1] ?? 100)),
      ),
    );
    if (free >= 30) return;
    if (!warned) print(`  (memory ${free}% free: waiting before the next scenario)`);
    warned = true;
    await sleep(5000);
  }
}

async function runOne(scenario, timeoutMs) {
  let current = "(setup)";
  const notes = [];
  const cleanups = [];
  const t = {
    note: (text) => notes.push(text),
    onDone: (fn) => cleanups.push(fn),
    fail(message) {
      throw new PluginE2EError(message);
    },
    check(ok, message) {
      if (!ok) throw new PluginE2EError(message);
    },
    async step(name, fn) {
      current = name;
      return fn();
    },
  };
  let timer;
  const hardStop = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new PluginE2EError(`exceeded ${timeoutMs} ms`)), timeoutMs);
  });
  let failure;
  try {
    await Promise.race([scenario.run(t), hardStop]);
  } catch (error) {
    failure = error;
  } finally {
    clearTimeout(timer);
    for (const fn of cleanups.toReversed()) await Promise.resolve(fn()).catch(() => {});
  }
  return { failure, step: current, notes };
}

/** Runs the plugin scenarios; returns the exit code. `args`: the filters left on the command line. */
export async function runPlugins({ filters, list, out, timeoutSec, jobs, print, failFast }) {
  const scenarios = pluginScenarios();
  if (list) {
    for (const s of scenarios) print(`${s.id.padEnd(40)} ${s.title}`);
    return 0;
  }
  const chosen = scenarios.filter(
    (s) =>
      filters.length === 0 ||
      filters.some((f) => s.id === f || s.tier === f || s.plugin === f || s.plugins?.includes(f)),
  );
  for (const f of filters)
    if (
      !scenarios.some((s) => s.id === f || s.tier === f || s.plugin === f || s.plugins?.includes(f))
    )
      throw new Error(`no plugin scenario, tier or plugin "${f}"`);
  const runId = new Date().toISOString().replace(/[:.]/gu, "-");
  const artifacts = join(out, `plugins-${runId}`);
  print(`plugin e2e: ${chosen.length} scenarios; jobs: ${jobs}`);
  const results = [];
  const queue = chosen.map((scenario, index) => ({ scenario, index }));
  let stopped = false;
  const worker = async () => {
    while (!stopped && queue.length > 0) {
      await memoryGuard(print);
      const { scenario, index } = queue.shift();
      const t0 = Date.now();
      const { failure, step, notes } = await runOne(
        scenario,
        scenario.timeoutMs ?? timeoutSec * 1000,
      );
      const ms = Date.now() - t0;
      print(`${failure ? "FAIL" : "PASS"}  ${scenario.id}  (${(ms / 1000).toFixed(1)}s)`);
      for (const note of notes) print(`  note: ${note}`);
      if (failure) {
        print(`  step: ${step}`);
        print(`  ${String(failure.message).split("\n")[0].slice(0, 400)}`);
        mkdirSync(join(artifacts, scenario.id), { recursive: true });
        writeFileSync(
          join(artifacts, scenario.id, "error.txt"),
          `scenario: ${scenario.id}\nfailing step: ${step}\n${failure instanceof PluginE2EError ? failure.message : failure.stack}\n`,
        );
        if (failFast) stopped = true;
      }
      results[index] = {
        id: scenario.id,
        plugin: scenario.plugin,
        tier: scenario.tier,
        status: failure ? "FAIL" : "PASS",
        ms,
        step,
        error: failure?.message,
        notes,
      };
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, chosen.length) }, worker));
  const done = results.filter(Boolean);
  mkdirSync(artifacts, { recursive: true });
  writeFileSync(join(artifacts, "results.json"), JSON.stringify({ results: done }, null, 2));
  const failed = done.filter((r) => r.status === "FAIL");
  print(
    `\n${done.length - failed.length} passed, ${failed.length} failed (plugin e2e; results: ${join(artifacts, "results.json")})`,
  );
  return failed.length === 0 ? 0 : 1;
}

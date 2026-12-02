#!/usr/bin/env node
// SyPi core E2E: node e2e/run.mjs [scenario-id|area ...] [--size 150x44] [--out DIR] [--list] [--coverage] [--timeout SEC] [--keep]
// Needs a built dist (`node scripts/build.mjs`). Not part of any other test runner, hook or CI tier.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkCoverage } from "./lib/coverage.mjs";
import { createFixture } from "./lib/fixture.mjs";
import { E2EError } from "./lib/session.mjs";
import { loadScenarios } from "./lib/scenarios.mjs";

const args = process.argv.slice(2);
const print = (text) => process.stdout.write(`${text}\n`);
const flag = (name) => {
  const at = args.indexOf(name);
  if (at < 0) return undefined;
  const [, value] = args.splice(at, 2);
  return value;
};
const has = (name) => {
  const at = args.indexOf(name);
  if (at >= 0) args.splice(at, 1);
  return at >= 0;
};
const size = flag("--size") ?? "150x44";
const out = flag("--out") ?? "/private/tmp/sypi-e2e";
const timeoutSec = Number(flag("--timeout") ?? 120);
const [list, coverage, keep] = [has("--list"), has("--coverage"), has("--keep")];
const filters = args.filter((arg) => !arg.startsWith("--"));
const [cols, rows] = size.split("x").map(Number);
if (!(cols > 0 && rows > 0)) throw new Error(`bad --size ${size}`);

const scenarios = await loadScenarios();
if (list) {
  for (const s of scenarios) print(`${s.id.padEnd(34)} ${s.title}`);
  process.exit(0);
}
if (coverage) {
  const { lines, ok } = checkCoverage(scenarios);
  print(lines.join("\n"));
  process.exit(ok ? 0 : 1);
}
const chosen = scenarios.filter(
  (s) => filters.length === 0 || filters.some((f) => s.id === f || s.area === f),
);
for (const f of filters)
  if (!scenarios.some((s) => s.id === f || s.area === f))
    throw new Error(`no scenario or area "${f}"`);

const runId = new Date().toISOString().replace(/[:.]/gu, "-");
const artifacts = join(out, runId);
const fixtures = new Set();
const cleanup = async () => {
  for (const fixture of fixtures) await fixture.dispose({ keep: true }).catch(() => {});
};
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => cleanup().finally(() => process.exit(130)));

async function runScenario(scenario) {
  const dir = join(artifacts, scenario.id);
  let current = "(setup)";
  // Homes live under a short temp prefix, not --out: the runtime socket path has a ~104-byte limit.
  const fixture = await createFixture(
    mkdtempSync("/private/tmp/se-"),
    scenario.fixture ?? { seed: scenario.seed },
  );
  fixtures.add(fixture);
  const notes = [];
  const t = {
    /** An observation worth reporting that is not a failure. */
    note: (text) => notes.push(text),
    fixture,
    size: { cols, rows },
    launch: (opts = {}) => fixture.launch({ cols, rows, ...opts }),
    async step(name, fn) {
      current = name;
      return fn();
    },
  };
  let timer;
  const hardStop = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new E2EError(`scenario exceeded ${scenario.timeoutMs ?? timeoutSec * 1000} ms`)),
      scenario.timeoutMs ?? timeoutSec * 1000,
    );
  });
  let failure;
  try {
    await Promise.race([scenario.run(t), hardStop]);
  } catch (error) {
    failure = error;
  } finally {
    clearTimeout(timer);
  }
  if (failure !== undefined) {
    mkdirSync(dir, { recursive: true });
    const report = [
      `scenario: ${scenario.id}`,
      `failing step: ${current}`,
      `error: ${failure.message}`,
      failure instanceof E2EError ? "" : failure.stack,
    ];
    writeFileSync(join(dir, "error.txt"), report.join("\n"));
    for (const [i, session] of fixture.sessions.entries()) {
      const stem = join(dir, `session-${i + 1}`);
      await session
        .screen()
        .then((s) =>
          writeFileSync(
            `${stem}.screen.txt`,
            `${s.cols}x${s.rows} cursor ${JSON.stringify(s.cursor)} mouse ${s.mouse}\n${s.text.join("\n")}\n`,
          ),
        )
        .catch(() => {});
      await session.shot(`${stem}.png`).catch(() => {});
      await session
        .tail()
        .then((tail) => writeFileSync(`${stem}.output-tail.txt`, tail))
        .catch(() => {});
    }
    writeFileSync(join(dir, "model.log.txt"), fixture.model?.log() ?? "");
  }
  await fixture.dispose({ keep: failure !== undefined || keep });
  fixtures.delete(fixture);
  return { failure, step: current, dir, home: fixture.root, notes };
}

const results = [];
for (const scenario of chosen) {
  const t0 = Date.now();
  let result;
  try {
    result = await runScenario(scenario);
  } catch (error) {
    result = { failure: error, step: "(fixture)", dir: join(artifacts, scenario.id) };
  }
  const ms = Date.now() - t0;
  const status = result.failure ? "FAIL" : "PASS";
  print(`${status}  ${scenario.id}  (${(ms / 1000).toFixed(1)}s)`);
  for (const note of result.notes ?? []) print(`  note: ${note}`);
  if (result.failure) {
    print(`  step: ${result.step}`);
    print(`  ${String(result.failure.message).split("\n")[0]}`);
    print(`  artifacts: ${result.dir}`);
  }
  results.push({
    id: scenario.id,
    status,
    ms,
    step: result.step,
    error: result.failure?.message,
    artifacts: result.failure ? result.dir : undefined,
    notes: result.notes,
  });
}
mkdirSync(artifacts, { recursive: true });
writeFileSync(join(artifacts, "results.json"), JSON.stringify({ size, results }, null, 2));
const failed = results.filter((r) => r.status === "FAIL").length;
print(
  `\n${results.length - failed} passed, ${failed} failed  (${size}; results: ${join(artifacts, "results.json")})`,
);
process.exit(failed === 0 ? 0 : 1);

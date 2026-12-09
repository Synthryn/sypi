#!/usr/bin/env node
// SyPi core E2E: node tests/e2e/core/run.mjs [scenario-id|area ...] [--size 150x44] [--out DIR] [--list] [--coverage] [--timeout SEC] [--keep]
//   [--backend kitty|pyte|auto] [--graphics cells|native] [--screenshots] [--jobs N] [--fail-fast] [--selfcheck]
//   --plugins [smoke|deep|<plugin>|<id> ...]: the separate plugin E2E (tests/e2e/plugins), never part of the default run or --coverage
// Needs a built dist (`node scripts/build.mjs`). Not part of any other test runner, hook or CI tier.
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkCoverage } from "./lib/coverage.mjs";
import { createFixture } from "./lib/fixture.mjs";
import { resolveBackend, startKitty } from "./lib/kitty.mjs";
import { homeLeaks } from "./lib/osenv.mjs";
import { E2EError, sleep } from "./lib/session.mjs";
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
const backendFlag = flag("--backend") ?? "auto";
const graphics = flag("--graphics") ?? "cells";
const jobs = Number(flag("--jobs") ?? 1);
const [plugins, list, coverage, keep, failFast, selfcheck, screenshots] = [
  has("--plugins"),
  has("--list"),
  has("--coverage"),
  has("--keep"),
  has("--fail-fast"),
  has("--selfcheck"),
  has("--screenshots"),
];
if (!["kitty", "pyte", "auto"].includes(backendFlag))
  throw new Error(`bad --backend ${backendFlag}`);
if (!["cells", "native"].includes(graphics)) throw new Error(`bad --graphics ${graphics}`);
if (!(Number.isInteger(jobs) && jobs >= 1)) throw new Error(`bad --jobs`);
if (selfcheck) await import("./lib/inspect.check.mjs");
const filters = args.filter((arg) => !arg.startsWith("--"));
if (plugins) {
  const { runPlugins } = await import("../plugins/run.mjs");
  process.exit(await runPlugins({ filters, list, out, timeoutSec, jobs, print, failFast }));
}
const [cols, rows] = size.split("x").map(Number);
if (!(cols > 0 && rows > 0)) throw new Error(`bad --size ${size}`);

if (selfcheck) process.exit(0);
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

const backend = resolveBackend(backendFlag);
print(
  `backend: ${backend.name} (${backend.reason}${backend.name === "kitty" ? `; ${graphics} route` : ""}); jobs: ${jobs}`,
);
const kitties = new Set();
const runId = new Date().toISOString().replace(/[:.]/gu, "-");
const artifacts = join(out, runId);
const fixtures = new Set();
const cleanup = async () => {
  for (const fixture of fixtures) await fixture.dispose({ keep: true }).catch(() => {});
  for (const kitty of kitties) await kitty.stop().catch(() => {});
};
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => cleanup().finally(() => process.exit(130)));

/** A new scenario starts only while at least 30% of memory is free (a 16 GB Mac ran out once). */
async function memoryGuard() {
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

async function runScenario(scenario, kitty) {
  const dir = join(artifacts, scenario.id);
  let current = "(setup)";
  // Homes live under a short temp prefix, not --out: the runtime socket path has a ~104-byte limit.
  const fixture = await createFixture(
    mkdtempSync("/private/tmp/se-"),
    scenario.fixture ?? { seed: scenario.seed },
    { kitty },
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
    // Isolation guard: no session may show the real user's home path (every scenario has its own HOME).
    current = "(home isolation guard)";
    for (const session of fixture.sessions) {
      const leaks = homeLeaks((await session.screen().catch(() => ({ text: [] }))).text.join("\n"));
      if (leaks.length > 0)
        throw new E2EError(`the screen shows the real home path:\n${leaks.join("\n")}`);
    }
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
      // The real terminal's own text of the window, to compare with the driver's screen above.
      await Promise.resolve(session.kittyText())
        .then((text) => text !== undefined && writeFileSync(`${stem}.kitty.txt`, text))
        .catch(() => {});
      await session
        .tail()
        .then((tail) => writeFileSync(`${stem}.output-tail.txt`, tail))
        .catch(() => {});
    }
    writeFileSync(join(dir, "model.log.txt"), fixture.model?.log() ?? "");
  }
  const last = fixture.sessions.at(-1);
  if (screenshots && failure === undefined && last) {
    mkdirSync(dir, { recursive: true });
    await last.shot(join(dir, "final.png")).catch(() => {});
  }
  await fixture.dispose({ keep: failure !== undefined || keep });
  fixtures.delete(fixture);
  return { failure, step: current, dir, home: fixture.root, notes };
}

const results = [];
const queue = chosen.map((scenario, index) => ({ scenario, index }));
let stopped = false;

async function worker() {
  // One Kitty window per worker.
  const kitty = backend.name === "kitty" ? await startKitty({ graphics }) : undefined;
  if (kitty) kitties.add(kitty);
  try {
    while (!stopped && queue.length > 0) {
      await memoryGuard();
      // Other workers take from the queue while this one waits on memory.
      const next = queue.shift();
      if (next === undefined) break;
      const { scenario, index } = next;
      const t0 = Date.now();
      let result;
      try {
        result = await runScenario(scenario, kitty);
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
        if (failFast) stopped = true;
      }
      results[index] = {
        id: scenario.id,
        status,
        ms,
        step: result.step,
        error: result.failure?.message,
        artifacts: result.failure ? result.dir : undefined,
        notes: result.notes,
      };
    }
  } finally {
    if (kitty) {
      await kitty.stop();
      kitties.delete(kitty);
    }
  }
}
await Promise.all(Array.from({ length: Math.min(jobs, chosen.length) }, worker));
results.splice(0, results.length, ...results.filter(Boolean));

mkdirSync(artifacts, { recursive: true });
writeFileSync(
  join(artifacts, "results.json"),
  JSON.stringify({ size, backend, graphics, jobs, results }, null, 2),
);
const failed = results.filter((r) => r.status === "FAIL").length;
print(
  `\n${results.length - failed} passed, ${failed} failed  (${size}, ${backend.name} backend; results: ${join(artifacts, "results.json")})`,
);
process.exit(failed === 0 ? 0 : 1);

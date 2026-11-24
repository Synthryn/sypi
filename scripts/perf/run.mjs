#!/usr/bin/env node
// `pnpm run perf [--out file.json] [--runs 3] [--only name,name]`: measures the section 12
// budgets against the built client (run `pnpm run build` first; the script does) in real PTYs.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { loadavg, cpus } from "node:os";
import { dirname, resolve } from "node:path";
import { BUDGETS, INFO } from "./budgets.mjs";
import { CLIENT, median, ROOT } from "./lib.mjs";
import * as scenarios from "./scenarios.mjs";

const args = process.argv.slice(2).filter((arg) => arg !== "--");
const flag = (name, fallback) => {
  const at = args.indexOf(name);
  return at < 0 ? fallback : (args[at + 1] ?? fallback);
};
const out = flag("--out", undefined);
const runs = Number(flag("--runs", "3"));
const only = flag("--only", undefined)?.split(",");
if (!existsSync(CLIENT)) throw new Error("the client is not built: run `pnpm run build` first");

const inproc = async () =>
  JSON.parse(
    execFileSync(process.execPath, [`${ROOT}/scripts/perf/inproc.mjs`], { encoding: "utf8" }),
  );
const all = {
  coldStart: scenarios.coldStart,
  warmStart: scenarios.warmStart,
  idle: scenarios.idle,
  streaming: scenarios.streaming,
  tenThousand: scenarios.tenThousand,
  hotReload: scenarios.hotReload,
  inproc,
};
const chosen = Object.entries(all).filter(([name]) => only === undefined || only.includes(name));

const samples = {};
const load = [];
for (let run = 1; run <= runs; run++) {
  for (const [name, scenario] of chosen) {
    process.stderr.write(`perf: run ${run}/${runs} ${name}\n`);
    load.push(loadavg()[0]);
    for (const [metric, value] of Object.entries(await scenario()))
      (samples[metric] ??= []).push(value);
  }
}

const rows = [...BUDGETS, ...INFO]
  .filter((row) => samples[row.metric] !== undefined)
  .map((row) => {
    const value = median(samples[row.metric]);
    return {
      ...row,
      value,
      runs: samples[row.metric],
      pass: row.limit === undefined ? undefined : value <= row.limit,
    };
  });
const fmt = (n) => (n >= 100 ? n.toFixed(0) : n.toFixed(1));
const width = Math.max(...rows.map((row) => row.label.length));
console.log(`\n${"budget".padEnd(width)}  ${"median".padStart(9)}  ${"limit".padStart(9)}  result`);
for (const row of rows) {
  const verdict = row.pass === undefined ? "info" : row.pass ? "pass" : "MISS";
  const limit = row.limit === undefined ? "" : `<= ${row.limit}`;
  console.log(
    `${row.label.padEnd(width)}  ${`${fmt(row.value)} ${row.unit}`.padStart(9)}  ${limit.padStart(9)}  ${verdict}`,
  );
}
const machine = {
  loadAverage: loadavg().map((n) => Number(n.toFixed(2))),
  loadDuringRuns: load.map((n) => Number(n.toFixed(2))),
  cores: cpus().length,
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
};
console.log(
  `\nload average ${machine.loadAverage.join(" ")} on ${machine.cores} cores; median of ${runs} run(s)`,
);
if (out !== undefined) {
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(resolve(out), `${JSON.stringify({ machine, runs, results: rows }, null, 2)}\n`);
}
process.exitCode = rows.some((row) => row.pass === false) ? 1 : 0;

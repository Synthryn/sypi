import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHostScope } from "sypi/sdk/host";
import type { JobReport } from "../../profiler/src/host-jobs.ts";
import { configuration } from "../src/config.ts";
import { Benchmarks } from "../src/consumer.ts";
import type { Host } from "../src/host.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

/** Fake benchmark program: prints two benchmarks whose times are scaled by the number in `scale.txt`. */
const FAKE = `const fs = require("node:fs");
const k = Number(fs.readFileSync("scale.txt", "utf8"));
console.log("warming up");
console.log(JSON.stringify({ name: "parse", mean: 1000 * k, unit: "us", stddev: 50 * k }));
console.log(JSON.stringify({ name: "render", mean: 2 * k, unit: "ms" }));
`;

/** A workspace with the fake benchmark program and a `bin` folder for fake runners. */
export function project() {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-benchmarks-")));
  boxes.push(root);
  const workspace = join(root, "work");
  const data = join(root, "data");
  const bin = join(root, "bin");
  for (const dir of [workspace, data, bin]) mkdirSync(dir);
  writeFileSync(join(workspace, "fake.js"), FAKE);
  writeFileSync(join(workspace, "scale.txt"), "1");
  writeFileSync(join(workspace, "idle.js"), "setInterval(() => {}, 1000);\n");
  return { root, workspace, data, bin, command: `${process.execPath} fake.js` };
}

/** A program in `bin` that prints `text` and exits 0 (a recorded runner). */
export function runner(bin: string, name: string, text: string) {
  writeFileSync(join(bin, `${name}.txt`), text);
  writeFileSync(join(bin, name), `#!/bin/sh\ncat "$(dirname "$0")/${name}.txt"\n`);
  chmodSync(join(bin, name), 0o755);
}

export const scope = {
  sessionId: "session",
  profileId: "profile",
  configRevision: "rev",
} as unknown as PluginHostScope;

/** Benchmarks over a fake host: settings come from `config`; effects and job reports are collected. */
export function app(workspace: string, data: string, config: unknown = null) {
  const effects: { kind: string; [key: string]: unknown }[] = [];
  const jobs: JobReport[] = [];
  const host = {
    instance: {
      instanceId: "instance",
      profileId: "profile",
      generation: "g",
      package: { id: "benchmarks" },
    },
    effect: async (_occurrence: string, effect: { kind: string }) => {
      effects.push(effect);
      return { status: "registered", revision: "r1" };
    },
    settings: async () => configuration(config),
  } as unknown as Host;
  const bench = new Benchmarks(host, workspace, data);
  bench.attachHost((report) => jobs.push(report));
  return { bench, host, effects, jobs };
}

export const call = (
  box: ReturnType<typeof app>,
  tool: "bench.run" | "bench.compare",
  input: Record<string, unknown>,
  signal: AbortSignal = new AbortController().signal,
  remainingMs = 60000,
): ReturnType<Benchmarks["invoke"]> =>
  box.bench.invoke("occurrence", scope, tool, input as never, remainingMs, signal);

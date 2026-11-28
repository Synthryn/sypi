import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHostScope } from "sypi/sdk/host";
import { configuration } from "../src/config.ts";
import { Profiler } from "../src/consumer.ts";
import type { Host } from "../src/host.ts";
import type { JobReport } from "../src/host-jobs.ts";
import { COLLAPSED, CPU_PROFILE } from "./fixtures.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

/** A workspace with a busy Node script, a V8 profile and a fake `py-spy` that writes collapsed stacks. */
export function project() {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-profiler-")));
  boxes.push(root);
  const workspace = join(root, "work");
  const data = join(root, "data");
  const bin = join(root, "bin");
  for (const dir of [workspace, data, bin]) mkdirSync(dir);
  writeFileSync(
    join(workspace, "spin.js"),
    "function spin() { const end = Date.now() + 300; let x = 0; while (Date.now() < end) x += Math.sqrt(x + 1); return x; }\nspin();\n",
  );
  writeFileSync(join(workspace, "idle.js"), "setInterval(() => {}, 1000);\n");
  writeFileSync(join(workspace, "app.cpuprofile"), JSON.stringify(CPU_PROFILE));
  writeFileSync(join(root, "outside.cpuprofile"), JSON.stringify(CPU_PROFILE));
  writeFileSync(
    join(bin, "py-spy"),
    `#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done\ncat > "$out" <<'EOF'\n${COLLAPSED}EOF\n`,
  );
  chmodSync(join(bin, "py-spy"), 0o755);
  return { root, workspace, data, bin };
}

export const scope = {
  sessionId: "session",
  profileId: "profile",
  configRevision: "rev",
} as unknown as PluginHostScope;

/** A profiler over a fake host: settings come from `config`; effects and job reports are collected. */
export function app(workspace: string, data: string, config: unknown = null) {
  const effects: { kind: string; [key: string]: unknown }[] = [];
  const jobs: JobReport[] = [];
  const host = {
    instance: {
      instanceId: "instance",
      profileId: "profile",
      generation: "g",
      package: { id: "profiler" },
    },
    effect: async (_occurrence: string, effect: { kind: string }) => {
      effects.push(effect);
      return { status: "registered", revision: "r1" };
    },
    settings: async () => configuration(config),
  } as unknown as Host;
  const profiler = new Profiler(host, workspace, data);
  profiler.attachHost((report) => jobs.push(report));
  return { profiler, host, effects, jobs };
}

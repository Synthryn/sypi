/**
 * Run every native-dependency probe and print the result as one JSON document.
 *
 * This entry exists so the same probes can be measured two ways: directly under
 * the Node source path, and after `bun build --compile` from a directory with
 * no `node_modules`, which is the only way to learn what a user's downloaded
 * binary can actually do. `--fail-on-degraded` turns a host limitation into a
 * non-zero exit for a machine that expects a fully capable environment.
 */
import { arch, platform } from "node:os";
import { probeNatives, type NativeProbe } from "../../packages/coding-agent/src/core/natives.ts";
import { assertBunNativeSmokeManifest } from "./smoke-manifest.ts";

export interface NativeSmokeReport {
  readonly runtime: "bun" | "node";
  readonly runtimeVersion: string;
  readonly compiled: boolean;
  readonly target: string;
  readonly probes: readonly NativeProbe[];
}

export async function runBunNativeSmoke(
  run: () => Promise<readonly NativeProbe[]> = probeNatives,
): Promise<NativeSmokeReport> {
  const probes = await run();
  assertBunNativeSmokeManifest(probes);
  const bunVersion = process.versions["bun"];
  return {
    runtime: typeof bunVersion === "string" ? "bun" : "node",
    runtimeVersion: bunVersion ?? process.versions.node,
    // A standalone build serves its entry out of Bun's virtual filesystem, so
    // that prefix is the marker; a script run reports a real path on disk.
    compiled: import.meta.url.includes("/$bunfs/"),
    target: `${platform()}-${arch()}`,
    probes,
  };
}

async function main(): Promise<void> {
  const failOnDegraded = process.argv.includes("--fail-on-degraded");
  const report = await runBunNativeSmoke();
  console.log(JSON.stringify(report, null, 2));
  const bad = report.probes.filter(
    (p) => p.status === "failed" || (failOnDegraded && p.status !== "ok"),
  );
  if (bad.length > 0) process.exitCode = 1;
}

await main();

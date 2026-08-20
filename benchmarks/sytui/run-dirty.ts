import {
  benchmarkDirtyPaths,
  dirtyRuntimeDiagnostics,
  runDirtyEquivalence,
  runDirtyValueGate,
} from "@sytui/testing";

const focused = process.argv.includes("--focused");
const equivalence = runDirtyEquivalence({ transitions: focused ? 10_000 : undefined });
const runtimeEnabled = process.env.SYTUI_DIRTY_RUNTIME === "1";
const evidence = runtimeEnabled ? benchmarkDirtyPaths(focused ? 2_000 : undefined) : undefined;
const value = runDirtyValueGate({
  equivalence,
  evidence,
  runtime: runtimeEnabled
    ? dirtyRuntimeDiagnostics({
        availability: "conditional",
        enabled: true,
        reason: "runtime explicitly enabled; dedicated-host status still required",
      })
    : undefined,
});

process.stdout.write(`${JSON.stringify({ equivalence, value })}\n`);
if (equivalence.status !== "passed" || value.status === "failed") process.exitCode = 1;

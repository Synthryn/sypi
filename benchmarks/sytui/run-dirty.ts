import {
  benchmarkDirtyPaths,
  dirtyRuntimeDiagnostics,
  runDirtyEquivalence,
  runDirtyValueGate,
} from "@sytui/testing";

declare const process: {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdout: Readonly<{ write(value: string): boolean }>;
  exitCode: number;
};

const focused = process.argv.includes("--focused");
const equivalence = runDirtyEquivalence({ transitions: focused ? 10_000 : undefined });
const runtimeEnabled = process.env["SYTUI_DIRTY_RUNTIME"] === "1";
const evidence = runtimeEnabled ? benchmarkDirtyPaths(focused ? 2_000 : undefined) : undefined;
const value = runDirtyValueGate({
  equivalence,
  evidence,
  runtime: dirtyRuntimeDiagnostics({
    availability: runtimeEnabled ? "conditional" : "unavailable",
    dedicatedHost: false,
    enabled: false,
    reason: runtimeEnabled
      ? "runtime opt-in lacks a verified dedicated, timing-gated host; dirty work remains disabled"
      : "dirty runtime opt-in is disabled; dirty work remains disabled",
    timingGate: false,
  }),
});

process.stdout.write(`${JSON.stringify({ equivalence, value })}\n`);
if (equivalence.status !== "passed" || value.status === "failed") process.exitCode = 1;

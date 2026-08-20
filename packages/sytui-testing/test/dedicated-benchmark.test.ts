import { describe, expect, it } from "vitest";

import { sha256Text } from "@sytui/spec";
import {
  createDedicatedEnvironmentManifest,
  DedicatedBenchmarkFailure,
  P4_WORKLOADS,
  runDedicatedBenchmarks,
  validateDedicatedEnvironmentManifest,
} from "../src/index.ts";

const routeHash = sha256Text("p4-04-test-route");
const artifactHash = sha256Text("p4-04-test-artifact");

function environment(
  availability: "available" | "conditional" | "unavailable" = "conditional",
  timingGate = false,
) {
  return {
    availability,
    allocator: "test allocator",
    dedicatedHost: timingGate,
    environment: {
      architecture: "arm64",
      artifactHash,
      clock: "monotonic test clock; wall clock excluded",
      compiler: "TypeScript native-free reference",
      cpu: "test cpu",
      environmentId: "darwin-arm64-test",
      memoryBytes: 16_777_216,
      os: "darwin test",
      powerPolicy: "test power policy",
      routeHash,
      runtime: "Node test",
    },
    limitations: availability === "available" ? [] : ["test host is conditional"],
    nextCommand:
      availability === "available"
        ? null
        : "node scripts/sytui/p4-04-artifacts.mjs -- --manifest dedicated.json",
    route: { routeHash, routeId: "headless-test", topology: "memory host" },
    thermalPolicy: "test thermal policy",
    timingGate,
  };
}

function manifest(host = environment()) {
  return createDedicatedEnvironmentManifest([host], {
    availability: "unavailable",
    correctness: "unavailable",
    limitations: ["Windows host unavailable in the hermetic test"],
    nextCommand: "pwsh -NoProfile -File scripts/sytui/p4-04-windows-diagnostics.ps1",
    performance: "unavailable",
    platform: "windows-x64",
    source: "hermetic test capability probe",
  });
}

describe("P4-04 dedicated benchmark harness", () => {
  it("produces repeatable correctness and bounded records without a timing claim", () => {
    const options = {
      environmentId: "darwin-arm64-test",
      manifest: manifest(),
      samples: 1,
      warmup: 0,
      workloads: ["W00", "W05", "W06", "W10", "W11"] as const,
    };
    const first = runDedicatedBenchmarks(options);
    const second = runDedicatedBenchmarks(options);

    expect(first.status).toBe("conditional");
    expect(first.timingGate).toBe(false);
    expect(first.tracesEnabled).toBe(false);
    expect(first.correctnessHash).toBe(second.correctnessHash);
    expect(first.records.map((record) => record.workloadId)).toEqual([
      "W00",
      "W05",
      "W06",
      "W10",
      "W11",
    ]);
    expect(first.records.every((record) => record.result.samples === 0)).toBe(true);
    expect(first.records.every((record) => !record.timing.claimed)).toBe(true);
    expect(first.records.every((record) => record.result.correctnessHash.length === 64)).toBe(true);
  });

  it("returns a blocked W00-W11 result when the selected host is unavailable", () => {
    const report = runDedicatedBenchmarks({
      environmentId: "darwin-arm64-test",
      manifest: manifest(environment("unavailable")),
      samples: 1,
      warmup: 0,
    });

    expect(report.status).toBe("blocked");
    expect(report.records).toHaveLength(P4_WORKLOADS.length);
    expect(report.records.every((record) => record.result.status === "unavailable")).toBe(true);
    expect(report.records.every((record) => record.result.samples === 0)).toBe(true);
  });

  it("stops invalid timing manifests before running a workload", () => {
    expect(() => manifest(environment("conditional", true))).toThrow(DedicatedBenchmarkFailure);
    const valid = manifest();
    expect(validateDedicatedEnvironmentManifest(valid).ok).toBe(true);
    expect(() =>
      validateDedicatedEnvironmentManifest({ ...valid, manifestHash: "0".repeat(64) }),
    ).toThrow("manifest hash does not match pinned metadata");
  });

  it("stops on a correctness baseline mismatch", () => {
    expect(() =>
      runDedicatedBenchmarks({
        environmentId: "darwin-arm64-test",
        expectedCorrectness: { W00: "0".repeat(64) },
        manifest: manifest(),
        samples: 1,
        warmup: 0,
        workloads: ["W00"],
      }),
    ).toThrow("correctness hash differs from the pinned baseline");
  });
});

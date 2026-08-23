import { describe, expect, it } from "vitest";

import {
  DIRTY_EQUIVALENCE_CORPUS,
  DIRTY_TRANSITION_COUNT,
  dirtyRuntimeDiagnostics,
  renderCleanFrame,
  renderDirtyFrame,
  runDirtyEquivalence,
  runDirtyValueGate,
  type DirtyPerformanceEvidence,
} from "../src/index.ts";

const TEST_IMPLEMENTATION = Object.freeze({
  artifactHash: "b".repeat(64),
  candidatePaths: Object.freeze(["layout", "cache", "composition", "scroll", "patch"] as const),
  implementationHash: "a".repeat(64),
  implementationId: "test-cell-frame-layout-renderer",
  sourcePaths: Object.freeze(["packages/sytui-core/src/frame.ts"]),
});

function boundEquivalence() {
  return runDirtyEquivalence({
    cleanRender: renderCleanFrame,
    dirtyRender: renderDirtyFrame,
    implementation: TEST_IMPLEMENTATION,
    transitions: 8,
  });
}

function boundEvidence(
  evidence: Omit<DirtyPerformanceEvidence, "implementationHash" | "artifactHash">,
): DirtyPerformanceEvidence {
  return {
    ...evidence,
    artifactHash: TEST_IMPLEMENTATION.artifactHash,
    implementationHash: TEST_IMPLEMENTATION.implementationHash,
  };
}

describe("dirty equivalence and value gate", () => {
  it("matches the clean renderer for the fixed corpus and one million transitions", () => {
    const first = runDirtyEquivalence();
    const second = runDirtyEquivalence();

    expect(first.status).toBe("passed");
    expect(first.corpus.transitions).toBe(DIRTY_EQUIVALENCE_CORPUS.length);
    expect(first.generated.transitions).toBe(DIRTY_TRANSITION_COUNT);
    expect(first.generated.mismatches).toBe(0);
    expect(first.generated.cleanHash).toBe(first.generated.dirtyHash);
    expect(first.generated.cleanHash).toBe(second.generated.cleanHash);
    expect(first.implementationBound).toBe(false);
    expect(first.implementationStatus).toBe("unavailable");
    expect(first.unavailablePaths).toEqual(["layout", "cache", "composition", "scroll", "patch"]);
  }, 120_000);

  it("fails closed on the first clean-versus-dirty mismatch", () => {
    const report = runDirtyEquivalence({
      dirtyRender: (state, previous, transition) => {
        const frame = [...renderCleanFrame(state, previous, transition)];
        frame[0] = 1;
        return frame;
      },
      transitions: 4,
    });

    expect(report.status).toBe("failed");
    expect(report.generated.mismatches).toBe(4);
    expect(report.generated.firstMismatch?.cell).toBe(0);
  });

  it("keeps dirty work disabled when runtime evidence is unavailable", () => {
    const equivalence = runDirtyEquivalence({ transitions: 8 });
    const report = runDirtyValueGate({ equivalence });

    expect(report.status).toBe("conditional");
    expect(report.availability).toBe("unavailable");
    expect(report.admitDirtyWork).toBe(false);
    expect(report.diagnostics.join(" ")).toContain("full rebuild");
  });

  it("requires two sparse wins and caps common regressions", () => {
    const equivalence = boundEquivalence();
    const report = runDirtyValueGate({
      equivalence,
      evidence: [
        boundEvidence({
          class: "sparse",
          cleanCpuMicros: 100,
          cleanMemoryBytes: 1_000,
          cleanP95Micros: 100,
          dirtyCpuMicros: 70,
          dirtyMemoryBytes: 1_000,
          dirtyP95Micros: 70,
          workloadId: "sparse-layout",
        }),
        boundEvidence({
          class: "sparse",
          cleanCpuMicros: 200,
          cleanMemoryBytes: 2_000,
          cleanP95Micros: 200,
          dirtyCpuMicros: 140,
          dirtyMemoryBytes: 2_000,
          dirtyP95Micros: 140,
          workloadId: "sparse-scroll",
        }),
        boundEvidence({
          class: "common",
          cleanCpuMicros: 200,
          cleanMemoryBytes: 2_000,
          cleanP95Micros: 200,
          dirtyCpuMicros: 200,
          dirtyMemoryBytes: 2_100,
          dirtyP95Micros: 200,
          workloadId: "common-patch",
        }),
      ],
      runtime: dirtyRuntimeDiagnostics({
        availability: "available",
        dedicatedHost: true,
        enabled: true,
        reason: "test runtime",
        timingGate: true,
      }),
    });

    expect(report.status).toBe("passed");
    expect(report.admitDirtyWork).toBe(true);
    expect(report.sparseWinPercent).toBe(30);
    expect(report.maxMemoryRegressionPercent).toBe(5);
  });

  it("rejects conditional runtime evidence even when the opt-in flag is enabled", () => {
    const equivalence = boundEquivalence();
    const report = runDirtyValueGate({
      equivalence,
      evidence: [
        boundEvidence({
          class: "sparse",
          cleanCpuMicros: 100,
          cleanMemoryBytes: 1_000,
          cleanP95Micros: 100,
          dirtyCpuMicros: 70,
          dirtyMemoryBytes: 1_000,
          dirtyP95Micros: 70,
          workloadId: "sparse-layout",
        }),
        boundEvidence({
          class: "sparse",
          cleanCpuMicros: 200,
          cleanMemoryBytes: 2_000,
          cleanP95Micros: 200,
          dirtyCpuMicros: 140,
          dirtyMemoryBytes: 2_000,
          dirtyP95Micros: 140,
          workloadId: "sparse-scroll",
        }),
        boundEvidence({
          class: "common",
          cleanCpuMicros: 200,
          cleanMemoryBytes: 2_000,
          cleanP95Micros: 200,
          dirtyCpuMicros: 200,
          dirtyMemoryBytes: 2_100,
          dirtyP95Micros: 200,
          workloadId: "common-patch",
        }),
      ],
      runtime: dirtyRuntimeDiagnostics({
        availability: "conditional",
        dedicatedHost: true,
        enabled: true,
        reason: "conditional test runtime",
        timingGate: true,
      }),
    });

    expect(report.status).toBe("conditional");
    expect(report.availability).toBe("conditional");
    expect(report.admitDirtyWork).toBe(false);
    expect(report.diagnostics.join(" ")).toContain("available dedicated runtime");
  });

  it("rejects an empty common workload set instead of treating it as a pass", () => {
    const equivalence = boundEquivalence();
    const report = runDirtyValueGate({
      equivalence,
      evidence: [
        boundEvidence({
          class: "sparse",
          cleanCpuMicros: 100,
          cleanMemoryBytes: 1_000,
          cleanP95Micros: 100,
          dirtyCpuMicros: 70,
          dirtyMemoryBytes: 1_000,
          dirtyP95Micros: 70,
          workloadId: "sparse-layout",
        }),
        boundEvidence({
          class: "sparse",
          cleanCpuMicros: 200,
          cleanMemoryBytes: 2_000,
          cleanP95Micros: 200,
          dirtyCpuMicros: 140,
          dirtyMemoryBytes: 2_000,
          dirtyP95Micros: 140,
          workloadId: "sparse-scroll",
        }),
      ],
      runtime: dirtyRuntimeDiagnostics({
        availability: "available",
        dedicatedHost: true,
        enabled: true,
        reason: "test runtime",
        timingGate: true,
      }),
    });

    expect(report.status).toBe("failed");
    expect(report.admitDirtyWork).toBe(false);
    expect(report.diagnostics.join(" ")).toContain("at least one common workload");
  });
});

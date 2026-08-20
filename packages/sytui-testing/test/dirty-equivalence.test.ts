import { describe, expect, it } from "vitest";

import {
  DIRTY_EQUIVALENCE_CORPUS,
  DIRTY_TRANSITION_COUNT,
  dirtyRuntimeDiagnostics,
  renderCleanFrame,
  runDirtyEquivalence,
  runDirtyValueGate,
} from "../src/index.ts";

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
  }, 15_000);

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
    const equivalence = runDirtyEquivalence({ transitions: 8 });
    const report = runDirtyValueGate({
      equivalence,
      evidence: [
        {
          class: "sparse",
          cleanCpuMicros: 100,
          cleanMemoryBytes: 1_000,
          cleanP95Micros: 100,
          dirtyCpuMicros: 70,
          dirtyMemoryBytes: 1_000,
          dirtyP95Micros: 70,
          workloadId: "sparse-layout",
        },
        {
          class: "sparse",
          cleanCpuMicros: 200,
          cleanMemoryBytes: 2_000,
          cleanP95Micros: 200,
          dirtyCpuMicros: 140,
          dirtyMemoryBytes: 2_000,
          dirtyP95Micros: 140,
          workloadId: "sparse-scroll",
        },
        {
          class: "common",
          cleanCpuMicros: 200,
          cleanMemoryBytes: 2_000,
          cleanP95Micros: 200,
          dirtyCpuMicros: 200,
          dirtyMemoryBytes: 2_100,
          dirtyP95Micros: 200,
          workloadId: "common-patch",
        },
      ],
      runtime: dirtyRuntimeDiagnostics({
        availability: "available",
        enabled: true,
        reason: "test runtime",
      }),
    });

    expect(report.status).toBe("passed");
    expect(report.admitDirtyWork).toBe(true);
    expect(report.sparseWinPercent).toBe(30);
    expect(report.maxMemoryRegressionPercent).toBe(5);
  });
});

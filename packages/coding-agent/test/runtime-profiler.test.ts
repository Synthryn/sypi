import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatRuntimeProfileReport,
  isRuntimeProfileEnabled,
  RuntimeProfiler,
  type ProfileMetricsSource,
  type RuntimeProfileReport,
} from "../src/core/runtime-profiler.ts";

function reportFixture(): RuntimeProfileReport {
  return {
    version: 1,
    startedAt: "2026-08-11T12:00:00.000Z",
    endedAt: "2026-08-11T12:00:01.500Z",
    durationMs: 1500,
    cpuSamples: 12,
    topCpuFunctions: [
      {
        functionName: "renderFrame",
        location: "file:///sypi/src/tui.ts:10:2",
        selfMs: 250,
        share: 25,
      },
    ],
    eventLoop: { samples: 4, meanMs: 2, p95Ms: 5, p99Ms: 8, maxMs: 12 },
    tui: {
      renderCount: 10,
      totalRenderMs: 40,
      maxRenderMs: 9,
      slowRenderCount: 1,
      fullRedraws: 2,
    },
    cpuProfilePath: "/tmp/profile.cpuprofile",
    reportPath: "/tmp/profile.txt",
  };
}

describe("runtime profiler", () => {
  it("recognizes truthy SYPI_PROFILE values", () => {
    expect(isRuntimeProfileEnabled("1")).toBe(true);
    expect(isRuntimeProfileEnabled("true")).toBe(true);
    expect(isRuntimeProfileEnabled("YES")).toBe(true);
    expect(isRuntimeProfileEnabled("0")).toBe(false);
    expect(isRuntimeProfileEnabled(undefined)).toBe(false);
  });

  it("formats a useful report for humans", () => {
    const text = formatRuntimeProfileReport(reportFixture());

    expect(text).toContain("sypi performance profile");
    expect(text).toContain("event loop");
    expect(text).toContain("average: 4.0ms");
    expect(text).toContain("25.0%");
    expect(text).toContain("renderFrame");
    expect(text).toContain("open the .cpuprofile file");
  });

  it("starts and stops an isolated CPU profile", async () => {
    const outputDirectory = mkdtempSync(join(tmpdir(), "sypi-runtime-profile-"));
    let enabled = false;
    const metrics: ProfileMetricsSource = {
      setPerformanceMetricsEnabled(value) {
        enabled = value;
      },
      getPerformanceMetrics() {
        return {
          renderCount: enabled ? 3 : 0,
          totalRenderMs: enabled ? 12 : 0,
          maxRenderMs: enabled ? 6 : 0,
          slowRenderCount: enabled ? 1 : 0,
          fullRedraws: enabled ? 1 : 0,
        };
      },
    };
    const times = [1_000, 2_500];
    const profiler = new RuntimeProfiler(metrics, {
      outputDirectory,
      processId: 123,
      now: () => times.shift() ?? 2_500,
    });

    try {
      await profiler.start();
      expect(profiler.active).toBe(true);
      expect(enabled).toBe(true);

      const result = await profiler.stop();

      expect(profiler.active).toBe(false);
      expect(enabled).toBe(false);
      expect(result.report.durationMs).toBe(1_500);
      expect(existsSync(result.report.cpuProfilePath)).toBe(true);
      expect(existsSync(result.report.reportPath)).toBe(true);
      expect(readFileSync(result.report.reportPath, "utf8")).toContain("sypi performance profile");
      expect(JSON.parse(readFileSync(result.report.cpuProfilePath, "utf8"))).toHaveProperty(
        "nodes",
      );
    } finally {
      rmSync(outputDirectory, { recursive: true, force: true });
    }
  });
});

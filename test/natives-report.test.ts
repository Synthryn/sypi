import { describe, expect, it } from "vitest";
import { NATIVE_DEPENDENCIES } from "../core/natives.ts";
import {
  verifyBunPlatformMatrix,
  verifyForeignNativeEvidence,
  verifyNativeReport,
} from "../tooling/natives/verify-report.ts";

function report(): unknown {
  return {
    runtime: "bun",
    runtimeVersion: "1.3.14",
    compiled: true,
    target: "linux-x64",
    probes: NATIVE_DEPENDENCIES.map((dependency) => ({
      id: dependency.id,
      status: "ok",
      exercised: "functional operation completed",
    })),
  };
}

describe("native report verifier", () => {
  it("requires one functional Bun report for Darwin, Linux, and Windows", () => {
    const darwin = report() as { target: string };
    darwin.target = "darwin-arm64";
    const linux = report();
    const windows = report() as { target: string };
    windows.target = "win32-x64";
    expect(verifyBunPlatformMatrix([darwin, linux, windows]).map((entry) => entry.target)).toEqual([
      "darwin-arm64",
      "linux-x64",
      "win32-x64",
    ]);
    expect(() => verifyBunPlatformMatrix([darwin, linux])).toThrow(
      /missing bun platform evidence: win32/u,
    );
  });
  it("accepts a complete functional report for its target", () => {
    expect(verifyNativeReport(report(), "linux-x64")).toMatchObject({
      runtime: "bun",
      compiled: true,
      target: "linux-x64",
    });
  });

  it("rejects a report missing a registered dependency", () => {
    const incomplete = report() as { probes: unknown[] };
    incomplete.probes.pop();
    expect(() => verifyNativeReport(incomplete)).toThrow(/missing probes/u);
  });

  it("rejects repeated, unexercised, and wrong-target probes", () => {
    const repeated = report() as { probes: Array<Record<string, unknown>> };
    repeated.probes[1] = { ...repeated.probes[0] };
    expect(() => verifyNativeReport(repeated)).toThrow(/repeated probe/u);

    const unexercised = report() as { probes: Array<Record<string, unknown>> };
    unexercised.probes[0] = { ...unexercised.probes[0], exercised: "" };
    expect(() => verifyNativeReport(unexercised)).toThrow(/lacks exercised/u);
    expect(() => verifyNativeReport(report(), "win32-x64")).toThrow(/target must be win32-x64/u);
  });

  it("requires source and compiled receipts for both foreign native targets", () => {
    const receipts = ["darwin-arm64", "win32-x64"].flatMap((target) => [
      { ...(report() as Record<string, unknown>), target, runtime: "node", compiled: false },
      { ...(report() as Record<string, unknown>), target, runtime: "bun", compiled: false },
      { ...(report() as Record<string, unknown>), target, runtime: "bun", compiled: true },
    ]);
    expect(verifyForeignNativeEvidence(receipts).map((entry) => entry.target)).toHaveLength(6);
    expect(() => verifyForeignNativeEvidence(receipts.slice(1))).toThrow(
      "darwin-arm64 requires exactly one node source receipt",
    );
    const failed = structuredClone(receipts);
    const first = failed[0] as { probes: Array<Record<string, unknown>> };
    first.probes[0] = { ...first.probes[0], status: "failed" };
    expect(() => verifyForeignNativeEvidence(failed)).toThrow(/has failed keyring/u);
  });
});

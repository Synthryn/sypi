import { describe, expect, it } from "vitest";
import {
  NATIVE_DEPENDENCIES,
  type NativeProbe,
} from "../packages/coding-agent/src/core/natives.ts";
import {
  type NativeReport,
  verifyBunPlatformMatrix,
  verifyForeignNativeEvidence,
  verifyNativeReport,
} from "../tooling/natives/verify-report.ts";

function report(): NativeReport {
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

function foreignReceipt(
  target: string,
  runtime: NativeReport["runtime"],
  compiled: boolean,
): NativeReport {
  return { ...report(), target, runtime, compiled };
}

describe("native report verifier", () => {
  it("requires one functional Bun report for Darwin, Linux, and Windows", () => {
    const darwin = { ...report(), target: "darwin-arm64" };
    const linux = report();
    const windows = { ...report(), target: "win32-x64" };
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
    const base = report();
    const incomplete = { ...base, probes: base.probes.slice(0, -1) };
    expect(() => verifyNativeReport(incomplete)).toThrow(/missing probes/u);
  });

  it("rejects repeated, unexercised, and wrong-target probes", () => {
    const base = report();
    const first = base.probes[0];
    if (first === undefined) throw new Error("fixture has no probes");
    const repeated = { ...base, probes: [first, first, ...base.probes.slice(2)] };
    expect(() => verifyNativeReport(repeated)).toThrow(/repeated probe/u);

    const unexercisedFirst: NativeProbe =
      first.detail === undefined
        ? { id: first.id, status: first.status, exercised: "" }
        : { id: first.id, status: first.status, exercised: "", detail: first.detail };
    const unexercised = { ...base, probes: [unexercisedFirst, ...base.probes.slice(1)] };
    expect(() => verifyNativeReport(unexercised)).toThrow(/lacks exercised/u);
    expect(() => verifyNativeReport(report(), "win32-x64")).toThrow(/target must be win32-x64/u);
  });

  it("requires source and compiled receipts for both foreign native targets", () => {
    const receipts: NativeReport[] = ["darwin-arm64", "win32-x64"].flatMap((target) => [
      foreignReceipt(target, "node", false),
      foreignReceipt(target, "bun", false),
      foreignReceipt(target, "bun", true),
    ]);
    expect(verifyForeignNativeEvidence(receipts).map((entry) => entry.target)).toHaveLength(6);
    expect(() => verifyForeignNativeEvidence(receipts.slice(1))).toThrow(
      "darwin-arm64 requires exactly one node source receipt",
    );
    const first = receipts[0];
    if (first === undefined) throw new Error("fixture has no receipts");
    const firstProbe = first.probes[0];
    if (firstProbe === undefined) throw new Error("fixture has no probes");
    const failedProbe: NativeProbe =
      firstProbe.detail === undefined
        ? { id: firstProbe.id, status: "failed", exercised: firstProbe.exercised }
        : {
            id: firstProbe.id,
            status: "failed",
            exercised: firstProbe.exercised,
            detail: firstProbe.detail,
          };
    const failed: NativeReport[] = [
      { ...first, probes: [failedProbe, ...first.probes.slice(1)] },
      ...receipts.slice(1),
    ];
    expect(() => verifyForeignNativeEvidence(failed)).toThrow(/has failed keyring/u);
  });
});

import { readFile } from "node:fs/promises";
import {
  NATIVE_DEPENDENCIES,
  type NativeProbe,
  type ProbeStatus,
} from "../../packages/coding-agent/src/core/natives.ts";

export interface NativeReport {
  readonly runtime: "bun" | "node";
  readonly runtimeVersion: string;
  readonly compiled: boolean;
  readonly target: string;
  readonly probes: readonly NativeProbe[];
}

export const BUN_PLATFORM_FAMILIES = ["darwin", "linux", "win32"] as const;
export type BunPlatformFamily = (typeof BUN_PLATFORM_FAMILIES)[number];
export const FOREIGN_NATIVE_TARGETS = ["darwin-arm64", "win32-x64"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStatus(value: unknown): value is ProbeStatus {
  return value === "ok" || value === "degraded" || value === "failed";
}

function invalid(message: string): never {
  throw new Error(`native report invalid: ${message}`);
}

/** Parse one probe report without running any native dependency. */
export function verifyNativeReport(value: unknown, expectedTarget?: string): NativeReport {
  if (!isRecord(value)) invalid("root must be an object");
  const { runtime, runtimeVersion, compiled, target, probes } = value;
  if (runtime !== "bun" && runtime !== "node") invalid("runtime must be bun or node");
  if (typeof runtimeVersion !== "string" || runtimeVersion.length === 0) {
    invalid("runtimeVersion must be a non-empty string");
  }
  if (typeof compiled !== "boolean") invalid("compiled must be boolean");
  if (typeof target !== "string" || !/^[a-z0-9]+-[a-z0-9]+$/u.test(target)) {
    invalid("target must be platform-architecture");
  }
  if (expectedTarget !== undefined && target !== expectedTarget) {
    invalid(`target must be ${expectedTarget}, got ${target}`);
  }
  if (!Array.isArray(probes)) invalid("probes must be an array");

  const expected = new Set(NATIVE_DEPENDENCIES.map((dependency) => dependency.id));
  const verified: NativeProbe[] = [];
  for (const probe of probes) {
    if (!isRecord(probe)) invalid("every probe must be an object");
    const { id, status, exercised, detail } = probe;
    if (typeof id !== "string" || !expected.delete(id))
      invalid(`unexpected or repeated probe ${String(id)}`);
    if (!isStatus(status)) invalid(`${id} has invalid status`);
    if (typeof exercised !== "string" || exercised.length === 0)
      invalid(`${id} lacks exercised detail`);
    if (detail !== undefined && (typeof detail !== "string" || detail.length === 0)) {
      invalid(`${id} has invalid detail`);
    }
    verified.push(
      detail === undefined ? { id, status, exercised } : { id, status, exercised, detail },
    );
  }
  if (expected.size > 0) invalid(`missing probes: ${[...expected].join(", ")}`);
  return { runtime, runtimeVersion, compiled, target, probes: verified };
}

/** Validate saved Bun evidence without executing probes. */
export function verifyBunPlatformMatrix(values: readonly unknown[]): NativeReport[] {
  const reports = values.map((value) => verifyNativeReport(value));
  const seen = new Set<BunPlatformFamily>();
  for (const report of reports) {
    if (report.runtime !== "bun") invalid(`target ${report.target} was not measured under bun`);
    const family = BUN_PLATFORM_FAMILIES.find((candidate) =>
      report.target.startsWith(`${candidate}-`),
    );
    if (family === undefined) invalid(`target ${report.target} is not a supported platform family`);
    if (seen.has(family)) invalid(`duplicate bun platform evidence for ${family}`);
    seen.add(family);
  }
  const missing = BUN_PLATFORM_FAMILIES.filter((family) => !seen.has(family));
  if (missing.length > 0) invalid(`missing bun platform evidence: ${missing.join(", ")}`);
  return reports;
}

/**
 * Verify the complete saved evidence required from each foreign platform host.
 * Source and compiled receipts remain distinct: neither may stand in for the
 * other, and a recorded failure is never evidence of a successful native build.
 */
export function verifyForeignNativeEvidence(values: readonly unknown[]): NativeReport[] {
  const reports = values.map((value) => verifyNativeReport(value));
  for (const target of FOREIGN_NATIVE_TARGETS) {
    const targetReports = reports.filter((report) => report.target === target);
    const required = [
      { runtime: "node", compiled: false },
      { runtime: "bun", compiled: false },
      { runtime: "bun", compiled: true },
    ] as const;
    for (const receipt of required) {
      const matches = targetReports.filter(
        (report) => report.runtime === receipt.runtime && report.compiled === receipt.compiled,
      );
      if (matches.length !== 1) {
        invalid(
          `${target} requires exactly one ${receipt.runtime} ${receipt.compiled ? "compiled" : "source"} receipt`,
        );
      }
      const failed = matches[0]?.probes.find((probe) => probe.status === "failed");
      if (failed !== undefined)
        invalid(`${target} ${receipt.runtime} receipt has failed ${failed.id}`);
    }
  }
  return reports;
}

async function main(): Promise<void> {
  const path = process.argv[2];
  if (path === undefined)
    throw new Error("usage: tsx tooling/natives/verify-report.ts REPORT.json [target]");
  const text = await readFile(path, "utf8");
  verifyNativeReport(JSON.parse(text), process.argv[3]);
}

if (import.meta.main) await main();

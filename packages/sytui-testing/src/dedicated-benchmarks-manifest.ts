import { serializeCanonicalJson, sha256Text, type JsonValue } from "@sytui/spec";

import {
  DEDICATED_BENCHMARK_REVISION,
  DedicatedBenchmarkFailure,
  type DedicatedClock,
  type DedicatedEnvironment,
  type DedicatedEnvironmentInput,
  type DedicatedEnvironmentManifest,
  type DedicatedImplementationBinding,
  P4_WORKLOADS,
  type P4Workload,
  type UnsignedDedicatedEnvironmentManifest,
  type WindowsDiagnostic,
} from "./dedicated-benchmarks-types.ts";

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;

// Manifests produced here are deeply immutable, so their constructor digest
// remains valid for later validation calls.
const CREATED_MANIFEST_HASHES = new WeakMap<DedicatedEnvironmentManifest, string>();

export function createDedicatedEnvironment(input: DedicatedEnvironmentInput): DedicatedEnvironment {
  const clockMetadata: DedicatedClock = {
    source: "monotonic",
    unit: "microseconds",
    wallClock: "excluded",
    resolutionMicros: null,
    traces: "disabled",
    ...input.clockMetadata,
  };
  const limitations = [...(input.limitations ?? [])];
  const nextCommand = input.nextCommand ?? null;
  if (input.environment.environmentId.length === 0) invalidManifest("environmentId is empty");
  if (!SHA256_PATTERN.test(input.environment.routeHash)) {
    invalidManifest(`${input.environment.environmentId} has an invalid route hash`);
  }
  if (!SHA256_PATTERN.test(input.environment.artifactHash)) {
    invalidManifest(`${input.environment.environmentId} has an invalid artifact hash`);
  }
  if (input.route.routeHash !== input.environment.routeHash) {
    invalidManifest(`${input.environment.environmentId} route hash does not match the environment`);
  }
  if (input.timingGate && (!input.dedicatedHost || input.availability !== "available")) {
    invalidManifest(
      `${input.environment.environmentId} cannot enable timing without a dedicated available host`,
    );
  }
  if (input.timingGate && (limitations.length > 0 || nextCommand !== null)) {
    invalidManifest(`${input.environment.environmentId} has unresolved timing limitations`);
  }
  if (input.availability !== "available" && nextCommand === null) {
    invalidManifest(`${input.environment.environmentId} needs an executable next command`);
  }
  return Object.freeze({
    ...input.environment,
    availability: input.availability,
    dedicatedHost: input.dedicatedHost,
    timingGate: input.timingGate,
    allocator: input.allocator,
    thermalPolicy: input.thermalPolicy,
    route: Object.freeze({ ...input.route }),
    clockMetadata: Object.freeze(clockMetadata),
    limitations: Object.freeze(limitations),
    nextCommand,
  });
}

export function createDedicatedEnvironmentManifest(
  environments: readonly DedicatedEnvironmentInput[],
  windowsDiagnostics: WindowsDiagnostic,
  reason = "timing traces are disabled unless a manifest explicitly enables a dedicated-host gate",
): DedicatedEnvironmentManifest {
  if (environments.length === 0) invalidManifest("at least one benchmark environment is required");
  const normalized = environments.map(createDedicatedEnvironment);
  const ids = new Set<string>();
  for (const environment of normalized) {
    if (ids.has(environment.environmentId)) invalidManifest("environment IDs must be unique");
    ids.add(environment.environmentId);
  }
  if (windowsDiagnostics.platform !== "windows-x64") {
    invalidManifest("Windows diagnostics must use the windows-x64 identity");
  }
  const unsigned = {
    schemaVersion: 1 as const,
    ticket: "P4-04" as const,
    benchmarkRevision: DEDICATED_BENCHMARK_REVISION,
    traces: Object.freeze({ enabled: false as const, timingGate: false as const, reason }),
    environments: Object.freeze(normalized),
    windowsDiagnostics: Object.freeze({
      ...windowsDiagnostics,
      limitations: Object.freeze([...windowsDiagnostics.limitations]),
    }),
  };
  const manifestHash = hashManifest(unsigned);
  const manifest = Object.freeze({
    ...unsigned,
    manifestHash,
  });
  CREATED_MANIFEST_HASHES.set(manifest, manifestHash);
  return manifest;
}

export function validateDedicatedEnvironmentManifest(
  manifest: DedicatedEnvironmentManifest,
): Readonly<{ readonly ok: true; readonly value: DedicatedEnvironmentManifest }> {
  if (manifest.schemaVersion !== 1 || manifest.ticket !== "P4-04") {
    invalidManifest("manifest schema or ticket is unsupported");
  }
  if (manifest.traces.enabled || manifest.traces.timingGate) {
    invalidManifest("benchmark traces must remain disabled");
  }
  if (manifest.environments.length === 0) invalidManifest("manifest has no environments");
  for (const environment of manifest.environments) validateEnvironmentShape(environment);
  if (manifest.windowsDiagnostics.nextCommand.length === 0) {
    invalidManifest("Windows diagnostics need an executable next command");
  }
  if (manifest.manifestHash !== hashManifest(manifest)) {
    invalidManifest("manifest hash does not match pinned metadata");
  }
  return Object.freeze({ ok: true as const, value: manifest });
}
function hashJson(value: JsonValue): string {
  return sha256Text(serializeCanonicalJson(value));
}

function hashManifest(
  manifest: UnsignedDedicatedEnvironmentManifest | DedicatedEnvironmentManifest,
): string {
  if ("manifestHash" in manifest) {
    const cached = CREATED_MANIFEST_HASHES.get(manifest);
    if (cached !== undefined) return cached;
  }
  return hashJson(
    toJsonValue({
      schemaVersion: manifest.schemaVersion,
      ticket: manifest.ticket,
      benchmarkRevision: manifest.benchmarkRevision,
      traces: manifest.traces,
      environments: manifest.environments,
      windowsDiagnostics: manifest.windowsDiagnostics,
    }),
  );
}

function toJsonValue(value: unknown): JsonValue {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("manifest contains a non-finite number");
    return value;
  }
  if (Array.isArray(value)) return Object.freeze(value.map((entry) => toJsonValue(entry)));
  if (typeof value === "object") {
    const object: { [key: string]: JsonValue } = {};
    for (const [key, entry] of Object.entries(value)) object[key] = toJsonValue(entry);
    return Object.freeze(object);
  }
  throw new Error("manifest contains a non-JSON value");
}
export function validateWorkloads(workloads: readonly P4Workload[]): void {
  if (workloads.length === 0 || workloads.length > P4_WORKLOADS.length) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      `workloads must contain one through ${P4_WORKLOADS.length} entries`,
    );
  }
  const seen = new Set<P4Workload>();
  for (const workload of workloads) {
    if (!P4_WORKLOADS.includes(workload)) {
      throw new DedicatedBenchmarkFailure(
        "SYTUI_P4_04_INVALID_RUN",
        `unsupported workload ${workload}`,
      );
    }
    if (seen.has(workload)) {
      throw new DedicatedBenchmarkFailure(
        "SYTUI_P4_04_INVALID_RUN",
        `workload ${workload} is duplicated`,
      );
    }
    seen.add(workload);
  }
}

export function boundedCount(
  value: number,
  label: string,
  minimum: number,
  maximum: number,
): number {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      `${label} must be an integer from ${minimum} through ${maximum}`,
    );
  }
  return value;
}

export function invalidManifest(message: string): never {
  throw new DedicatedBenchmarkFailure("SYTUI_P4_04_INVALID_MANIFEST", message);
}

function validateEnvironmentShape(environment: DedicatedEnvironment): void {
  if (!IDENTIFIER_PATTERN.test(environment.environmentId)) {
    invalidManifest(`${environment.environmentId} is not a valid environment identifier`);
  }
  if (
    !SHA256_PATTERN.test(environment.routeHash) ||
    !SHA256_PATTERN.test(environment.artifactHash)
  ) {
    invalidManifest(`${environment.environmentId} has an invalid pinned digest`);
  }
  if (environment.route.routeHash !== environment.routeHash) {
    invalidManifest(`${environment.environmentId} route metadata is not pinned to routeHash`);
  }
  if (
    environment.clockMetadata.source !== "monotonic" ||
    environment.clockMetadata.unit !== "microseconds" ||
    environment.clockMetadata.wallClock !== "excluded" ||
    environment.clockMetadata.traces !== "disabled"
  ) {
    invalidManifest(`${environment.environmentId} clock metadata permits an unsafe timing source`);
  }
  if (
    environment.timingGate &&
    (!environment.dedicatedHost || environment.availability !== "available")
  ) {
    invalidManifest(
      `${environment.environmentId} enables timing without a dedicated available host`,
    );
  }
  if (environment.availability !== "available" && environment.nextCommand === null) {
    invalidManifest(`${environment.environmentId} needs an executable next command`);
  }
}

export function validateImplementationBinding(
  binding: DedicatedImplementationBinding | undefined,
  environment: DedicatedEnvironment,
): void {
  if (binding === undefined) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      "timing-gated runs require an implementation binding",
    );
  }
  if (binding.implementationId.length === 0) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      "implementation binding requires implementationId",
    );
  }
  if (!SHA256_PATTERN.test(binding.implementationHash)) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      "implementation binding requires a SHA-256 implementationHash",
    );
  }
  if (binding.implementationHash !== environment.artifactHash) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      "implementation binding must match the environment artifactHash",
    );
  }
  if (
    binding.sourcePaths.length === 0 ||
    binding.sourcePaths.some(
      (sourcePath, index) => binding.sourcePaths.indexOf(sourcePath) !== index,
    ) ||
    binding.sourcePaths.some(
      (sourcePath) =>
        sourcePath.length === 0 ||
        sourcePath.startsWith("/") ||
        sourcePath.split("/").includes(".."),
    )
  ) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      "implementation binding requires unique repository-relative sourcePaths",
    );
  }
}

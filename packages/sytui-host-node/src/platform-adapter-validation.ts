import { types as nodeTypes } from "node:util";

import { validateContractValue, type RouteEvidence, type RouteHop } from "@sytui/spec";

import type { ConptyBuildConfiguration, PlatformAdapterError } from "./platform-adapter.ts";

const MAX_TEXT_LENGTH = 128;
const MAX_IDENTIFIER_LENGTH = 64;
const MAX_BUILD_PART = 65_535;
const MAX_ROUTE_HOPS = 32;
const UINT64_MAX = 18_446_744_073_709_551_615n;
const MINIMUM_CONPTY_BUILD = 17_763;
const PLATFORM_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+:-]*$/u;
const VERSION_PATTERN = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/u;

export function parseRouteEvidence(
  value: unknown,
  failure: (expected: string, received: string) => PlatformAdapterError,
): RouteEvidence | PlatformAdapterError {
  if (
    !isRecord(value) ||
    !hasExactOwnDataProperties(value, ["observedAt", "routeGeneration", "routeId", "topology"]) ||
    !isBoundedText(value.routeId) ||
    !isUint64String(value.routeGeneration)
  ) {
    return failure("a bounded route ID and uint64 route generation", "an invalid route");
  }
  const topologyValues = readClosedArray(value.topology, MAX_ROUTE_HOPS);
  if (!isUint64String(value.observedAt) || topologyValues === null) {
    return failure("a versioned route evidence record", "an invalid route evidence record");
  }
  const topology: RouteHop[] = [];
  for (const hop of topologyValues) {
    const parsed = parseRouteHop(hop, failure);
    if (parsed instanceof Error) return parsed;
    topology.push(parsed);
  }
  const parsed = Object.freeze({
    routeId: value.routeId,
    routeGeneration: value.routeGeneration,
    observedAt: value.observedAt,
    topology: Object.freeze(topology),
  });
  const validation = validateContractValue("RouteEvidence", parsed);
  return validation.ok ? parsed : failure("valid closed route evidence", validation.error.code);
}

function parseRouteHop(
  value: unknown,
  failure: (expected: string, received: string) => PlatformAdapterError,
): RouteHop | PlatformAdapterError {
  if (
    !isRecord(value) ||
    !hasExactOwnDataProperties(value, ["configurationHash", "kind", "name", "version"]) ||
    !isBoundedText(value.name)
  ) {
    return failure("a bounded route hop", "an invalid route hop");
  }
  if (
    value.kind !== "conpty" &&
    value.kind !== "screen" &&
    value.kind !== "ssh" &&
    value.kind !== "terminal" &&
    value.kind !== "tmux" &&
    value.kind !== "zellij"
  ) {
    return failure("a known route hop kind", "an unknown route hop kind");
  }
  if (value.version !== null && !isBoundedText(value.version)) {
    return failure("a bounded route hop version or null", "an invalid route hop version");
  }
  if (value.configurationHash !== null && !isSha256(value.configurationHash)) {
    return failure("a SHA-256 configuration hash or null", "an invalid route configuration hash");
  }
  return Object.freeze({
    kind: value.kind,
    name: value.name,
    version: value.version,
    configurationHash: value.configurationHash,
  });
}

export function isSupportedConptyBuild(value: unknown): value is ConptyBuildConfiguration {
  if (
    !isRecord(value) ||
    !hasExactOwnDataProperties(value, ["build", "major", "minor"]) ||
    !isBuildPart(value.major) ||
    !isBuildPart(value.minor) ||
    !isBuildPart(value.build)
  ) {
    return false;
  }
  return (
    value.major > 10 ||
    (value.major === 10 &&
      (value.minor > 0 || (value.minor === 0 && value.build >= MINIMUM_CONPTY_BUILD)))
  );
}

export function formatBuild(build: ConptyBuildConfiguration): string {
  return `${build.major}.${build.minor}.${build.build}`;
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return (
    !nodeTypes.isProxy(value) &&
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

export function hasExactOwnDataProperties(
  value: Readonly<Record<string, unknown>>,
  expected: readonly string[],
): boolean {
  try {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    const keys = Reflect.ownKeys(value);
    if (
      keys.length !== expected.length ||
      keys.some((key) => typeof key !== "string" || !expected.includes(key))
    ) {
      return false;
    }
    return expected.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor !== undefined && "value" in descriptor && descriptor.enumerable === true;
    });
  } catch {
    return false;
  }
}

function readClosedArray(value: unknown, maximumLength: number): readonly unknown[] | null {
  if (nodeTypes.isProxy(value) || !Array.isArray(value)) return null;
  try {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Array.prototype) return null;
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
    const rawLength: unknown = lengthDescriptor?.value;
    if (
      lengthDescriptor === undefined ||
      !("value" in lengthDescriptor) ||
      typeof rawLength !== "number" ||
      !Number.isSafeInteger(rawLength) ||
      rawLength < 0 ||
      rawLength > maximumLength
    ) {
      return null;
    }
    const length = rawLength;
    const keys = Reflect.ownKeys(value);
    if (keys.length !== length + 1) return null;
    const entries: unknown[] = [];
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, `${index}`);
      if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
        return null;
      }
      entries.push(descriptor.value);
    }
    return Object.freeze(entries);
  } catch {
    return null;
  }
}

function isBoundedText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_TEXT_LENGTH &&
    !hasControlCharacter(value)
  );
}

export function isPlatformIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_IDENTIFIER_LENGTH &&
    PLATFORM_IDENTIFIER_PATTERN.test(value)
  );
}

export function isAdapterVersion(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_IDENTIFIER_LENGTH &&
    VERSION_PATTERN.test(value)
  );
}

export function isBuildPart(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_BUILD_PART
  );
}

function isUint64String(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 20 || !/^(?:0|[1-9][0-9]*)$/u.test(value)) {
    return false;
  }
  try {
    return BigInt(value) <= UINT64_MAX;
  } catch {
    return false;
  }
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f)) return true;
  }
  return false;
}

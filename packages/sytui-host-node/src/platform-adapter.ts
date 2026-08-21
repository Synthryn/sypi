import { types as nodeTypes } from "node:util";

import { validateContractValue, type RouteEvidence, type RouteHop } from "@sytui/spec";
import type { EncoderProfile } from "./encoder.ts";

const ADAPTER_VERSION = "0.1";
const CONFIGURATION_REVISION = "0.1";
const MINIMUM_CONPTY_BUILD = 17_763;
const MAX_TEXT_LENGTH = 128;
const MAX_IDENTIFIER_LENGTH = 64;
const MAX_BUILD_PART = 65_535;
const MAX_ROUTE_HOPS = 32;
const UINT64_MAX = 18_446_744_073_709_551_615n;
const PLATFORM_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+:-]*$/u;
const VERSION_PATTERN = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/u;

export type PlatformAdapterKind = "conpty" | "posix-tty";
export type PlatformAdapterVersion = typeof ADAPTER_VERSION;
export type PlatformConfigurationRevision = typeof CONFIGURATION_REVISION;

export interface PlatformProfileSelectionInput {
  /** Injected platform identifier; no ambient process state is read. */
  readonly platform: string;
  readonly inputIsTTY: boolean;
  readonly outputIsTTY: boolean;
  readonly rawModeAvailable: boolean;
  /** The caller owns translating NO_COLOR presence into this boolean. */
  readonly noColor?: boolean;
  /** The caller owns reading TERM; no terminal name is assumed when absent. */
  readonly term?: string;
  /** Windows callers must supply the observed ConPTY build. */
  readonly conptyBuild?: ConptyBuildConfiguration;
}

export interface PlatformProfileSelection {
  readonly kind: "plain" | PlatformAdapterKind;
  readonly adapter: PlatformAdapter | null;
  readonly profile: EncoderProfile;
  readonly rawMode: boolean;
  readonly modes: Readonly<{
    readonly alternateScreen: boolean;
    readonly bracketedPaste: boolean;
    readonly cursor: boolean;
    readonly mouse: boolean;
  }>;
}

export interface PosixTtyProfile {
  readonly kind: "posix-tty";
  readonly revision: PlatformConfigurationRevision;
  readonly terminfoProfile: string;
}

export interface ConptyAnsiVtProfile {
  readonly kind: "conpty-ansi-vt";
  readonly revision: PlatformConfigurationRevision;
}

export type PlatformTerminalProfile = PosixTtyProfile | ConptyAnsiVtProfile;

export interface PosixTtyRouteConfiguration {
  readonly kind: "posix-tty";
  readonly adapterVersion: PlatformAdapterVersion;
  readonly configurationRevision: PlatformConfigurationRevision;
  readonly route: RouteEvidence;
  readonly profile: PosixTtyProfile;
}

export interface ConptyBuildConfiguration {
  readonly major: number;
  readonly minor: number;
  readonly build: number;
}

export interface ConptyTeardownConfiguration {
  readonly kind: "close-pseudoconsole-handle";
  readonly revision: PlatformConfigurationRevision;
}

export interface ConptyRouteConfiguration {
  readonly kind: "conpty";
  readonly adapterVersion: PlatformAdapterVersion;
  readonly configurationRevision: PlatformConfigurationRevision;
  readonly route: RouteEvidence;
  readonly profile: ConptyAnsiVtProfile;
  readonly build: ConptyBuildConfiguration;
  readonly teardown: ConptyTeardownConfiguration;
}

export type PlatformRouteConfiguration = PosixTtyRouteConfiguration | ConptyRouteConfiguration;

interface ParsedCommonConfiguration {
  readonly adapterVersion: string;
  readonly configurationRevision: string;
  readonly route: RouteEvidence;
}

interface ParsedPosixTtyRoute extends ParsedCommonConfiguration {
  readonly kind: "posix-tty";
  readonly profile: PosixTtyProfile;
}

interface ParsedConptyRoute extends ParsedCommonConfiguration {
  readonly kind: "conpty";
  readonly profile: ConptyAnsiVtProfile;
  readonly build: ConptyBuildConfiguration;
  readonly teardown: ConptyTeardownConfiguration;
}

export interface PosixTtyOpenPlan {
  readonly kind: "open-posix-tty";
  readonly revision: PlatformConfigurationRevision;
  readonly routeId: string;
  readonly routeGeneration: string;
  readonly profile: PosixTtyProfile;
}

export interface ConptyOpenPlan {
  readonly kind: "open-conpty";
  readonly revision: PlatformConfigurationRevision;
  readonly routeId: string;
  readonly routeGeneration: string;
  readonly profile: ConptyAnsiVtProfile;
  readonly build: ConptyBuildConfiguration;
}

export type PlatformOpenPlan = PosixTtyOpenPlan | ConptyOpenPlan;

export interface PosixTtyTeardownPlan {
  readonly kind: "close-posix-tty-handle";
  readonly revision: PlatformConfigurationRevision;
  readonly routeId: string;
  readonly routeGeneration: string;
}

export interface ConptyTeardownPlan {
  readonly kind: "close-pseudoconsole-handle";
  readonly revision: PlatformConfigurationRevision;
  readonly routeId: string;
  readonly routeGeneration: string;
  readonly build: ConptyBuildConfiguration;
}

export type PlatformTeardownPlan = PosixTtyTeardownPlan | ConptyTeardownPlan;

export interface PlatformAdapterAccepted {
  readonly kind: PlatformAdapterKind;
  readonly route: RouteEvidence;
  readonly profile: PlatformTerminalProfile;
  readonly open: PlatformOpenPlan;
  readonly teardown: PlatformTeardownPlan;
}

export type PlatformAdapterErrorCode =
  | "SYTUI_PLATFORM_BUILD_UNSUPPORTED"
  | "SYTUI_PLATFORM_CONFIGURATION_INVALID"
  | "SYTUI_PLATFORM_ROUTE_MISMATCH"
  | "SYTUI_PLATFORM_VERSION_UNSUPPORTED";

interface PlatformAdapterErrorSummary {
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
}

const PLATFORM_ERROR_SUMMARIES = Object.freeze({
  SYTUI_PLATFORM_BUILD_UNSUPPORTED: Object.freeze({
    expected: "a supported declared platform build",
    received: "unsupported declared platform build",
    remedy: "supply a tested platform build configuration or select another route",
  }),
  SYTUI_PLATFORM_CONFIGURATION_INVALID: Object.freeze({
    expected: "a complete versioned platform route configuration",
    received: "invalid platform route configuration",
    remedy: "supply a complete versioned platform route configuration",
  }),
  SYTUI_PLATFORM_ROUTE_MISMATCH: Object.freeze({
    expected: "matching platform route evidence",
    received: "platform route evidence mismatch",
    remedy: "rebuild the platform route from current evidence",
  }),
  SYTUI_PLATFORM_VERSION_UNSUPPORTED: Object.freeze({
    expected: "a supported platform adapter version",
    received: "unsupported platform adapter version",
    remedy: "select a supported platform adapter version",
  }),
}) satisfies Readonly<Record<PlatformAdapterErrorCode, PlatformAdapterErrorSummary>>;

export class PlatformAdapterError extends Error {
  readonly code: PlatformAdapterErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(
    code: PlatformAdapterErrorCode,
    _expected: string,
    _received: string,
    _remedy: string,
  ) {
    const summary = PLATFORM_ERROR_SUMMARIES[code];
    super(`${code}: ${summary.received}`);
    this.name = "PlatformAdapterError";
    this.code = code;
    this.expected = summary.expected;
    this.received = summary.received;
    this.remedy = summary.remedy;
  }
}

export type PlatformAdapterValidation =
  | Readonly<{ readonly outcome: "accepted"; readonly value: PlatformAdapterAccepted }>
  | Readonly<{ readonly outcome: "refused"; readonly error: PlatformAdapterError }>;

export interface PlatformAdapter {
  readonly kind: PlatformAdapterKind;
  readonly version: PlatformAdapterVersion;
  validate(configuration: unknown): PlatformAdapterValidation;
}

export const POSIX_TTY_ADAPTER: PlatformAdapter = Object.freeze({
  kind: "posix-tty",
  version: ADAPTER_VERSION,
  validate: validatePosixTtyRoute,
});

export const CONPTY_ADAPTER: PlatformAdapter = Object.freeze({
  kind: "conpty",
  version: ADAPTER_VERSION,
  validate: validateConptyRoute,
});

const PLAIN_MODES = Object.freeze({
  alternateScreen: false,
  bracketedPaste: false,
  cursor: false,
  mouse: false,
});

const INTERACTIVE_MODES = Object.freeze({
  alternateScreen: true,
  bracketedPaste: true,
  cursor: true,
  mouse: true,
});

const POSIX_PLATFORMS = new Set([
  "aix",
  "android",
  "darwin",
  "freebsd",
  "haiku",
  "linux",
  "netbsd",
  "openbsd",
  "posix",
  "sunos",
]);

/**
 * Selects the least capable safe profile from injected terminal evidence.
 *
 * A caller must provide a terminal name and raw-mode capability before a
 * POSIX route is selected. Windows likewise requires an observed ConPTY
 * build. Missing or unsafe evidence falls back to control-free output.
 */
export function selectPlatformProfile(input: unknown): PlatformProfileSelection {
  const evidence = parseProfileSelectionInput(input);
  if (evidence === null) return plainSelection();

  if (
    evidence.inputIsTTY !== true ||
    evidence.outputIsTTY !== true ||
    evidence.rawModeAvailable !== true ||
    (evidence.noColor !== undefined && evidence.noColor !== false)
  ) {
    return plainSelection();
  }
  if (typeof evidence.term === "string" && evidence.term.toLowerCase() === "dumb") {
    return plainSelection();
  }
  if (evidence.platform === "win32") {
    if (isSupportedConptyBuild(evidence.conptyBuild)) {
      return Object.freeze({
        kind: "conpty",
        adapter: CONPTY_ADAPTER,
        profile: Object.freeze({ kind: "ansi" }),
        rawMode: true,
        modes: INTERACTIVE_MODES,
      });
    }
    return plainSelection();
  }
  if (
    !isPlatformIdentifier(evidence.term) ||
    typeof evidence.platform !== "string" ||
    !POSIX_PLATFORMS.has(evidence.platform)
  ) {
    return plainSelection();
  }
  return Object.freeze({
    kind: "posix-tty",
    adapter: POSIX_TTY_ADAPTER,
    profile: Object.freeze({ kind: "terminfo", name: evidence.term }),
    rawMode: true,
    modes: INTERACTIVE_MODES,
  });
}

interface ProfileSelectionEvidence {
  readonly platform: unknown;
  readonly inputIsTTY: unknown;
  readonly outputIsTTY: unknown;
  readonly rawModeAvailable: unknown;
  readonly noColor: unknown;
  readonly term: unknown;
  readonly conptyBuild: unknown;
}

function parseProfileSelectionInput(value: unknown): ProfileSelectionEvidence | null {
  if (!isRecord(value)) return null;

  const allowed = new Set([
    "conptyBuild",
    "inputIsTTY",
    "noColor",
    "outputIsTTY",
    "platform",
    "rawModeAvailable",
    "term",
  ]);
  try {
    const keys = Reflect.ownKeys(value);
    const properties = new Map<string, unknown>();
    if (
      keys.some((key) => typeof key !== "string" || !allowed.has(key)) ||
      !["inputIsTTY", "outputIsTTY", "platform", "rawModeAvailable"].every((key) =>
        keys.includes(key),
      )
    ) {
      return null;
    }
    for (const key of keys) {
      if (typeof key !== "string") return null;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) {
        return null;
      }
      properties.set(key, descriptor.value);
    }
    return {
      platform: properties.get("platform"),
      inputIsTTY: properties.get("inputIsTTY"),
      outputIsTTY: properties.get("outputIsTTY"),
      rawModeAvailable: properties.get("rawModeAvailable"),
      noColor: properties.get("noColor"),
      term: properties.get("term"),
      conptyBuild: properties.get("conptyBuild"),
    };
  } catch {
    return null;
  }
}

function plainSelection(): PlatformProfileSelection {
  return Object.freeze({
    kind: "plain",
    adapter: null,
    profile: Object.freeze({ kind: "plain" }),
    rawMode: false,
    modes: PLAIN_MODES,
  });
}

function validatePosixTtyRoute(configuration: unknown): PlatformAdapterValidation {
  const parsed = parsePosixTtyRoute(configuration);
  if (parsed instanceof PlatformAdapterError) return refusal(parsed);
  if (parsed.adapterVersion !== ADAPTER_VERSION) {
    return refusal(
      new PlatformAdapterError(
        "SYTUI_PLATFORM_VERSION_UNSUPPORTED",
        `POSIX TTY adapter version ${ADAPTER_VERSION}`,
        "an unsupported POSIX TTY adapter version",
        "select a supported POSIX TTY adapter version",
      ),
    );
  }
  return acceptance({
    kind: "posix-tty",
    route: parsed.route,
    profile: parsed.profile,
    open: Object.freeze({
      kind: "open-posix-tty",
      revision: CONFIGURATION_REVISION,
      routeId: parsed.route.routeId,
      routeGeneration: parsed.route.routeGeneration,
      profile: parsed.profile,
    }),
    teardown: Object.freeze({
      kind: "close-posix-tty-handle",
      revision: CONFIGURATION_REVISION,
      routeId: parsed.route.routeId,
      routeGeneration: parsed.route.routeGeneration,
    }),
  });
}

function validateConptyRoute(configuration: unknown): PlatformAdapterValidation {
  const parsed = parseConptyRoute(configuration);
  if (parsed instanceof PlatformAdapterError) return refusal(parsed);
  if (parsed.adapterVersion !== ADAPTER_VERSION) {
    return refusal(
      new PlatformAdapterError(
        "SYTUI_PLATFORM_VERSION_UNSUPPORTED",
        `ConPTY adapter version ${ADAPTER_VERSION}`,
        "an unsupported ConPTY adapter version",
        "select a supported ConPTY adapter version",
      ),
    );
  }
  if (!isSupportedConptyBuild(parsed.build)) {
    return refusal(
      new PlatformAdapterError(
        "SYTUI_PLATFORM_BUILD_UNSUPPORTED",
        `a declared Windows build at least 10.0.${MINIMUM_CONPTY_BUILD}`,
        formatBuild(parsed.build),
        "supply a tested ConPTY build configuration or select another route",
      ),
    );
  }
  return acceptance({
    kind: "conpty",
    route: parsed.route,
    profile: parsed.profile,
    open: Object.freeze({
      kind: "open-conpty",
      revision: CONFIGURATION_REVISION,
      routeId: parsed.route.routeId,
      routeGeneration: parsed.route.routeGeneration,
      profile: parsed.profile,
      build: parsed.build,
    }),
    teardown: Object.freeze({
      kind: "close-pseudoconsole-handle",
      revision: parsed.teardown.revision,
      routeId: parsed.route.routeId,
      routeGeneration: parsed.route.routeGeneration,
      build: parsed.build,
    }),
  });
}

function parsePosixTtyRoute(configuration: unknown): ParsedPosixTtyRoute | PlatformAdapterError {
  if (
    !isRecord(configuration) ||
    !hasExactOwnDataProperties(configuration, [
      "adapterVersion",
      "configurationRevision",
      "kind",
      "profile",
      "route",
    ]) ||
    configuration.kind !== "posix-tty"
  ) {
    return configurationFailure("a POSIX TTY route configuration", "a different route kind");
  }
  const common = parseCommonConfiguration(configuration);
  if (common instanceof PlatformAdapterError) return common;
  const profile = parsePosixProfile(configuration.profile);
  if (profile instanceof PlatformAdapterError) return profile;
  return Object.freeze({ kind: "posix-tty", ...common, profile });
}

function parseConptyRoute(configuration: unknown): ParsedConptyRoute | PlatformAdapterError {
  if (
    !isRecord(configuration) ||
    !hasExactOwnDataProperties(configuration, [
      "adapterVersion",
      "build",
      "configurationRevision",
      "kind",
      "profile",
      "route",
      "teardown",
    ]) ||
    configuration.kind !== "conpty"
  ) {
    return configurationFailure("a ConPTY route configuration", "a different route kind");
  }
  const common = parseCommonConfiguration(configuration);
  if (common instanceof PlatformAdapterError) return common;
  const profile = parseConptyProfile(configuration.profile);
  if (profile instanceof PlatformAdapterError) return profile;
  const build = parseBuild(configuration.build);
  if (build instanceof PlatformAdapterError) return build;
  const teardown = parseConptyTeardown(configuration.teardown);
  if (teardown instanceof PlatformAdapterError) return teardown;
  if (!common.route.topology.some((hop) => hop.kind === "conpty")) {
    return configurationFailure(
      "ConPTY route evidence containing a ConPTY hop",
      "route evidence without a ConPTY hop",
    );
  }
  return Object.freeze({ kind: "conpty", ...common, profile, build, teardown });
}

function parseCommonConfiguration(
  value: Readonly<Record<string, unknown>>,
): ParsedCommonConfiguration | PlatformAdapterError {
  if (!isAdapterVersion(value.adapterVersion)) {
    return configurationFailure(
      "a bounded major.minor adapter version",
      "a missing or invalid adapter version",
    );
  }
  if (!isAdapterVersion(value.configurationRevision)) {
    return configurationFailure(
      "a bounded major.minor configuration revision",
      "a missing or invalid configuration revision",
    );
  }
  if (value.configurationRevision !== CONFIGURATION_REVISION) {
    return configurationFailure(
      `configuration revision ${CONFIGURATION_REVISION}`,
      "an unsupported configuration revision",
    );
  }
  const route = parseRouteEvidence(value.route);
  if (route instanceof PlatformAdapterError) return route;
  return Object.freeze({
    adapterVersion: value.adapterVersion,
    configurationRevision: value.configurationRevision,
    route,
  });
}

function parsePosixProfile(value: unknown): PosixTtyProfile | PlatformAdapterError {
  if (
    !isRecord(value) ||
    !hasExactOwnDataProperties(value, ["kind", "revision", "terminfoProfile"]) ||
    value.kind !== "posix-tty" ||
    value.revision !== CONFIGURATION_REVISION ||
    !isPlatformIdentifier(value.terminfoProfile)
  ) {
    return configurationFailure(
      "a versioned POSIX TTY profile with a bounded terminfo profile",
      "an invalid POSIX TTY profile",
    );
  }
  return Object.freeze({
    kind: "posix-tty",
    revision: CONFIGURATION_REVISION,
    terminfoProfile: value.terminfoProfile,
  });
}

function parseConptyProfile(value: unknown): ConptyAnsiVtProfile | PlatformAdapterError {
  if (
    !isRecord(value) ||
    !hasExactOwnDataProperties(value, ["kind", "revision"]) ||
    value.kind !== "conpty-ansi-vt" ||
    value.revision !== CONFIGURATION_REVISION
  ) {
    return configurationFailure(
      "a versioned ConPTY ANSI/VT profile",
      "an invalid ConPTY terminal profile",
    );
  }
  return Object.freeze({ kind: "conpty-ansi-vt", revision: CONFIGURATION_REVISION });
}

function parseBuild(value: unknown): ConptyBuildConfiguration | PlatformAdapterError {
  if (
    !isRecord(value) ||
    !hasExactOwnDataProperties(value, ["build", "major", "minor"]) ||
    !isBuildPart(value.major) ||
    !isBuildPart(value.minor) ||
    !isBuildPart(value.build)
  ) {
    return configurationFailure("a non-negative Windows build tuple", "an invalid Windows build");
  }
  return Object.freeze({ major: value.major, minor: value.minor, build: value.build });
}

function parseConptyTeardown(value: unknown): ConptyTeardownConfiguration | PlatformAdapterError {
  if (
    !isRecord(value) ||
    !hasExactOwnDataProperties(value, ["kind", "revision"]) ||
    value.kind !== "close-pseudoconsole-handle" ||
    value.revision !== CONFIGURATION_REVISION
  ) {
    return configurationFailure(
      "the versioned ConPTY pseudoconsole handle teardown policy",
      "an invalid ConPTY teardown policy",
    );
  }
  return Object.freeze({ kind: "close-pseudoconsole-handle", revision: CONFIGURATION_REVISION });
}

function parseRouteEvidence(value: unknown): RouteEvidence | PlatformAdapterError {
  if (
    !isRecord(value) ||
    !hasExactOwnDataProperties(value, ["observedAt", "routeGeneration", "routeId", "topology"]) ||
    !isBoundedText(value.routeId) ||
    !isUint64String(value.routeGeneration)
  ) {
    return configurationFailure(
      "a bounded route ID and uint64 route generation",
      "an invalid route",
    );
  }
  const topologyValues = readClosedArray(value.topology, MAX_ROUTE_HOPS);
  if (!isUint64String(value.observedAt) || topologyValues === null) {
    return configurationFailure(
      "a versioned route evidence record",
      "an invalid route evidence record",
    );
  }
  const topology: RouteHop[] = [];
  for (const hop of topologyValues) {
    const parsed = parseRouteHop(hop);
    if (parsed instanceof PlatformAdapterError) return parsed;
    topology.push(parsed);
  }
  const parsed = Object.freeze({
    routeId: value.routeId,
    routeGeneration: value.routeGeneration,
    observedAt: value.observedAt,
    topology: Object.freeze(topology),
  });
  const validation = validateContractValue("RouteEvidence", parsed);
  return validation.ok
    ? parsed
    : configurationFailure("valid closed route evidence", validation.error.code);
}

function parseRouteHop(value: unknown): RouteHop | PlatformAdapterError {
  if (
    !isRecord(value) ||
    !hasExactOwnDataProperties(value, ["configurationHash", "kind", "name", "version"]) ||
    !isBoundedText(value.name)
  ) {
    return configurationFailure("a bounded route hop", "an invalid route hop");
  }
  if (
    value.kind !== "conpty" &&
    value.kind !== "screen" &&
    value.kind !== "ssh" &&
    value.kind !== "terminal" &&
    value.kind !== "tmux" &&
    value.kind !== "zellij"
  ) {
    return configurationFailure("a known route hop kind", "an unknown route hop kind");
  }
  if (value.version !== null && !isBoundedText(value.version)) {
    return configurationFailure(
      "a bounded route hop version or null",
      "an invalid route hop version",
    );
  }
  if (value.configurationHash !== null && !isSha256(value.configurationHash)) {
    return configurationFailure(
      "a SHA-256 configuration hash or null",
      "an invalid route configuration hash",
    );
  }
  return Object.freeze({
    kind: value.kind,
    name: value.name,
    version: value.version,
    configurationHash: value.configurationHash,
  });
}

function acceptance(value: PlatformAdapterAccepted): PlatformAdapterValidation {
  return Object.freeze({ outcome: "accepted", value: Object.freeze(value) });
}

function refusal(error: PlatformAdapterError): PlatformAdapterValidation {
  return Object.freeze({ outcome: "refused", error });
}

function configurationFailure(expected: string, received: string): PlatformAdapterError {
  return new PlatformAdapterError(
    "SYTUI_PLATFORM_CONFIGURATION_INVALID",
    expected,
    received,
    "supply a complete versioned platform route configuration",
  );
}

function isSupportedConptyBuild(value: unknown): value is ConptyBuildConfiguration {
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

function formatBuild(build: ConptyBuildConfiguration): string {
  return `${build.major}.${build.minor}.${build.build}`;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return (
    !nodeTypes.isProxy(value) &&
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function hasExactOwnDataProperties(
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

function isPlatformIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_IDENTIFIER_LENGTH &&
    PLATFORM_IDENTIFIER_PATTERN.test(value)
  );
}

function isAdapterVersion(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_IDENTIFIER_LENGTH &&
    VERSION_PATTERN.test(value)
  );
}

function isBuildPart(value: unknown): value is number {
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

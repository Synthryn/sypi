import type { RouteEvidence } from "@sytui/spec";
import type { EncoderProfile } from "./encoder.ts";
import {
  formatBuild,
  hasExactOwnDataProperties,
  isAdapterVersion,
  isBuildPart,
  isPlatformIdentifier,
  isRecord,
  isSupportedConptyBuild,
  parseRouteEvidence,
} from "./platform-adapter-validation.ts";
import {
  createPlatformRouteConfiguration,
  createPlatformRouteEvidence,
  isEncoderProfileCompatibleWithSelection,
  isPosixProfileSelectionConsistentFromAdapters,
  selectPlatformProfileFromAdapters,
} from "./platform-selection.ts";

const ADAPTER_VERSION = "0.1";
const CONFIGURATION_REVISION = "0.1";
const MINIMUM_CONPTY_BUILD = 17_763;

export type PlatformAdapterKind = "conpty" | "plain" | "posix-tty";
export type PlatformAdapterVersion = typeof ADAPTER_VERSION;
export type PlatformConfigurationRevision = typeof CONFIGURATION_REVISION;

/**
 * Physical mouse-reporting policy for one terminal surface.
 *
 * `auto` keeps the route-derived mode floor. `capture` opts into application
 * mouse reports only when the selected route has negotiated that capability;
 * it never upgrades an unproven peer route. `passthrough` leaves terminal
 * selection and other terminal-owned pointer gestures untouched.
 */
export type PlatformMouseCapturePolicy = "auto" | "capture" | "passthrough";

/** A validated positive terminal viewport supplied by the Node host boundary. */
export interface TerminalDimensions {
  readonly columns: number;
  readonly rows: number;
}

export const DEFAULT_TERMINAL_DIMENSIONS: TerminalDimensions = Object.freeze({
  columns: 80,
  rows: 24,
});

/**
 * A caller-supplied route hint. Hints narrow optional terminal behaviour; they
 * never turn a non-TTY into an interactive route or bypass capability checks.
 */
export type PlatformRouteHint = "direct" | "pipe" | "ssh" | "tmux" | "zellij" | "screen";

/** Optional positive or negative evidence for a terminal mode. */
export interface PlatformModeCapabilities {
  /** The route that produced this mode witness; peer routes must match. */
  readonly route?: PlatformRouteHint;
  readonly alternateScreen?: boolean;
  readonly bracketedPaste?: boolean;
  readonly cursor?: boolean;
  readonly mouse?: boolean;
}

export interface PlatformProfileSelectionInput {
  /** Injected platform identifier; no ambient process state is read. */
  readonly platform: string;
  readonly inputIsTTY: boolean;
  readonly outputIsTTY: boolean;
  readonly rawModeAvailable: boolean;
  /** Optional trusted viewport evidence retained by the Node host boundary. */
  readonly dimensions?: TerminalDimensions;
  /** The caller owns translating NO_COLOR presence into this boolean. */
  readonly noColor?: boolean;
  /** The caller owns reading TERM; no terminal name is assumed when absent. */
  readonly term?: string;
  /**
   * Optional route evidence. Multiplexers and SSH are active route peers, not
   * transparent terminals; absent or conflicting hints are handled safely.
   */
  readonly route?: PlatformRouteHint;
  /**
   * Optional mode evidence. A route can only enable these modes when the
   * caller has separately observed or explicitly configured them. Peer-route
   * witnesses must include the same route identity.
   */
  readonly capabilities?: PlatformModeCapabilities;
  /** Optional physical mouse-reporting policy; omitted preserves route defaults. */
  readonly mouseCapture?: PlatformMouseCapturePolicy;
  /** Windows callers must supply the observed ConPTY build. */
  readonly conptyBuild?: ConptyBuildConfiguration;
}

export interface PlatformProfileSelection {
  readonly kind: "plain" | PlatformAdapterKind;
  readonly adapter: PlatformAdapter | null;
  readonly profile: PlatformEncoderProfile;
  readonly rawMode: boolean;
  /** Explicit mouse policy retained for advanced-selection consistency checks. */
  readonly mouseCapture?: PlatformMouseCapturePolicy;
  /** Route hint retained for route evidence; direct routes omit this field. */
  readonly route?: PlatformRouteHint;
  readonly modes: Readonly<{
    readonly alternateScreen: boolean;
    readonly bracketedPaste: boolean;
    readonly cursor: boolean;
    readonly mouse: boolean;
  }>;
}

/**
 * Encoder profile selected from terminal evidence.
 *
 * `noColor` is deliberately metadata rather than a route downgrade: the
 * renderer can remove color/SGR styling while the host keeps the input and
 * raw-mode capabilities proven by the terminal route.
 */
export type PlatformEncoderProfile = EncoderProfile & Readonly<{ readonly noColor?: boolean }>;

export interface PosixTtyProfile {
  readonly kind: "posix-tty";
  readonly revision: PlatformConfigurationRevision;
  readonly terminfoProfile: string;
}

export interface PlainTerminalProfile {
  readonly kind: "plain";
  readonly revision: PlatformConfigurationRevision;
}

export interface ConptyAnsiVtProfile {
  readonly kind: "conpty-ansi-vt";
  readonly revision: PlatformConfigurationRevision;
}

export type PlatformTerminalProfile = PlainTerminalProfile | PosixTtyProfile | ConptyAnsiVtProfile;

export interface PlainRouteConfiguration {
  readonly kind: "plain";
  readonly adapterVersion: PlatformAdapterVersion;
  readonly configurationRevision: PlatformConfigurationRevision;
  readonly route: RouteEvidence;
  readonly profile: PlainTerminalProfile;
}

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

export type PlatformRouteConfiguration =
  | PlainRouteConfiguration
  | PosixTtyRouteConfiguration
  | ConptyRouteConfiguration;

interface ParsedCommonConfiguration {
  readonly adapterVersion: string;
  readonly configurationRevision: string;
  readonly route: RouteEvidence;
}

interface ParsedPosixTtyRoute extends ParsedCommonConfiguration {
  readonly kind: "posix-tty";
  readonly profile: PosixTtyProfile;
}

interface ParsedPlainRoute extends ParsedCommonConfiguration {
  readonly kind: "plain";
  readonly profile: PlainTerminalProfile;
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

export interface PlainOpenPlan {
  readonly kind: "open-plain";
  readonly revision: PlatformConfigurationRevision;
  readonly routeId: string;
  readonly routeGeneration: string;
  readonly profile: PlainTerminalProfile;
}

export interface ConptyOpenPlan {
  readonly kind: "open-conpty";
  readonly revision: PlatformConfigurationRevision;
  readonly routeId: string;
  readonly routeGeneration: string;
  readonly profile: ConptyAnsiVtProfile;
  readonly build: ConptyBuildConfiguration;
}

export type PlatformOpenPlan = PlainOpenPlan | PosixTtyOpenPlan | ConptyOpenPlan;

export interface PosixTtyTeardownPlan {
  readonly kind: "close-posix-tty-handle";
  readonly revision: PlatformConfigurationRevision;
  readonly routeId: string;
  readonly routeGeneration: string;
}

export interface PlainTeardownPlan {
  readonly kind: "close-plain-handle";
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

export type PlatformTeardownPlan = PlainTeardownPlan | PosixTtyTeardownPlan | ConptyTeardownPlan;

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

export const PLAIN_ADAPTER: PlatformAdapter = Object.freeze({
  kind: "plain",
  version: ADAPTER_VERSION,
  validate: validatePlainRoute,
});

export const CONPTY_ADAPTER: PlatformAdapter = Object.freeze({
  kind: "conpty",
  version: ADAPTER_VERSION,
  validate: validateConptyRoute,
});

const PLATFORM_ADAPTERS = Object.freeze({
  conpty: CONPTY_ADAPTER,
  plain: PLAIN_ADAPTER,
  posixTty: POSIX_TTY_ADAPTER,
});

export function selectPlatformProfile(input: unknown): PlatformProfileSelection {
  return selectPlatformProfileFromAdapters(input, PLATFORM_ADAPTERS);
}

/**
 * Accept only a closed plain data record for caller-provided dimensions.
 * Stream objects are read through `readStreamDimensions` below because Node's
 * TTY streams can be proxied and do not have a plain-record prototype.
 */
export function parseTerminalDimensions(value: unknown): TerminalDimensions | null {
  if (
    !isRecord(value) ||
    !hasExactOwnDataProperties(value, ["columns", "rows"]) ||
    !isPositiveDimension(value.columns) ||
    !isPositiveDimension(value.rows)
  ) {
    return null;
  }
  return Object.freeze({ columns: value.columns, rows: value.rows });
}

/** Read a positive viewport pair from an injected stream without trusting it. */
export function readStreamDimensions(value: unknown): TerminalDimensions | null {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) {
    return null;
  }
  try {
    const columns = Reflect.get(value, "columns") as unknown;
    const rows = Reflect.get(value, "rows") as unknown;
    if (!isPositiveDimension(columns) || !isPositiveDimension(rows)) return null;
    return Object.freeze({ columns, rows });
  } catch {
    return null;
  }
}

function isPositiveDimension(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function isPosixProfileSelectionConsistent(selection: PlatformProfileSelection): boolean {
  return isPosixProfileSelectionConsistentFromAdapters(selection, PLATFORM_ADAPTERS);
}

export {
  createPlatformRouteConfiguration,
  createPlatformRouteEvidence,
  isEncoderProfileCompatibleWithSelection,
};

function validatePlainRoute(configuration: unknown): PlatformAdapterValidation {
  const parsed = parsePlainRoute(configuration);
  if (parsed instanceof PlatformAdapterError) return refusal(parsed);
  if (parsed.adapterVersion !== ADAPTER_VERSION) {
    return refusal(
      new PlatformAdapterError(
        "SYTUI_PLATFORM_VERSION_UNSUPPORTED",
        `plain adapter version ${ADAPTER_VERSION}`,
        "an unsupported plain adapter version",
        "select a supported plain adapter version",
      ),
    );
  }
  return acceptance({
    kind: "plain",
    route: parsed.route,
    profile: parsed.profile,
    open: Object.freeze({
      kind: "open-plain",
      revision: CONFIGURATION_REVISION,
      routeId: parsed.route.routeId,
      routeGeneration: parsed.route.routeGeneration,
      profile: parsed.profile,
    }),
    teardown: Object.freeze({
      kind: "close-plain-handle",
      revision: CONFIGURATION_REVISION,
      routeId: parsed.route.routeId,
      routeGeneration: parsed.route.routeGeneration,
    }),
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
  if (common.route.topology.some((hop) => hop.kind === "conpty")) {
    return configurationFailure(
      "POSIX TTY route evidence without a ConPTY hop",
      "route evidence containing a ConPTY hop",
    );
  }
  const profile = parsePosixProfile(configuration.profile);
  if (profile instanceof PlatformAdapterError) return profile;
  return Object.freeze({ kind: "posix-tty", ...common, profile });
}

function parsePlainRoute(configuration: unknown): ParsedPlainRoute | PlatformAdapterError {
  if (
    !isRecord(configuration) ||
    !hasExactOwnDataProperties(configuration, [
      "adapterVersion",
      "configurationRevision",
      "kind",
      "profile",
      "route",
    ]) ||
    configuration.kind !== "plain"
  ) {
    return configurationFailure("a plain terminal route configuration", "a different route kind");
  }
  const common = parseCommonConfiguration(configuration);
  if (common instanceof PlatformAdapterError) return common;
  if (common.route.topology.some((hop) => hop.kind === "conpty")) {
    return configurationFailure(
      "plain route evidence without a ConPTY hop",
      "route evidence containing a ConPTY hop",
    );
  }
  const profile = parsePlainProfile(configuration.profile);
  if (profile instanceof PlatformAdapterError) return profile;
  return Object.freeze({ kind: "plain", ...common, profile });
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
  const route = parseRouteEvidence(value.route, configurationFailure);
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

function parsePlainProfile(value: unknown): PlainTerminalProfile | PlatformAdapterError {
  if (
    !isRecord(value) ||
    !hasExactOwnDataProperties(value, ["kind", "revision"]) ||
    value.kind !== "plain" ||
    value.revision !== CONFIGURATION_REVISION
  ) {
    return configurationFailure(
      "a versioned plain terminal profile",
      "an invalid plain terminal profile",
    );
  }
  return Object.freeze({ kind: "plain", revision: CONFIGURATION_REVISION });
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

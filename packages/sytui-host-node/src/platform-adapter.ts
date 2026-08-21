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

const ADAPTER_VERSION = "0.1";
const CONFIGURATION_REVISION = "0.1";
const MINIMUM_CONPTY_BUILD = 17_763;

export type PlatformAdapterKind = "conpty" | "plain" | "posix-tty";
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
  readonly profile: PlatformEncoderProfile;
  readonly rawMode: boolean;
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

const ANSI_MODES = Object.freeze({
  alternateScreen: false,
  bracketedPaste: false,
  cursor: false,
  mouse: false,
});

const LINUX_MODES = Object.freeze({
  alternateScreen: false,
  bracketedPaste: false,
  cursor: true,
  mouse: true,
});

const SCREEN_MODES = Object.freeze({
  alternateScreen: true,
  bracketedPaste: false,
  cursor: true,
  mouse: true,
});

const TMUX_MODES = Object.freeze({
  alternateScreen: true,
  bracketedPaste: true,
  cursor: true,
  mouse: true,
});

const VT100_MODES = Object.freeze({
  alternateScreen: false,
  bracketedPaste: false,
  cursor: false,
  mouse: false,
});

const POSIX_PLATFORMS = new Set<string>([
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
 * A caller must provide a known terminal family and raw-mode capability before
 * a POSIX route is selected. Windows likewise requires an observed ConPTY
 * build. Missing or unsafe evidence falls back to control-free output. A
 * `NO_COLOR` request only annotates the encoder profile; it does not discard a
 * usable interactive route.
 */
export function selectPlatformProfile(input: unknown): PlatformProfileSelection {
  const evidence = parseProfileSelectionInput(input);
  if (evidence === null) return plainSelection();

  if (
    evidence.inputIsTTY !== true ||
    evidence.outputIsTTY !== true ||
    evidence.rawModeAvailable !== true ||
    (evidence.noColor !== undefined && typeof evidence.noColor !== "boolean")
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
        profile: encoderProfile({ kind: "ansi" }, evidence.noColor === true),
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
  const profile = posixProfile(evidence.term);
  if (profile === null) return plainSelection();
  return Object.freeze({
    kind: "posix-tty",
    adapter: POSIX_TTY_ADAPTER,
    profile: encoderProfile({ kind: "terminfo", name: evidence.term }, evidence.noColor === true),
    rawMode: true,
    modes: profile.modes,
  });
}

export function createPlatformRouteEvidence(
  selection: PlatformProfileSelection,
  routeGeneration = "1",
): RouteEvidence {
  const conpty = selection.kind === "conpty";
  return Object.freeze({
    routeId: "sytui-node-terminal",
    routeGeneration,
    observedAt: "0",
    topology: Object.freeze([
      Object.freeze({
        kind: conpty ? ("conpty" as const) : ("terminal" as const),
        name: conpty ? "conpty" : "stdio",
        version: "0.1",
        configurationHash: "0".repeat(64),
      }),
    ]),
  });
}

export function createPlatformRouteConfiguration(
  route: RouteEvidence,
  selection: PlatformProfileSelection,
  conptyBuild?: ConptyBuildConfiguration,
): PlatformRouteConfiguration | null {
  const common = {
    adapterVersion: ADAPTER_VERSION,
    configurationRevision: CONFIGURATION_REVISION,
    route,
  } as const;
  if (selection.kind === "plain") {
    return { ...common, kind: "plain", profile: { kind: "plain", revision: "0.1" } };
  }
  if (selection.kind === "conpty") {
    if (conptyBuild === undefined) return null;
    return {
      ...common,
      kind: "conpty",
      profile: { kind: "conpty-ansi-vt", revision: CONFIGURATION_REVISION },
      build: conptyBuild,
      teardown: { kind: "close-pseudoconsole-handle", revision: CONFIGURATION_REVISION },
    };
  }
  if (selection.profile.kind !== "terminfo") return null;
  return {
    ...common,
    kind: "posix-tty",
    profile: {
      kind: "posix-tty",
      revision: CONFIGURATION_REVISION,
      terminfoProfile: selection.profile.name,
    },
  };
}

export function isEncoderProfileCompatibleWithSelection(
  profile: EncoderProfile,
  selection: PlatformProfileSelection,
): boolean {
  if (selection.kind === "plain") return profile.kind === "plain";
  if (selection.profile.noColor === true && profile.kind !== "plain" && profile.noColor !== true) {
    return false;
  }
  return (
    profile.kind !== "terminfo" ||
    (selection.profile.kind === "terminfo" && profile.name === selection.profile.name)
  );
}

export function isPosixProfileSelectionConsistent(selection: PlatformProfileSelection): boolean {
  if (selection.kind !== "posix-tty" || !selection.rawMode) return false;
  if (selection.profile.kind !== "terminfo") return false;
  const expected = selectPlatformProfile({
    inputIsTTY: true,
    noColor: selection.profile.noColor === true,
    outputIsTTY: true,
    platform: "posix",
    rawModeAvailable: true,
    term: selection.profile.name,
  });
  return (
    expected.kind === "posix-tty" &&
    sameEncoderProfileIdentity(expected.profile, selection.profile) &&
    sameTerminalModes(expected.modes, selection.modes)
  );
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

  const allowed = new Set<string>([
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
    adapter: PLAIN_ADAPTER,
    profile: Object.freeze({ kind: "plain" }),
    rawMode: false,
    modes: PLAIN_MODES,
  });
}

function encoderProfile(profile: EncoderProfile, noColor: boolean): PlatformEncoderProfile {
  return Object.freeze(noColor ? { ...profile, noColor: true } : profile);
}

function sameEncoderProfileIdentity(left: EncoderProfile, right: EncoderProfile): boolean {
  if (left.kind !== right.kind || noColorValue(left) !== noColorValue(right)) return false;
  return left.kind !== "terminfo" || right.kind !== "terminfo" || left.name === right.name;
}

function noColorValue(profile: EncoderProfile): boolean {
  return profile.kind !== "plain" && profile.noColor === true;
}

function sameTerminalModes(
  left: PlatformProfileSelection["modes"],
  right: PlatformProfileSelection["modes"],
): boolean {
  return (
    left.alternateScreen === right.alternateScreen &&
    left.bracketedPaste === right.bracketedPaste &&
    left.cursor === right.cursor &&
    left.mouse === right.mouse
  );
}

interface PosixTerminalProfile {
  readonly modes:
    | typeof ANSI_MODES
    | typeof INTERACTIVE_MODES
    | typeof LINUX_MODES
    | typeof SCREEN_MODES
    | typeof TMUX_MODES
    | typeof VT100_MODES;
}

function posixProfile(term: string): PosixTerminalProfile | null {
  const normalized = term.toLowerCase();
  if (
    terminalFamily(normalized, "xterm") ||
    terminalFamily(normalized, "kitty") ||
    terminalFamily(normalized, "iterm")
  ) {
    return { modes: INTERACTIVE_MODES };
  }
  if (terminalFamily(normalized, "tmux")) return { modes: TMUX_MODES };
  if (terminalFamily(normalized, "screen")) return { modes: SCREEN_MODES };
  if (terminalFamily(normalized, "linux")) return { modes: LINUX_MODES };
  if (terminalFamily(normalized, "ansi")) return { modes: ANSI_MODES };
  if (terminalFamily(normalized, "vt100")) return { modes: VT100_MODES };
  return null;
}

function terminalFamily(term: string, family: string): boolean {
  return term === family || term.startsWith(`${family}-`) || term.startsWith(`${family}.`);
}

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

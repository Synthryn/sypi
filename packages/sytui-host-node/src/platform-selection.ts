import type { RouteEvidence } from "@sytui/spec";

import type { EncoderProfile } from "./encoder.ts";
import type {
  ConptyBuildConfiguration,
  PlatformModeCapabilities,
  PlatformAdapter,
  PlatformEncoderProfile,
  PlatformMouseCapturePolicy,
  PlatformProfileSelection,
  PlatformRouteHint,
  PlatformRouteConfiguration,
} from "./platform-adapter.ts";
import {
  isPlatformIdentifier,
  isRecord,
  isSupportedConptyBuild,
} from "./platform-adapter-validation.ts";

const ADAPTER_VERSION = "0.1";
const CONFIGURATION_REVISION = "0.1";

interface PlatformAdapterSet {
  readonly conpty: PlatformAdapter;
  readonly plain: PlatformAdapter;
  readonly posixTty: PlatformAdapter;
}

const PLAIN_MODES = Object.freeze({
  alternateScreen: false,
  bracketedPaste: false,
  cursor: false,
  mouse: false,
});

const DIRECT_MODES = Object.freeze({
  alternateScreen: true,
  bracketedPaste: true,
  cursor: true,
  mouse: true,
});

// A multiplexer or SSH session is an active route peer. These modes are the
// portable floor until a route-scoped probe or explicit caller evidence says
// that a stronger mode is available.
const MUX_MODES = Object.freeze({
  alternateScreen: true,
  bracketedPaste: false,
  cursor: true,
  mouse: false,
});

const SSH_MODES = Object.freeze({
  alternateScreen: true,
  bracketedPaste: false,
  cursor: true,
  mouse: false,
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
  mouse: false,
});

const SCREEN_MODES = Object.freeze({
  alternateScreen: true,
  bracketedPaste: false,
  cursor: true,
  mouse: false,
});

const WINDOWS_MODES = Object.freeze({
  alternateScreen: true,
  bracketedPaste: false,
  cursor: true,
  mouse: false,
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
 * usable interactive route. Multiplexer and SSH hints deliberately select a
 * smaller mode floor: `$TERM` and identity strings do not prove that an
 * intermediate route forwards optional controls.
 */
export function selectPlatformProfileFromAdapters(
  input: unknown,
  adapters: PlatformAdapterSet,
): PlatformProfileSelection {
  const evidence = parseProfileSelectionInput(input);
  if (evidence === null) return plainSelection(adapters.plain);

  const route = isPlatformRouteHint(evidence.route) ? evidence.route : undefined;

  if (
    evidence.inputIsTTY !== true ||
    evidence.outputIsTTY !== true ||
    evidence.rawModeAvailable !== true ||
    (evidence.noColor !== undefined && typeof evidence.noColor !== "boolean") ||
    (evidence.route !== undefined && !isPlatformRouteHint(evidence.route))
  ) {
    return plainSelection(adapters.plain, route);
  }
  if (route === "pipe") return plainSelection(adapters.plain, route);
  if (typeof evidence.term === "string" && evidence.term.toLowerCase() === "dumb") {
    return plainSelection(adapters.plain, route);
  }
  if (evidence.platform === "win32") {
    if (isSupportedConptyBuild(evidence.conptyBuild)) {
      return withRoute(
        {
          kind: "conpty",
          adapter: adapters.conpty,
          profile: encoderProfile({ kind: "ansi" }, evidence.noColor === true),
          rawMode: true,
          modes: applyMouseCapturePolicy(
            applyModeCapabilities(WINDOWS_MODES, evidence.capabilities, route),
            evidence.mouseCapture,
          ),
        },
        route,
        evidence.mouseCapture,
      );
    }
    return plainSelection(adapters.plain, route);
  }
  if (
    !isPlatformIdentifier(evidence.term) ||
    typeof evidence.platform !== "string" ||
    !POSIX_PLATFORMS.has(evidence.platform)
  ) {
    return plainSelection(adapters.plain, route);
  }
  const profile = posixProfile(evidence.term, route);
  if (profile === null) return plainSelection(adapters.plain, route);
  return withRoute(
    {
      kind: "posix-tty",
      adapter: adapters.posixTty,
      profile: encoderProfile({ kind: "terminfo", name: evidence.term }, evidence.noColor === true),
      rawMode: true,
      modes: applyMouseCapturePolicy(
        applyModeCapabilities(profile.modes, evidence.capabilities, profile.route),
        evidence.mouseCapture,
      ),
    },
    profile.route,
    evidence.mouseCapture,
  );
}

export function createPlatformRouteEvidence(
  selection: PlatformProfileSelection,
  routeGeneration = "1",
): RouteEvidence {
  const conpty = selection.kind === "conpty";
  const route = selection.route;
  const hop = conpty ? { kind: "conpty" as const, name: "conpty" } : routeHop(route);
  return Object.freeze({
    routeId: "sytui-node-terminal",
    routeGeneration,
    observedAt: "0",
    topology: Object.freeze([
      Object.freeze({
        kind: hop.kind,
        name: hop.name,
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

export function isPosixProfileSelectionConsistentFromAdapters(
  selection: PlatformProfileSelection,
  adapters: PlatformAdapterSet,
): boolean {
  if (selection.kind !== "posix-tty" || !selection.rawMode) return false;
  if (selection.profile.kind !== "terminfo") return false;
  const expected = selectPlatformProfileFromAdapters(
    {
      ...(selection.route === undefined ? {} : { route: selection.route }),
      ...(selection.mouseCapture === undefined ? {} : { mouseCapture: selection.mouseCapture }),
      inputIsTTY: true,
      noColor: selection.profile.noColor === true,
      outputIsTTY: true,
      platform: "posix",
      rawModeAvailable: true,
      term: selection.profile.name,
      capabilities: {
        ...selection.modes,
        ...(selection.route === undefined ? {} : { route: selection.route }),
      },
    },
    adapters,
  );
  return (
    expected.kind === "posix-tty" &&
    sameEncoderProfileIdentity(expected.profile, selection.profile) &&
    sameTerminalModes(expected.modes, selection.modes) &&
    expected.mouseCapture === selection.mouseCapture
  );
}

interface ProfileSelectionEvidence {
  readonly platform: unknown;
  readonly inputIsTTY: unknown;
  readonly outputIsTTY: unknown;
  readonly rawModeAvailable: unknown;
  readonly noColor: unknown;
  readonly term: unknown;
  readonly route: unknown;
  readonly capabilities: PlatformModeCapabilities | undefined;
  readonly mouseCapture: PlatformMouseCapturePolicy | undefined;
  readonly conptyBuild: unknown;
}

function parseProfileSelectionInput(value: unknown): ProfileSelectionEvidence | null {
  if (!isRecord(value)) return null;

  const allowed = new Set<string>([
    "conptyBuild",
    "dimensions",
    "inputIsTTY",
    "noColor",
    "outputIsTTY",
    "platform",
    "rawModeAvailable",
    "route",
    "term",
    "capabilities",
    "mouseCapture",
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
    const capabilities = parseModeCapabilities(properties.get("capabilities"));
    if (capabilities === null) return null;
    const mouseCapture = properties.get("mouseCapture");
    if (mouseCapture !== undefined && !isMouseCapturePolicy(mouseCapture)) return null;
    return {
      platform: properties.get("platform"),
      inputIsTTY: properties.get("inputIsTTY"),
      outputIsTTY: properties.get("outputIsTTY"),
      rawModeAvailable: properties.get("rawModeAvailable"),
      noColor: properties.get("noColor"),
      term: properties.get("term"),
      route: properties.get("route"),
      capabilities,
      mouseCapture,
      conptyBuild: properties.get("conptyBuild"),
    };
  } catch {
    return null;
  }
}

function plainSelection(
  adapter: PlatformAdapter,
  route?: PlatformRouteHint,
  mouseCapture?: PlatformMouseCapturePolicy,
): PlatformProfileSelection {
  return Object.freeze({
    kind: "plain",
    adapter,
    profile: Object.freeze({ kind: "plain" }),
    rawMode: false,
    ...(mouseCapture === undefined || mouseCapture === "auto" ? {} : { mouseCapture }),
    ...(route === undefined || route === "direct" ? {} : { route }),
    modes: PLAIN_MODES,
  });
}

function withRoute(
  selection: Omit<PlatformProfileSelection, "route">,
  route: PlatformRouteHint | undefined,
  mouseCapture?: PlatformMouseCapturePolicy,
): PlatformProfileSelection {
  return Object.freeze(
    route === undefined || route === "direct"
      ? mouseCapture === undefined || mouseCapture === "auto"
        ? selection
        : { ...selection, mouseCapture }
      : mouseCapture === undefined || mouseCapture === "auto"
        ? { ...selection, route }
        : { ...selection, mouseCapture, route },
  );
}

function isPlatformRouteHint(value: unknown): value is PlatformRouteHint {
  return (
    value === "direct" ||
    value === "pipe" ||
    value === "ssh" ||
    value === "tmux" ||
    value === "zellij" ||
    value === "screen"
  );
}

function parseModeCapabilities(value: unknown): PlatformModeCapabilities | null | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return null;
  const allowed = new Set<string>([
    "alternateScreen",
    "bracketedPaste",
    "cursor",
    "mouse",
    "route",
  ]);
  try {
    const prototype = Object.getPrototypeOf(value) as unknown;
    if (prototype !== Object.prototype && prototype !== null) return null;
    const keys = Reflect.ownKeys(value);
    if (keys.some((key) => typeof key !== "string" || !allowed.has(key))) return null;
    const parsed: Record<string, boolean | PlatformRouteHint> = {};
    for (const key of keys) {
      if (typeof key !== "string") return null;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      const descriptorValue: unknown = descriptor?.value;
      if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) {
        return null;
      }
      if (key === "route") {
        if (!isPlatformRouteHint(descriptorValue)) return null;
        parsed[key] = descriptorValue;
      } else {
        if (typeof descriptorValue !== "boolean") return null;
        parsed[key] = descriptorValue;
      }
    }
    return Object.freeze(parsed);
  } catch {
    return null;
  }
}

function applyModeCapabilities(
  modes: Readonly<PlatformProfileSelection["modes"]>,
  capabilities: PlatformModeCapabilities | undefined,
  route: PlatformRouteHint | undefined,
): PlatformProfileSelection["modes"] {
  if (capabilities === undefined || !capabilityRouteMatches(capabilities.route, route)) {
    return modes;
  }
  return Object.freeze({
    alternateScreen: capabilities.alternateScreen ?? modes.alternateScreen,
    bracketedPaste: capabilities.bracketedPaste ?? modes.bracketedPaste,
    cursor: capabilities.cursor ?? modes.cursor,
    mouse: capabilities.mouse ?? modes.mouse,
  });
}

function applyMouseCapturePolicy(
  modes: Readonly<PlatformProfileSelection["modes"]>,
  policy: PlatformMouseCapturePolicy | undefined,
): PlatformProfileSelection["modes"] {
  if (policy === undefined || policy === "auto" || policy === "capture") return modes;
  return Object.freeze({ ...modes, mouse: false });
}

function isMouseCapturePolicy(value: unknown): value is PlatformMouseCapturePolicy {
  return value === "auto" || value === "capture" || value === "passthrough";
}

function capabilityRouteMatches(
  capabilityRoute: PlatformRouteHint | undefined,
  route: PlatformRouteHint | undefined,
): boolean {
  if (route === undefined || route === "direct") {
    return capabilityRoute === undefined || capabilityRoute === "direct";
  }
  return capabilityRoute === route;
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
    | typeof DIRECT_MODES
    | typeof LINUX_MODES
    | typeof MUX_MODES
    | typeof SCREEN_MODES
    | typeof SSH_MODES
    | typeof VT100_MODES;
  readonly route?: PlatformRouteHint;
}

function posixProfile(
  term: string,
  route: PlatformRouteHint | undefined,
): PosixTerminalProfile | null {
  const normalized = term.toLowerCase();
  const inferredRoute = terminalRoute(normalized);
  const recognizedTerminalFamily = isRecognizedTerminalFamily(normalized, inferredRoute);
  if (route === "ssh") {
    return recognizedTerminalFamily ? { modes: SSH_MODES, route } : null;
  }
  if (route === "tmux" || route === "zellij") {
    return recognizedTerminalFamily ? { modes: MUX_MODES, route } : null;
  }
  if (route === "screen") {
    return recognizedTerminalFamily ? { modes: SCREEN_MODES, route } : null;
  }
  if (
    terminalFamily(normalized, "xterm") ||
    terminalFamily(normalized, "kitty") ||
    terminalFamily(normalized, "iterm")
  ) {
    return { modes: DIRECT_MODES };
  }
  // TERM names can provide a conservative mode floor, but they are identity
  // hints rather than route witnesses. Only an explicit route hint may appear
  // in the selected topology; this also keeps route:"direct" authoritative.
  if (inferredRoute === "tmux") return { modes: MUX_MODES };
  if (inferredRoute === "screen") return { modes: SCREEN_MODES };
  if (inferredRoute === "zellij") return { modes: MUX_MODES };
  if (terminalFamily(normalized, "linux")) return { modes: LINUX_MODES };
  if (terminalFamily(normalized, "ansi")) return { modes: ANSI_MODES };
  if (terminalFamily(normalized, "vt100")) return { modes: VT100_MODES };
  return null;
}

function isRecognizedTerminalFamily(
  term: string,
  inferredRoute: PlatformRouteHint | undefined,
): boolean {
  return (
    inferredRoute !== undefined ||
    terminalFamily(term, "xterm") ||
    terminalFamily(term, "kitty") ||
    terminalFamily(term, "iterm") ||
    terminalFamily(term, "linux") ||
    terminalFamily(term, "ansi") ||
    terminalFamily(term, "vt100")
  );
}

function terminalRoute(term: string): PlatformRouteHint | undefined {
  if (terminalFamily(term, "tmux")) return "tmux";
  if (terminalFamily(term, "screen")) return "screen";
  if (terminalFamily(term, "zellij")) return "zellij";
  return undefined;
}

function routeHop(route: PlatformRouteHint | undefined): Readonly<{
  readonly kind: "screen" | "ssh" | "terminal" | "tmux" | "zellij";
  readonly name: string;
}> {
  switch (route) {
    case "direct":
    case undefined:
      return { kind: "terminal", name: "stdio" };
    case "screen":
      return { kind: "screen", name: "screen" };
    case "ssh":
      return { kind: "ssh", name: "ssh" };
    case "tmux":
      return { kind: "tmux", name: "tmux" };
    case "zellij":
      return { kind: "zellij", name: "zellij" };
    case "pipe":
      return { kind: "terminal", name: "pipe" };
  }
}

function terminalFamily(term: string, family: string): boolean {
  return term === family || term.startsWith(`${family}-`) || term.startsWith(`${family}.`);
}

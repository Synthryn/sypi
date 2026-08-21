import type { RouteEvidence } from "@sytui/spec";

import type { EncoderProfile } from "./encoder.ts";
import type {
  ConptyBuildConfiguration,
  PlatformAdapter,
  PlatformEncoderProfile,
  PlatformProfileSelection,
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
export function selectPlatformProfileFromAdapters(
  input: unknown,
  adapters: PlatformAdapterSet,
): PlatformProfileSelection {
  const evidence = parseProfileSelectionInput(input);
  if (evidence === null) return plainSelection(adapters.plain);

  if (
    evidence.inputIsTTY !== true ||
    evidence.outputIsTTY !== true ||
    evidence.rawModeAvailable !== true ||
    (evidence.noColor !== undefined && typeof evidence.noColor !== "boolean")
  ) {
    return plainSelection(adapters.plain);
  }
  if (typeof evidence.term === "string" && evidence.term.toLowerCase() === "dumb") {
    return plainSelection(adapters.plain);
  }
  if (evidence.platform === "win32") {
    if (isSupportedConptyBuild(evidence.conptyBuild)) {
      return Object.freeze({
        kind: "conpty",
        adapter: adapters.conpty,
        profile: encoderProfile({ kind: "ansi" }, evidence.noColor === true),
        rawMode: true,
        modes: INTERACTIVE_MODES,
      });
    }
    return plainSelection(adapters.plain);
  }
  if (
    !isPlatformIdentifier(evidence.term) ||
    typeof evidence.platform !== "string" ||
    !POSIX_PLATFORMS.has(evidence.platform)
  ) {
    return plainSelection(adapters.plain);
  }
  const profile = posixProfile(evidence.term);
  if (profile === null) return plainSelection(adapters.plain);
  return Object.freeze({
    kind: "posix-tty",
    adapter: adapters.posixTty,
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

export function isPosixProfileSelectionConsistentFromAdapters(
  selection: PlatformProfileSelection,
  adapters: PlatformAdapterSet,
): boolean {
  if (selection.kind !== "posix-tty" || !selection.rawMode) return false;
  if (selection.profile.kind !== "terminfo") return false;
  const expected = selectPlatformProfileFromAdapters(
    {
      inputIsTTY: true,
      noColor: selection.profile.noColor === true,
      outputIsTTY: true,
      platform: "posix",
      rawModeAvailable: true,
      term: selection.profile.name,
    },
    adapters,
  );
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

function plainSelection(adapter: PlatformAdapter): PlatformProfileSelection {
  return Object.freeze({
    kind: "plain",
    adapter,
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

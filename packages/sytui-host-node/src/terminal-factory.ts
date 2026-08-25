import {
  createTerminalApp as createCoreTerminalApp,
  runTerminalApp as runCoreTerminalApp,
  type TerminalApp,
  type TerminalAppOptions,
  type TerminalAppRunReceipt,
} from "./app.ts";
import {
  createApp,
  type TerminalAppFacade,
  type TerminalAppFacadeOptions,
  type TerminalAppHostEnvironment,
} from "./facade.ts";
import {
  assembleNodeTerminalApp,
  type NodeTerminalApp,
  type NodeTerminalAppFactoryOptions,
  type NodeTerminalEnvironment,
  type TerminalAppFactoryOptions,
} from "./terminal-assembly.ts";
import type { StdioInputStream, StdioOutputStream } from "./stdio.ts";
import {
  DEFAULT_TERMINAL_DIMENSIONS,
  parseTerminalDimensions,
  readStreamDimensions,
  type PlatformModeCapabilities,
  type PlatformRouteHint,
} from "./platform-adapter.ts";
import { isFacadeOptions, validateFactoryOptions } from "./terminal-assembly-validation.ts";

export type {
  NodeTerminalApp,
  NodeTerminalAppAdvancedAssembly,
  NodeTerminalAppFactoryOptions,
  NodeTerminalEnvironment,
  TerminalAppFactoryOptions,
} from "./terminal-assembly.ts";

/**
 * Create a source-backed terminal app. Low-level TerminalApp options remain
 * accepted for compatibility; new application code should provide `source`,
 * `renderRoot`, and the explicit session witness.
 */
export function createTerminalApp<State, Root>(
  options: TerminalAppFactoryOptions<State, Root>,
): TerminalAppFacade<State, Root>;
export function createTerminalApp(options: TerminalAppOptions): TerminalApp;
export function createTerminalApp(
  options: TerminalAppOptions | TerminalAppFactoryOptions<unknown, unknown>,
): TerminalApp | TerminalAppFacade<unknown, unknown> {
  if (isFacadeOptions(options)) {
    return createFacadeApp(options, resolveFacadeEnvironment(options));
  }
  return createCoreTerminalApp(options);
}

/** Run a source-backed terminal app to its bounded terminal receipt. */
export function runTerminalApp<State, Root>(
  options: TerminalAppFactoryOptions<State, Root>,
): Promise<TerminalAppRunReceipt>;
export function runTerminalApp(options: TerminalAppOptions): Promise<TerminalAppRunReceipt>;
export function runTerminalApp(
  options: TerminalAppOptions | TerminalAppFactoryOptions<unknown, unknown>,
): Promise<TerminalAppRunReceipt> {
  if (isFacadeOptions(options)) {
    return createFacadeApp(options, resolveFacadeEnvironment(options)).run();
  }
  return runCoreTerminalApp(options);
}

/** Assemble and mount a source-backed app on the standard Node terminal path. */
export function createNodeTerminalApp<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
): NodeTerminalApp<State, Root> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const environment = resolveNodeEnvironment(options, input, output);
  const assemblyOptions = options.advanced === undefined ? { ...options, input, output } : options;
  return assembleNodeTerminalApp(
    assemblyOptions,
    (appOptions) => createFacadeApp(appOptions, environment),
    environment,
  );
}

/** Mount and run a standard Node terminal app until EOF or unavailability. */
export async function runNodeTerminalApp<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
): Promise<TerminalAppRunReceipt> {
  return createNodeTerminalApp(options).app.run();
}

function createFacadeApp<State, Root>(
  options: TerminalAppFactoryOptions<State, Root>,
  environment: TerminalAppHostEnvironment,
): TerminalAppFacade<State, Root> {
  return createApp(
    validateFactoryOptions({
      ...options,
      environment,
    }),
  );
}

function resolveFacadeEnvironment<State, Root>(
  options: TerminalAppFacadeOptions<State, Root>,
): TerminalAppHostEnvironment {
  return resolveHostEnvironment(options.environment, process.stdin, process.stdout);
}

function resolveNodeEnvironment<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
  input: StdioInputStream,
  output: StdioOutputStream,
): NodeTerminalEnvironment {
  const hostEnvironment = resolveHostEnvironment(options.environment, input, output);
  const inputSupportsRawMode = hasRawMode(input);
  const requestedRawMode = options.environment?.rawModeAvailable;
  const route = readRouteHint(hostEnvironment);
  const inputIsTTY = hostEnvironment.inputIsTTY ?? false;
  const outputIsTTY = hostEnvironment.outputIsTTY ?? false;
  const mouseCapture = options.mouseCapture ?? options.environment?.mouseCapture;
  const resizeSource = options.resizeSource ?? options.environment?.resizeSource;
  const dimensions =
    parseTerminalDimensions(options.dimensions) ??
    parseTerminalDimensions(options.environment?.dimensions) ??
    (outputIsTTY ? readStreamDimensions(output) : null) ??
    (inputIsTTY ? readStreamDimensions(input) : null) ??
    DEFAULT_TERMINAL_DIMENSIONS;
  return Object.freeze({
    ...(options.environment?.conptyBuild === undefined
      ? {}
      : { conptyBuild: options.environment.conptyBuild }),
    dimensions,
    inputIsTTY,
    noColor: hostEnvironment.noColor,
    outputIsTTY,
    platform: options.environment?.platform ?? process.platform,
    // An injected hint can only narrow the stream's real capability. Treating
    // an explicit `true` as proof without a setter would make the session claim
    // a raw-mode lease that the Node stream cannot restore.
    rawModeAvailable:
      requestedRawMode === undefined
        ? inputSupportsRawMode
        : isBooleanTrue(requestedRawMode) && inputSupportsRawMode,
    ...(resizeSource === undefined ? {} : { resizeSource }),
    ...(hostEnvironment.capabilities === undefined
      ? {}
      : { capabilities: hostEnvironment.capabilities }),
    ...(mouseCapture === undefined ? {} : { mouseCapture }),
    ...(hostEnvironment.term === undefined ? {} : { term: hostEnvironment.term }),
    ...(route === undefined ? {} : { route }),
  });
}

function hasRawMode(input: StdioInputStream): boolean {
  try {
    return typeof input.setRawMode === "function";
  } catch {
    return false;
  }
}

function isBooleanTrue(value: unknown): value is true {
  return value === true;
}

function resolveHostEnvironment(
  environment:
    | (TerminalAppHostEnvironment &
        Readonly<{
          readonly capabilities?: PlatformModeCapabilities;
          readonly route?: PlatformRouteHint;
        }>)
    | undefined,
  input: StdioInputStream,
  output: StdioOutputStream,
): TerminalAppHostEnvironment &
  Readonly<{
    readonly capabilities?: PlatformModeCapabilities;
    readonly route?: PlatformRouteHint;
  }> {
  const ambient = readAmbientEnvironment();
  try {
    const configuredInputIsTTY = environment?.inputIsTTY;
    const configuredNoColor = environment?.noColor;
    const configuredOutputIsTTY = environment?.outputIsTTY;
    const configuredRoute = environment?.route;
    const configuredTerm = environment?.term;
    if (
      !isOptionalBoolean(configuredInputIsTTY) ||
      !isOptionalBoolean(configuredNoColor) ||
      !isOptionalBoolean(configuredOutputIsTTY) ||
      (configuredRoute !== undefined && !isPlatformRouteHint(configuredRoute)) ||
      (configuredTerm !== undefined &&
        (typeof configuredTerm !== "string" || configuredTerm.length === 0))
    ) {
      return conservativeHostEnvironment(ambient);
    }
    return Object.freeze({
      inputIsTTY: configuredInputIsTTY ?? streamIsTTY(input),
      noColor: configuredNoColor ?? ambient.noColor,
      outputIsTTY: configuredOutputIsTTY ?? streamIsTTY(output),
      ...((configuredRoute ?? ambient.route) === undefined
        ? {}
        : { route: configuredRoute ?? ambient.route }),
      ...(environment?.capabilities === undefined
        ? {}
        : { capabilities: environment.capabilities }),
      ...(configuredTerm === undefined && ambient.term === undefined
        ? {}
        : { term: configuredTerm ?? ambient.term }),
    });
  } catch {
    return conservativeHostEnvironment(ambient);
  }
}

function conservativeHostEnvironment(
  ambient: Readonly<{
    readonly noColor: boolean;
    readonly route?: PlatformRouteHint;
    readonly term?: string;
  }>,
): TerminalAppHostEnvironment {
  return Object.freeze({
    inputIsTTY: false,
    noColor: ambient.noColor,
    outputIsTTY: false,
    ...(ambient.route === undefined ? {} : { route: ambient.route }),
    ...(ambient.term === undefined ? {} : { term: ambient.term }),
  });
}

function streamIsTTY(stream: StdioInputStream | StdioOutputStream): boolean {
  try {
    return stream.isTTY === true;
  } catch {
    return false;
  }
}

function isOptionalBoolean(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === "boolean";
}

function readAmbientEnvironment(): Readonly<{
  readonly noColor: boolean;
  readonly route?: PlatformRouteHint;
  readonly term?: string;
}> {
  const noColorValue = readEnvironmentValue("NO_COLOR");
  const term = readEnvironmentValue("TERM");
  const route = readAmbientRoute();
  return Object.freeze({
    noColor: typeof noColorValue === "string" && noColorValue.length > 0,
    ...(route === undefined ? {} : { route }),
    ...(typeof term === "string" ? { term } : {}),
  });
}

function readAmbientRoute(): PlatformRouteHint | undefined {
  if (hasAmbientValue("TMUX")) return "tmux";
  if (hasAmbientValue("ZELLIJ")) return "zellij";
  if (hasAmbientValue("STY")) return "screen";
  // SSH_TTY is present only for an allocated remote PTY. SSH_CONNECTION alone
  // also appears in non-interactive sessions and must not upgrade a pipe.
  if (hasAmbientValue("SSH_TTY")) return "ssh";
  return undefined;
}

function hasAmbientValue(key: "SSH_TTY" | "STY" | "TMUX" | "ZELLIJ"): boolean {
  const value = readEnvironmentValue(key);
  return typeof value === "string" && value.length > 0;
}

function readRouteHint(value: unknown): PlatformRouteHint | undefined {
  if (value === null || typeof value !== "object") return undefined;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, "route");
    const route =
      descriptor !== undefined && "value" in descriptor ? (descriptor.value as unknown) : undefined;
    return isPlatformRouteHint(route) ? route : undefined;
  } catch {
    return undefined;
  }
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

function readEnvironmentValue(
  key: "NO_COLOR" | "SSH_TTY" | "STY" | "TERM" | "TMUX" | "ZELLIJ",
): unknown {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(process.env, key);
    return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

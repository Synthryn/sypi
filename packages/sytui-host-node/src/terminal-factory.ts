import { validateContractValue, type ResourceProfile, type RouteEvidence } from "@sytui/spec";

import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";

import {
  createTerminalApp as createCoreTerminalApp,
  runTerminalApp as runCoreTerminalApp,
  TerminalAppError,
  type TerminalApp,
  type TerminalAppOptions,
  type TerminalAppRunReceipt,
} from "./app.ts";
import {
  createApp,
  runApp,
  type TerminalAppFacade,
  type TerminalAppFacadeOptions,
} from "./facade.ts";
import { CapabilityLedger } from "./capability.ts";
import { InputInteractionHost, type InputInteractionHostOptions } from "./interaction-host.ts";
import {
  NodeTerminalHost,
  type NodeHostClock,
  type NodeHostReadReceipt,
  type NodeHostTeardownScheduler,
  type NodeTerminalHandle,
  type NodeTerminalHostOptions,
} from "./host-node.ts";
import type { EncoderProfile } from "./encoder.ts";
import { InputParser } from "./input-parser.ts";
import { ModeLeaseManager, type TerminalMode } from "./mode-lease.ts";
import {
  PLAIN_ADAPTER,
  POSIX_TTY_ADAPTER,
  selectPlatformProfile,
  type ConptyBuildConfiguration,
  type PlatformAdapter,
  type PlatformProfileSelection,
  type PlatformRouteConfiguration,
} from "./platform-adapter.ts";
import { ProbeBroker } from "./probe.ts";
import { SerializedWriter } from "./writer.ts";
import {
  createStdioTerminal,
  type StdioInputStream,
  type StdioOutputStream,
  type StdioTerminal,
} from "./stdio.ts";
import { TerminalSession, type SessionParser } from "./session.ts";

/**
 * The public app factory keeps the host lifecycle explicit while making the
 * source/facade path the familiar application entry point. The session is
 * injected as a lifecycle witness: callers must construct the host with the
 * same new session and must not reuse either object after opening it.
 */
export interface TerminalAppFactoryOptions<State, Root> extends TerminalAppFacadeOptions<
  State,
  Root
> {
  readonly session: TerminalSession;
}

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
    return createApp(validateFactoryOptions(options));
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
    return runApp(validateFactoryOptions(options));
  }
  return runCoreTerminalApp(options);
}

/** Environment facts used to choose the safest standard Node terminal route. */
export interface NodeTerminalEnvironment {
  readonly conptyBuild?: ConptyBuildConfiguration;
  readonly inputIsTTY?: boolean;
  readonly noColor?: boolean;
  readonly outputIsTTY?: boolean;
  readonly platform?: string;
  readonly rawModeAvailable?: boolean;
  readonly term?: string;
}

/**
 * Options for the high-level Node entry point.
 *
 * With no lifecycle overrides this assembles a real stdio handle, parser,
 * writer, session, capability ledger, probe broker, interaction host, and
 * platform route. The override fields are deliberately concrete SyTUI
 * classes/interfaces so advanced hosts can replace one boundary without
 * making a structural fake host look like a supported runtime.
 */
export interface NodeTerminalAppFactoryOptions<State, Root> extends Omit<
  TerminalAppFacadeOptions<State, Root>,
  "host" | "interaction" | "profile"
> {
  readonly adapter?: PlatformAdapter;
  readonly capabilities?: CapabilityLedger;
  readonly clock?: NodeHostClock;
  readonly environment?: NodeTerminalEnvironment;
  readonly handle?: NodeTerminalHandle;
  readonly host?: NodeTerminalHost;
  readonly initialModes?: readonly TerminalMode[];
  readonly input?: StdioInputStream;
  readonly interaction?: InputInteractionHost;
  readonly interactionOptions?: InputInteractionHostOptions;
  readonly onRead?: (receipt: NodeHostReadReceipt) => void;
  readonly output?: StdioOutputStream;
  readonly parser?: SessionParser;
  readonly platformSelection?: PlatformProfileSelection;
  readonly profile?: EncoderProfile;
  readonly probes?: ProbeBroker;
  readonly rawMode?: boolean;
  readonly route?: RouteEvidence;
  readonly routeConfiguration?: PlatformRouteConfiguration;
  readonly routeGeneration?: string;
  readonly session?: TerminalSession;
  readonly stdio?: StdioTerminal;
  readonly surfaceId?: string;
  readonly teardown?: Readonly<{
    readonly scheduler: NodeHostTeardownScheduler;
    readonly timeoutMs: number;
  }>;
  readonly writer?: SerializedWriter;
}

/** The complete standard assembly returned by the high-level Node factory. */
export interface NodeTerminalApp<State, Root> {
  readonly adapter: PlatformAdapter;
  readonly app: TerminalAppFacade<State, Root>;
  readonly capabilities: CapabilityLedger;
  readonly host: NodeTerminalHost;
  readonly interaction: InputInteractionHost;
  readonly probes: ProbeBroker;
  readonly selection: PlatformProfileSelection;
  readonly session: TerminalSession;
  readonly stdio: StdioTerminal | null;
  readonly writer: SerializedWriter;
}

/**
 * Assemble and mount a source-backed app on the standard Node terminal path.
 * The returned object exposes the assembled boundaries for diagnostics and
 * adapter work while `app` remains the ordinary facade used by applications.
 */
export function createNodeTerminalApp<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
): NodeTerminalApp<State, Root> {
  const selection = options.platformSelection ?? selectPlatformProfile(environmentInput(options));
  const route = options.route ?? defaultRoute(selection, options.routeGeneration);
  const stdio =
    options.stdio ??
    createStdioTerminal({
      ...(options.input === undefined ? {} : { input: options.input }),
      modes: selection.modes,
      ...(options.output === undefined ? {} : { output: options.output }),
      rawMode: selection.rawMode && (options.rawMode ?? true),
    });
  const adapter = options.adapter ?? selection.adapter ?? fallbackAdapter(selection);
  const routeConfiguration =
    options.routeConfiguration ?? defaultRouteConfiguration(route, selection, options.environment);
  const capabilities =
    options.capabilities ??
    new CapabilityLedger({
      route: route.routeId,
      routeGeneration: route.routeGeneration,
    });
  const parser = options.parser ?? new InputParser({ routeGeneration: route.routeGeneration });
  const writer = options.writer ?? new SerializedWriter(stdio.sink);
  const session =
    options.session ??
    new TerminalSession({
      initialModes: options.initialModes ?? defaultInitialModes(selection),
      modes: new ModeLeaseManager(),
      parser,
      routeGeneration: route.routeGeneration,
      surfaceId: options.surfaceId ?? "sytui-node-terminal",
      writer,
    });
  const probes = options.probes ?? createProbeBroker(capabilities);
  const host =
    options.host ??
    createHost({
      adapter,
      capabilities,
      clock: options.clock ?? { now: () => Date.now() },
      handle: options.handle ?? stdio.handle,
      ...(options.onRead === undefined ? {} : { onRead: options.onRead }),
      probes,
      route: routeConfiguration,
      session,
      teardown: options.teardown ?? {
        scheduler: defaultTeardownScheduler(),
        timeoutMs: 5_000,
      },
    });
  const interaction = options.interaction ?? createInteraction(options.interactionOptions);
  const app = createTerminalApp({
    host,
    interaction,
    profile: options.profile ?? selection.profile,
    renderRoot: options.renderRoot,
    resourceProfile: options.resourceProfile,
    session,
    source: options.source,
  });
  return Object.freeze({
    adapter,
    app,
    capabilities,
    host,
    interaction,
    probes,
    selection,
    session,
    stdio: options.stdio === undefined ? stdio : options.stdio,
    writer,
  });
}

/** Mount and run a standard Node terminal app until EOF or unavailability. */
export async function runNodeTerminalApp<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
): Promise<TerminalAppRunReceipt> {
  return createNodeTerminalApp(options).app.run();
}

function environmentInput<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
): Readonly<{
  readonly conptyBuild?: ConptyBuildConfiguration;
  readonly inputIsTTY: boolean;
  readonly noColor?: boolean;
  readonly outputIsTTY: boolean;
  readonly platform: string;
  readonly rawModeAvailable: boolean;
  readonly term?: string;
}> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const environment = options.environment ?? {};
  const outputIsTTY = environment.outputIsTTY ?? output.isTTY === true;
  const ambientNoColor = process.env.NO_COLOR !== undefined;
  const ambientTerm = process.env.TERM;
  return {
    ...(environment.conptyBuild === undefined ? {} : { conptyBuild: environment.conptyBuild }),
    inputIsTTY: environment.inputIsTTY ?? input.isTTY ?? outputIsTTY,
    noColor: environment.noColor ?? ambientNoColor,
    outputIsTTY,
    platform: environment.platform ?? process.platform,
    rawModeAvailable: environment.rawModeAvailable ?? input.setRawMode !== undefined,
    ...(environment.term === undefined && ambientTerm === undefined
      ? {}
      : { term: environment.term ?? ambientTerm }),
  };
}

function defaultRoute(selection: PlatformProfileSelection, routeGeneration = "1"): RouteEvidence {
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

function defaultRouteConfiguration(
  route: RouteEvidence,
  selection: PlatformProfileSelection,
  environment: NodeTerminalEnvironment | undefined,
): PlatformRouteConfiguration {
  if (selection.kind === "plain") {
    return {
      kind: "plain",
      adapterVersion: "0.1",
      configurationRevision: "0.1",
      route,
      profile: { kind: "plain", revision: "0.1" },
    };
  }
  if (selection.kind === "conpty" && environment?.conptyBuild !== undefined) {
    return {
      kind: "conpty",
      adapterVersion: "0.1",
      configurationRevision: "0.1",
      route,
      profile: { kind: "conpty-ansi-vt", revision: "0.1" },
      build: environment.conptyBuild,
      teardown: { kind: "close-pseudoconsole-handle", revision: "0.1" },
    };
  }
  return {
    kind: "posix-tty",
    adapterVersion: "0.1",
    configurationRevision: "0.1",
    route,
    profile: {
      kind: "posix-tty",
      revision: "0.1",
      terminfoProfile: selection.profile.kind === "terminfo" ? selection.profile.name : "ansi",
    },
  };
}

function fallbackAdapter(selection: PlatformProfileSelection): PlatformAdapter {
  return selection.kind === "plain" ? PLAIN_ADAPTER : POSIX_TTY_ADAPTER;
}

function defaultInitialModes(selection: PlatformProfileSelection): readonly TerminalMode[] {
  if (selection.kind === "plain") return [];
  const modes: TerminalMode[] = ["raw"];
  if (selection.modes.alternateScreen) modes.push("alternate-screen");
  if (selection.modes.cursor) modes.push("cursor");
  return modes;
}

function createProbeBroker(capabilities: CapabilityLedger): ProbeBroker {
  return new ProbeBroker({
    ledger: capabilities,
    parserLeases: {
      acquire(context) {
        return Object.freeze({ ...context, release: () => undefined });
      },
    },
    querySink: { send: () => undefined },
  });
}

function createInteraction(options: InputInteractionHostOptions | undefined): InputInteractionHost {
  return new InputInteractionHost(
    options ?? {
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    },
  );
}

function defaultTeardownScheduler(): NodeHostTeardownScheduler {
  return {
    schedule(timeoutMs) {
      let resolveExpired: (() => void) | null = null;
      const expired = new Promise<void>((resolve) => {
        resolveExpired = resolve;
      });
      const timer = setTimeout(() => resolveExpired?.(), timeoutMs);
      return Object.freeze({
        expired,
        cancel: () => clearTimeout(timer),
      });
    },
  };
}

function createHost(
  options: NodeTerminalHostOptions &
    Readonly<{ readonly onRead?: (receipt: NodeHostReadReceipt) => void }>,
): NodeTerminalHost {
  const { onRead, ...hostOptions } = options;
  if (onRead === undefined) return new NodeTerminalHost(hostOptions);
  return new ObservingNodeTerminalHost({ ...hostOptions, onRead });
}

class ObservingNodeTerminalHost extends NodeTerminalHost {
  readonly #onRead: (receipt: NodeHostReadReceipt) => void;

  constructor(
    options: NodeTerminalHostOptions &
      Readonly<{ readonly onRead: (receipt: NodeHostReadReceipt) => void }>,
  ) {
    super(options);
    this.#onRead = options.onRead;
  }

  override async read(): Promise<NodeHostReadReceipt> {
    const receipt = await super.read();
    this.#onRead(receipt);
    return receipt;
  }
}

function validateFactoryOptions<State, Root>(
  options: TerminalAppFactoryOptions<State, Root>,
): TerminalAppFactoryOptions<State, Root> {
  if (!(options.host instanceof NodeTerminalHost)) {
    throw factoryError("an injected NodeTerminalHost", "a different host value");
  }
  if (!(options.interaction instanceof InputInteractionHost)) {
    throw factoryError("an injected InputInteractionHost", "a different interaction value");
  }
  if (!(options.session instanceof TerminalSession)) {
    throw factoryError("an injected TerminalSession", "a different session value");
  }
  const hostSnapshot = options.host.snapshot;
  const sessionSnapshot = options.session.snapshot;
  if (hostSnapshot.state !== "new") {
    throw factoryError("a new terminal host", hostSnapshot.state);
  }
  if (sessionSnapshot.state !== "new") {
    throw factoryError("a new terminal session", sessionSnapshot.state);
  }
  if (
    hostSnapshot.session.surfaceId !== sessionSnapshot.surfaceId ||
    hostSnapshot.session.surfaceKind !== sessionSnapshot.surfaceKind ||
    hostSnapshot.session.routeGeneration !== sessionSnapshot.routeGeneration
  ) {
    throw factoryError(
      "a host and session with matching lifecycle identity",
      "mismatched session inputs",
    );
  }
  validateEncoderProfile(options.profile);
  validateResourceProfile(options.resourceProfile);
  if (typeof options.renderRoot !== "function") {
    throw factoryError("a renderRoot function", typeof options.renderRoot);
  }
  if (
    typeof options.source !== "object" ||
    options.source === null ||
    typeof options.source.getSnapshot !== "function" ||
    typeof options.source.render !== "function" ||
    typeof options.source.subscribe !== "function"
  ) {
    throw factoryError("a complete terminal app source", "an incomplete source value");
  }
  return options;
}

function validateEncoderProfile(profile: EncoderProfile): void {
  if (!isRecord(profile) || typeof profile.kind !== "string") {
    throw factoryError("a plain, ANSI, or terminfo encoder profile", "an invalid profile");
  }
  if (profile.kind === "plain") return;
  if (profile.kind === "ansi") {
    if (profile.osc8 !== undefined && typeof profile.osc8 !== "boolean") {
      throw factoryError("an ANSI profile with a boolean osc8 option", "an invalid osc8 option");
    }
    return;
  }
  if (
    profile.kind === "terminfo" &&
    typeof profile.name === "string" &&
    profile.name.length > 0 &&
    profile.name.length <= 128 &&
    !hasControlCharacter(profile.name)
  ) {
    if (profile.osc8 !== undefined && typeof profile.osc8 !== "boolean") {
      throw factoryError("a terminfo profile with a boolean osc8 option", "an invalid osc8 option");
    }
    return;
  }
  throw factoryError("a bounded terminfo profile", "an invalid terminfo profile");
}

function validateResourceProfile(profile: ResourceProfile): void {
  const result = validateContractValue("ResourceProfile", profile);
  if (result.ok) return;
  throw factoryError("a valid ResourceProfile contract", "an invalid resource profile");
}

function isFacadeOptions(
  options: TerminalAppOptions | TerminalAppFactoryOptions<unknown, unknown>,
): options is TerminalAppFactoryOptions<unknown, unknown> {
  return (
    isRecord(options) && ("source" in options || "renderRoot" in options || "session" in options)
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code !== undefined && (code <= 0x1f || code === 0x7f)) return true;
  }
  return false;
}

function factoryError(expected: string, received: string): TerminalAppError {
  return new TerminalAppError(
    "SYTUI_APP_INVALID_STATE",
    expected,
    received,
    "inject a fresh validated host, interaction host, profile, session, and source",
  );
}

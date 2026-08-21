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
  createPlatformRouteConfiguration,
  createPlatformRouteEvidence,
  isEncoderProfileCompatibleWithSelection,
  isPosixProfileSelectionConsistent,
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
 * Complete low-level assembly for callers that own a terminal boundary.
 *
 * The factory deliberately accepts this as one bundle instead of allowing
 * independent host, route, session, and stream replacements. The host is
 * rebuilt from these values so every primitive is checked against the same
 * route before an app is returned.
 */
export interface NodeTerminalAppAdvancedAssembly {
  readonly adapter: PlatformAdapter;
  readonly capabilities: CapabilityLedger;
  readonly clock: NodeHostClock;
  readonly handle: NodeTerminalHandle;
  readonly probes: ProbeBroker;
  readonly profile: EncoderProfile;
  readonly routeConfiguration: PlatformRouteConfiguration;
  readonly selection: PlatformProfileSelection;
  readonly session: TerminalSession;
  readonly stdio: StdioTerminal | null;
  readonly teardown: Readonly<{
    readonly scheduler: NodeHostTeardownScheduler;
    readonly timeoutMs: number;
  }>;
  readonly writer: SerializedWriter;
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
  /** Supply every low-level boundary together, never piecemeal. */
  readonly advanced?: NodeTerminalAppAdvancedAssembly;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly adapter?: PlatformAdapter;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly capabilities?: CapabilityLedger;
  readonly clock?: NodeHostClock;
  readonly environment?: NodeTerminalEnvironment;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly handle?: NodeTerminalHandle;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly host?: NodeTerminalHost;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly initialModes?: readonly TerminalMode[];
  readonly input?: StdioInputStream;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly interaction?: InputInteractionHost;
  readonly interactionOptions?: InputInteractionHostOptions;
  readonly onRead?: (receipt: NodeHostReadReceipt) => void;
  readonly output?: StdioOutputStream;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly parser?: SessionParser;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly platformSelection?: PlatformProfileSelection;
  readonly profile?: EncoderProfile;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly probes?: ProbeBroker;
  readonly rawMode?: boolean;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly route?: RouteEvidence;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly routeConfiguration?: PlatformRouteConfiguration;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly routeGeneration?: string;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly session?: TerminalSession;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly stdio?: StdioTerminal;
  readonly surfaceId?: string;
  readonly teardown?: Readonly<{
    readonly scheduler: NodeHostTeardownScheduler;
    readonly timeoutMs: number;
  }>;
  /** @deprecated use `advanced` for low-level assembly overrides. */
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
  const advanced = options.advanced;
  if (advanced !== undefined) {
    if (!isRecord(advanced)) {
      throw factoryError("a complete advanced terminal assembly", "an invalid assembly value");
    }
    validateAdvancedAssembly(options, advanced);
    const interaction = options.interaction ?? createInteraction(options.interactionOptions);
    const host = createHost({
      adapter: advanced.adapter,
      capabilities: advanced.capabilities,
      clock: advanced.clock,
      handle: advanced.handle,
      ...(options.onRead === undefined ? {} : { onRead: options.onRead }),
      probes: advanced.probes,
      route: advanced.routeConfiguration,
      session: advanced.session,
      teardown: advanced.teardown,
    });
    const app = createTerminalApp({
      host,
      interaction,
      profile: advanced.profile,
      renderRoot: options.renderRoot,
      resourceProfile: options.resourceProfile,
      session: advanced.session,
      source: options.source,
    });
    return Object.freeze({
      adapter: advanced.adapter,
      app,
      capabilities: advanced.capabilities,
      host,
      interaction,
      probes: advanced.probes,
      selection: advanced.selection,
      session: advanced.session,
      stdio: advanced.stdio,
      writer: advanced.writer,
    });
  }
  rejectLegacyAssemblyOverrides(options);
  const environment = environmentInput(options);
  const selection = selectPlatformProfile(environment);
  const route = createPlatformRouteEvidence(selection);
  const rawMode = selection.rawMode && isEnabledOverride(options.rawMode);
  const stdio = createStdioTerminal({
    ...(options.input === undefined ? {} : { input: options.input }),
    inputIsTTY: environment.inputIsTTY,
    modes: selection.modes,
    ...(options.output === undefined ? {} : { output: options.output }),
    outputIsTTY: environment.outputIsTTY,
    rawMode,
  });
  const adapter = selection.adapter ?? fallbackAdapter(selection);
  const routeConfiguration = requirePlatformRouteConfiguration(
    route,
    selection,
    environment.conptyBuild,
  );
  const capabilities = new CapabilityLedger({
    route: route.routeId,
    routeGeneration: route.routeGeneration,
  });
  const parser = new InputParser({ routeGeneration: route.routeGeneration });
  const writer = new SerializedWriter(stdio.sink);
  const session = new TerminalSession({
    initialModes: defaultInitialModes(selection, rawMode),
    modes: new ModeLeaseManager(),
    parser,
    routeGeneration: route.routeGeneration,
    surfaceId: options.surfaceId ?? "sytui-node-terminal",
    writer,
  });
  const probes = createProbeBroker(capabilities);
  const host = createHost({
    adapter,
    capabilities,
    clock: options.clock ?? { now: () => Date.now() },
    handle: stdio.handle,
    ...(options.onRead === undefined ? {} : { onRead: options.onRead }),
    probes,
    route: routeConfiguration,
    session,
    teardown: options.teardown ?? {
      scheduler: defaultTeardownScheduler(),
      timeoutMs: 5_000,
    },
  });
  const interaction =
    options.interaction ??
    createInteraction(
      options.interactionOptions,
      terminalViewport(options.output ?? process.stdout),
      route.routeGeneration,
    );
  const app = createTerminalApp({
    host,
    interaction,
    profile: resolveProfile(options.profile, selection),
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
    stdio,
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
  const ambient = readAmbientEnvironment();
  const outputIsTTY = environment.outputIsTTY ?? output.isTTY === true;
  return {
    ...(environment.conptyBuild === undefined ? {} : { conptyBuild: environment.conptyBuild }),
    inputIsTTY: environment.inputIsTTY ?? input.isTTY === true,
    noColor: environment.noColor ?? ambient.noColor,
    outputIsTTY,
    platform: environment.platform ?? process.platform,
    rawModeAvailable: environment.rawModeAvailable ?? typeof input.setRawMode === "function",
    ...(environment.term === undefined && ambient.term === undefined
      ? {}
      : { term: environment.term ?? ambient.term }),
  };
}

function readAmbientEnvironment(): Readonly<{
  readonly noColor: boolean;
  readonly term?: string;
}> {
  const environment = process.env;
  const noColor = readOwnEnvironmentValue(environment, "NO_COLOR") !== undefined;
  const term = readOwnEnvironmentValue(environment, "TERM");
  return Object.freeze({
    noColor,
    ...(typeof term === "string" ? { term } : {}),
  });
}

function readOwnEnvironmentValue(
  environment: NodeJS.ProcessEnv,
  key: "NO_COLOR" | "TERM",
): unknown {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(environment, key);
    return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

function isEnabledOverride(value: unknown): boolean {
  return value === undefined || value === true;
}

function fallbackAdapter(selection: PlatformProfileSelection): PlatformAdapter {
  return selection.kind === "plain" ? PLAIN_ADAPTER : POSIX_TTY_ADAPTER;
}

function requirePlatformRouteConfiguration(
  route: RouteEvidence,
  selection: PlatformProfileSelection,
  conptyBuild?: ConptyBuildConfiguration,
): PlatformRouteConfiguration {
  const configuration = createPlatformRouteConfiguration(route, selection, conptyBuild);
  if (configuration === null) {
    throw factoryError(
      "a complete platform route configuration",
      "incoherent platform selection or missing ConPTY build",
    );
  }
  return configuration;
}

function defaultInitialModes(
  selection: PlatformProfileSelection,
  rawModeEnabled = selection.rawMode,
): readonly TerminalMode[] {
  if (selection.kind === "plain") return [];
  const modes: TerminalMode[] = [];
  if (rawModeEnabled) modes.push("raw");
  if (selection.modes.alternateScreen) modes.push("alternate-screen");
  if (selection.modes.bracketedPaste) modes.push("bracketed-paste");
  if (selection.modes.cursor) modes.push("cursor");
  if (selection.modes.mouse) modes.push("mouse");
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

function createInteraction(
  options: InputInteractionHostOptions | undefined,
  viewport?: Readonly<{ readonly columns: number; readonly rows: number }>,
  routeGeneration = "1",
): InputInteractionHost {
  const interaction = new InputInteractionHost(
    options ?? {
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    },
  );
  if (viewport !== undefined) {
    const seeded = interaction.dispatch({
      type: "resize",
      columns: viewport.columns,
      rows: viewport.rows,
      routeGeneration,
    });
    if (!seeded.ok) {
      throw factoryError("an interaction host accepting its initial viewport", seeded.error.code);
    }
  }
  return interaction;
}

function terminalViewport(
  output: StdioOutputStream,
): Readonly<{ readonly columns: number; readonly rows: number }> {
  return Object.freeze({
    columns: positiveDimension(output.columns) ?? 80,
    rows: positiveDimension(output.rows) ?? 24,
  });
}

function positiveDimension(value: number | undefined): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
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

const STANDALONE_ASSEMBLY_OPTION_KEYS = Object.freeze([
  "adapter",
  "capabilities",
  "handle",
  "host",
  "initialModes",
  "parser",
  "platformSelection",
  "probes",
  "route",
  "routeConfiguration",
  "routeGeneration",
  "session",
  "stdio",
  "writer",
] as const);

const ADVANCED_MIXED_OPTION_KEYS = Object.freeze([
  ...STANDALONE_ASSEMBLY_OPTION_KEYS,
  "clock",
  "environment",
  "input",
  "output",
  "profile",
  "rawMode",
  "surfaceId",
  "teardown",
] as const);

function rejectLegacyAssemblyOverrides<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
): void {
  const supplied = STANDALONE_ASSEMBLY_OPTION_KEYS.filter((key) => definedOption(options, key));
  if (supplied.length === 0) return;
  throw factoryError(
    "one complete advanced terminal assembly",
    `standalone low-level overrides: ${supplied.join(", ")}`,
  );
}

function validateAdvancedAssembly<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
  advanced: NodeTerminalAppAdvancedAssembly,
): void {
  const mixed = ADVANCED_MIXED_OPTION_KEYS.filter((key) => definedOption(options, key));
  if (mixed.length > 0) {
    throw factoryError(
      "advanced terminal assembly without standalone overrides",
      `mixed advanced and standalone overrides: ${mixed.join(", ")}`,
    );
  }
  if (!isAdvancedAssemblyShape(advanced)) {
    throw factoryError("a complete advanced terminal assembly", "invalid assembly primitives");
  }
  if (
    !(advanced.capabilities instanceof CapabilityLedger) ||
    !(advanced.probes instanceof ProbeBroker) ||
    !(advanced.session instanceof TerminalSession) ||
    !(advanced.writer instanceof SerializedWriter)
  ) {
    throw factoryError("a complete advanced terminal assembly", "invalid assembly primitives");
  }
  if (advanced.session.writer !== advanced.writer) {
    throw factoryError(
      "an advanced writer owned by the supplied session",
      "advanced session and writer identity mismatch",
    );
  }
  if (advanced.probes.ledger !== advanced.capabilities) {
    throw factoryError(
      "an advanced probe broker owned by the supplied capability ledger",
      "advanced probe broker and capability ledger identity mismatch",
    );
  }
  validateEncoderProfile(advanced.selection.profile);
  validateProfileForSelection(advanced.profile, advanced.selection);
  validateAdvancedSelection(advanced);
  if (
    advanced.adapter.kind !== advanced.selection.kind ||
    advanced.selection.adapter === null ||
    advanced.selection.adapter.kind !== advanced.adapter.kind ||
    advanced.selection.adapter !== advanced.adapter
  ) {
    throw factoryError(
      "an adapter and platform selection for the same route kind",
      "mismatched advanced adapter and selection",
    );
  }
  let accepted: ReturnType<PlatformAdapter["validate"]>;
  try {
    accepted = advanced.adapter.validate(advanced.routeConfiguration);
  } catch (cause: unknown) {
    throw factoryError(
      "a route accepted by the advanced adapter",
      cause instanceof Error ? cause.message : "adapter validation failed",
    );
  }
  if (accepted.outcome === "refused") {
    throw factoryError("a route accepted by the advanced adapter", accepted.error.code);
  }
  const session = advanced.session.snapshot;
  const capabilities = advanced.capabilities.snapshot;
  const probes = advanced.probes.snapshot;
  if (
    session.state !== "new" ||
    session.routeGeneration !== accepted.value.route.routeGeneration ||
    capabilities.route !== accepted.value.route.routeId ||
    capabilities.routeGeneration !== accepted.value.route.routeGeneration ||
    probes.route !== accepted.value.route.routeId ||
    probes.routeGeneration !== accepted.value.route.routeGeneration
  ) {
    throw factoryError(
      "new session, capability ledger, and probe broker for the same route",
      "mismatched or already-open advanced lifecycle primitives",
    );
  }
  if (advanced.stdio !== null && advanced.stdio.handle !== advanced.handle) {
    throw factoryError(
      "an advanced stdio terminal whose handle is the supplied handle",
      "stdio and handle identity mismatch",
    );
  }
}

function isAdvancedAssemblyShape(value: unknown): value is NodeTerminalAppAdvancedAssembly {
  if (!isRecord(value)) return false;
  if (!isPlatformAdapter(value.adapter) || !isTerminalHandle(value.handle)) return false;
  if (!isRecord(value.clock) || typeof value.clock.now !== "function") return false;
  if (!isRecord(value.routeConfiguration) || !isRecord(value.selection)) return false;

  const teardown = value.teardown;
  if (!isRecord(teardown) || !isRecord(teardown.scheduler)) return false;
  const timeoutMs = teardown.timeoutMs;
  if (
    typeof teardown.scheduler.schedule !== "function" ||
    typeof timeoutMs !== "number" ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > 5_000
  ) {
    return false;
  }

  const stdio = value.stdio;
  if (stdio === null) return true;
  if (!isRecord(stdio) || !isTerminalHandle(stdio.handle) || !isRecord(stdio.sink)) {
    return false;
  }
  return typeof stdio.sink.write === "function";
}

function isPlatformAdapter(value: unknown): value is PlatformAdapter {
  if (!isRecord(value)) return false;
  return (
    (value.kind === "conpty" || value.kind === "plain" || value.kind === "posix-tty") &&
    typeof value.version === "string" &&
    typeof value.validate === "function"
  );
}

function isTerminalHandle(value: unknown): value is NodeTerminalHandle {
  if (!isRecord(value)) return false;
  return (
    typeof value.open === "function" &&
    typeof value.read === "function" &&
    typeof value.close === "function"
  );
}

function validateAdvancedSelection(advanced: NodeTerminalAppAdvancedAssembly): void {
  const modes = advanced.selection.modes;
  if (
    typeof advanced.selection.rawMode !== "boolean" ||
    !isRecord(modes) ||
    typeof modes.alternateScreen !== "boolean" ||
    typeof modes.bracketedPaste !== "boolean" ||
    typeof modes.cursor !== "boolean" ||
    typeof modes.mouse !== "boolean"
  ) {
    throw factoryError("a complete platform mode selection", "invalid advanced mode selection");
  }
  if (advanced.routeConfiguration.kind !== advanced.selection.kind) {
    throw factoryError(
      "a route configuration and platform selection for the same route kind",
      "mismatched advanced route and selection",
    );
  }
  const routeProfile = advanced.routeConfiguration.profile;
  const selectedProfile = advanced.selection.profile;
  if (advanced.selection.kind === "plain") {
    if (
      routeProfile.kind !== "plain" ||
      selectedProfile.kind !== "plain" ||
      advanced.selection.rawMode ||
      Object.values(modes).some((enabled) => enabled)
    ) {
      throw factoryError(
        "a plain route with a plain platform profile",
        "mismatched advanced plain route profile",
      );
    }
    return;
  }
  if (advanced.selection.kind === "conpty") {
    if (
      routeProfile.kind !== "conpty-ansi-vt" ||
      selectedProfile.kind !== "ansi" ||
      !advanced.selection.rawMode ||
      Object.values(modes).some((enabled) => !enabled)
    ) {
      throw factoryError(
        "a ConPTY route with an ANSI platform profile",
        "mismatched advanced ConPTY route profile",
      );
    }
    return;
  }
  if (
    routeProfile.kind !== "posix-tty" ||
    selectedProfile.kind !== "terminfo" ||
    !advanced.selection.rawMode ||
    routeProfile.terminfoProfile !== selectedProfile.name
  ) {
    throw factoryError(
      "a POSIX route with a matching terminfo platform profile",
      "mismatched advanced POSIX route profile",
    );
  }
  if (!isPosixProfileSelectionConsistent(advanced.selection)) {
    throw factoryError(
      "a POSIX selection with modes proven by its terminal profile",
      "advanced POSIX selection overclaims terminal capabilities",
    );
  }
}

function validateProfileForSelection(
  profile: EncoderProfile,
  selection: PlatformProfileSelection,
): void {
  validateEncoderProfile(profile);
  if (!isEncoderProfileCompatibleWithSelection(profile, selection)) {
    throw factoryError(
      "an encoder profile compatible with the selected terminal route",
      "an incompatible encoder profile",
    );
  }
}

function resolveProfile(
  profile: EncoderProfile | undefined,
  selection: PlatformProfileSelection,
): EncoderProfile {
  const resolved = profile ?? selection.profile;
  validateProfileForSelection(resolved, selection);
  return resolved;
}

function definedOption(options: object, key: string): boolean {
  return (
    Object.prototype.hasOwnProperty.call(options, key) && Reflect.get(options, key) !== undefined
  );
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

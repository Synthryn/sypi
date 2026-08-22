import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
import type { RouteEvidence } from "@sytui/spec";

import type { TerminalAppFacade, TerminalAppFacadeOptions } from "./facade.ts";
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
  type ConptyBuildConfiguration,
  type PlatformAdapter,
  type PlatformProfileSelection,
  type PlatformRouteConfiguration,
  selectPlatformProfile,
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
import {
  factoryError,
  isRecord,
  rejectLegacyAssemblyOverrides,
  validateAdvancedAssembly,
  resolveProfile,
} from "./terminal-assembly-validation.ts";

/** Public source/facade options retain one explicit session witness. */
export interface TerminalAppFactoryOptions<State, Root> extends TerminalAppFacadeOptions<
  State,
  Root
> {
  readonly session: TerminalSession;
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

/** Complete low-level assembly for callers that own a terminal boundary. */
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

/** Options for the high-level Node entry point. */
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

export interface TerminalAppCreator {
  <State, Root>(options: TerminalAppFactoryOptions<State, Root>): TerminalAppFacade<State, Root>;
}

/** Assemble and mount a source-backed app on the standard Node terminal path. */
export function assembleNodeTerminalApp<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
  createTerminalApp: TerminalAppCreator,
): NodeTerminalApp<State, Root> {
  const advanced = options.advanced;
  if (advanced !== undefined) {
    return assembleAdvancedTerminalApp(options, advanced, createTerminalApp);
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
    environment: options.environment,
    host,
    interaction,
    profile: resolveProfile(options.profile, selection),
    renderRoot: options.renderRoot,
    resourceProfile: options.resourceProfile,
    session,
    source: options.source,
    styleEnvironment: options.styleEnvironment,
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

function assembleAdvancedTerminalApp<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
  advanced: NodeTerminalAppAdvancedAssembly,
  createTerminalApp: TerminalAppCreator,
): NodeTerminalApp<State, Root> {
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
    environment: undefined,
    host,
    interaction,
    profile: advanced.profile,
    renderRoot: options.renderRoot,
    resourceProfile: options.resourceProfile,
    session: advanced.session,
    source: options.source,
    styleEnvironment: options.styleEnvironment,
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

function readAmbientEnvironment(): Readonly<{ readonly noColor: boolean; readonly term?: string }> {
  const environment = process.env;
  const noColorValue = readOwnEnvironmentValue(environment, "NO_COLOR");
  // NO_COLOR is opt-in only when its value is non-empty. An empty export is
  // commonly produced by shell configuration and must not unexpectedly turn
  // an interactive color profile into monochrome output.
  const noColor = typeof noColorValue === "string" && noColorValue.length > 0;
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

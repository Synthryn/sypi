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
import type { TerminalMode } from "./mode-lease.ts";
import {
  PLAIN_ADAPTER,
  POSIX_TTY_ADAPTER,
  DEFAULT_TERMINAL_DIMENSIONS,
  createPlatformRouteConfiguration,
  createPlatformRouteEvidence,
  parseTerminalDimensions,
  readStreamDimensions,
  type ConptyBuildConfiguration,
  type PlatformAdapter,
  type PlatformModeCapabilities,
  type PlatformMouseCapturePolicy,
  type PlatformProfileSelection,
  type PlatformRouteHint,
  type PlatformRouteConfiguration,
  type TerminalDimensions,
  selectPlatformProfile,
} from "./platform-adapter.ts";
import { ProbeBroker } from "./probe.ts";
import { SerializedWriter } from "./writer.ts";
import {
  createStdioTerminal,
  type StdioJobControlSignalSource,
  type StdioInputStream,
  type StdioInputOwnership,
  type StdioOutputStream,
  type StdioResizeSource,
  type StdioSignalSource,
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
  /** Optional route identity observed by the caller or host environment. */
  readonly route?: PlatformRouteHint;
  /** Optional mode witness scoped to the selected route. */
  readonly capabilities?: PlatformModeCapabilities;
  /** Optional physical mouse-reporting policy; omitted preserves route defaults. */
  readonly mouseCapture?: PlatformMouseCapturePolicy;
  readonly conptyBuild?: ConptyBuildConfiguration;
  /** Trusted initial viewport used by both interaction and stdio boundaries. */
  readonly dimensions?: TerminalDimensions;
  readonly inputIsTTY?: boolean;
  readonly noColor?: boolean;
  readonly outputIsTTY?: boolean;
  readonly platform?: string;
  readonly rawModeAvailable?: boolean;
  /** Optional controlling-terminal resize source used when stdout is proxied. */
  readonly resizeSource?: StdioResizeSource;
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
  /** Trusted initial viewport for hosts without a reliable stream size. */
  readonly dimensions?: TerminalDimensions;
  readonly environment?: NodeTerminalEnvironment;
  /** Request application mouse reports or leave terminal selection untouched. */
  readonly mouseCapture?: PlatformMouseCapturePolicy;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly handle?: NodeTerminalHandle;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly host?: NodeTerminalHost;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly initialModes?: readonly TerminalMode[];
  readonly input?: StdioInputStream;
  /** Leave stdin flow with the caller instead of owning pause/resume calls. */
  readonly inputOwnership?: StdioInputOwnership;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly interaction?: InputInteractionHost;
  readonly interactionOptions?: InputInteractionHostOptions;
  /** Restore and reacquire POSIX terminal modes around job-control signals. */
  readonly jobControl?: boolean;
  /** Called after the session enters its suspended state and before stopping. */
  readonly jobControlSuspended?: () => void;
  /** Optional owner callback that stops the process after mode restoration. */
  readonly jobControlStop?: () => void;
  /** Called after a suspended session is resumed and its modes are reacquired. */
  readonly jobControlResume?: () => void;
  readonly onRead?: (receipt: NodeHostReadReceipt) => void;
  readonly output?: StdioOutputStream;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly parser?: SessionParser;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly platformSelection?: PlatformProfileSelection;
  readonly profile?: EncoderProfile;
  /** Optional controlling-terminal resize source for non-TTY stdout routes. */
  readonly resizeSource?: StdioResizeSource;
  /** @deprecated use `advanced` for low-level assembly overrides. */
  readonly probes?: ProbeBroker;
  readonly rawMode?: boolean;
  /** Explicit process signal boundary; no process listeners are implicit. */
  readonly signalSource?: StdioSignalSource;
  /** Explicit job-control signal boundary; no process listeners are implicit. */
  readonly jobControlSource?: StdioJobControlSignalSource;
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
  environment: NodeTerminalEnvironment,
): NodeTerminalApp<State, Root> {
  const advanced = options.advanced;
  if (advanced !== undefined) {
    return assembleAdvancedTerminalApp(options, advanced, createTerminalApp, environment);
  }

  rejectLegacyAssemblyOverrides(options);
  const selection = selectNodePlatformProfile(options, environment);
  const route = createPlatformRouteEvidence(selection);
  const dimensions = terminalViewport(
    options.dimensions ?? environment.dimensions,
    options.input,
    options.output,
    environment,
  );
  const rawMode = selection.rawMode && isEnabledOverride(options.rawMode);
  const resizeSource = resolveResizeSource(options, environment);
  const jobControl = options.jobControl === true && selection.kind === "posix-tty";
  let session: TerminalSession | null = null;
  const stdio = createStdioTerminal({
    dimensions,
    ...(options.input === undefined ? {} : { input: options.input }),
    ...(options.inputOwnership === undefined ? {} : { inputOwnership: options.inputOwnership }),
    inputIsTTY: environment.inputIsTTY,
    modes: selection.modes,
    ...(options.output === undefined ? {} : { output: options.output }),
    outputIsTTY: environment.outputIsTTY,
    rawMode,
    ...(resizeSource === undefined ? {} : { resizeSource }),
    surfaceId: options.surfaceId ?? "sytui-node-terminal",
    ...(options.signalSource === undefined ? {} : { signalSource: options.signalSource }),
    ...(options.jobControlSource === undefined
      ? {}
      : { jobControlSource: options.jobControlSource }),
    ...(jobControl
      ? {
          jobControl: true,
          jobControlResume: () => {
            const current = requireJobControlSession(session);
            const report = current.resumeSync();
            const error = report.errors[0];
            if (error !== undefined) throw error;
            options.jobControlResume?.();
          },
          jobControlStop: () => {
            const current = requireJobControlSession(session);
            const report = current.suspendSync();
            const error = report.errors[0];
            if (error !== undefined) throw error;
            options.jobControlSuspended?.();
            options.jobControlStop?.();
          },
        }
      : {}),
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
  session = new TerminalSession({
    initialModes: defaultInitialModes(selection, rawMode),
    modes: stdio.modes,
    parser,
    routeGeneration: route.routeGeneration,
    surfaceId: options.surfaceId ?? "sytui-node-terminal",
    writer,
  });
  const probes = createProbeBroker(capabilities);
  const host = createHost({
    adapter,
    capabilities,
    clock: options.clock ?? { now: () => performance.now() },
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
    createInteraction(options.interactionOptions, dimensions, route.routeGeneration);
  const app = createTerminalApp({
    environment,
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
  environment: NodeTerminalEnvironment,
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
    environment,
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

function isEnabledOverride(value: unknown): boolean {
  return value === undefined || value === true;
}

function selectNodePlatformProfile<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
  environment: NodeTerminalEnvironment,
): PlatformProfileSelection {
  return selectPlatformProfile(
    options.mouseCapture === undefined
      ? environment
      : { ...environment, mouseCapture: options.mouseCapture },
  );
}

const POSIX_RESIZE_PLATFORMS: ReadonlySet<string> = new Set<string>([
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

const PROCESS_RESIZE_SOURCE: StdioResizeSource = Object.freeze({
  on: (event: "SIGWINCH", listener: (...arguments_: unknown[]) => void): unknown =>
    process.on(event, listener),
  removeListener: (event: "SIGWINCH", listener: (...arguments_: unknown[]) => void): unknown =>
    process.removeListener(event, listener),
});

function resolveResizeSource<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
  environment: NodeTerminalEnvironment,
): StdioResizeSource | undefined {
  if (options.resizeSource !== undefined) return options.resizeSource;
  if (environment.resizeSource !== undefined) return environment.resizeSource;
  if (
    environment.inputIsTTY === true &&
    environment.outputIsTTY !== true &&
    typeof environment.platform === "string" &&
    POSIX_RESIZE_PLATFORMS.has(environment.platform) &&
    POSIX_RESIZE_PLATFORMS.has(process.platform)
  ) {
    return PROCESS_RESIZE_SOURCE;
  }
  return undefined;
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

function requireJobControlSession(session: TerminalSession | null): TerminalSession {
  if (session !== null) return session;
  throw new Error("job-control signal arrived before the terminal session opened");
}

function terminalViewport(
  explicit: TerminalDimensions | undefined,
  input: StdioInputStream | undefined,
  output: StdioOutputStream | undefined,
  environment: NodeTerminalEnvironment,
): TerminalDimensions {
  return (
    parseTerminalDimensions(explicit) ??
    (environment.outputIsTTY === true ? readStreamDimensions(output) : null) ??
    (environment.inputIsTTY === true ? readStreamDimensions(input) : null) ??
    DEFAULT_TERMINAL_DIMENSIONS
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

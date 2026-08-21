import { pathToFileURL } from "node:url";

import {
  CapabilityLedger,
  createApp,
  InputParser,
  ModeLeaseManager,
  NodeTerminalHost,
  POSIX_TTY_ADAPTER,
  ProbeBroker,
  selectPlatformProfile,
  SerializedWriter,
  createStdioTerminal,
  type ConptyBuildConfiguration,
  type PlatformProfileSelection,
  type PlatformRouteConfiguration,
  type TerminalAppFacade,
  TerminalSession,
  type NodeHostClock,
  type NodeHostReadReceipt,
  type NodeHostTeardownScheduler,
  type InputInteractionHost,
  type StdioInputStream,
  type StdioOutputStream,
  type StdioTerminal,
  type TerminalAppRunReceipt,
  type TerminalAppSource,
} from "@sytui/host-node";
import type { ResourceProfile } from "@sytui/spec";

import { createShellDemo, type ShellDemo, type ShellSnapshot } from "./shell.js";

const ROUTE_HASH = "a".repeat(64);
const ROUTE_ID = "sytui-shell-demo";
const ROUTE_GENERATION = "1";
const DEFAULT_COLUMNS = 80;
const DEFAULT_ROWS = 24;

export interface ShellTerminalOptions {
  readonly clock?: NodeHostClock;
  readonly environment?: ShellTerminalEnvironment;
  readonly input?: StdioInputStream;
  readonly inputIsTTY?: boolean;
  readonly outputIsTTY?: boolean;
  readonly platform?: string;
  readonly rawModeAvailable?: boolean;
  readonly output?: StdioOutputStream;
  readonly rawMode?: boolean;
  readonly viewport?: Readonly<{ readonly columns: number; readonly rows: number }>;
}

export interface ShellTerminalEnvironment {
  readonly conptyBuild?: ConptyBuildConfiguration;
  readonly noColor?: boolean;
  readonly term?: string;
}

export interface ShellTerminal {
  readonly app: TerminalAppFacade<ShellSnapshot, ShellSnapshot>;
  readonly host: NodeTerminalHost;
  readonly interaction: InputInteractionHost;
  readonly shell: ShellDemo;
  readonly terminal: StdioTerminal;
}

export function createShellTerminal(options: ShellTerminalOptions = {}): ShellTerminal {
  const shell = createShellDemo();
  const output = options.output ?? process.stdout;
  const input = options.input;
  const inputStream = input ?? process.stdin;
  const outputIsTTY = options.outputIsTTY ?? output.isTTY === true;
  const inputIsTTY = options.inputIsTTY ?? inputStream.isTTY ?? outputIsTTY;
  const environment = options.environment ?? {};
  const selection = selectPlatformProfile({
    conptyBuild: environment.conptyBuild,
    inputIsTTY,
    noColor: environment.noColor ?? process.env.NO_COLOR !== undefined,
    outputIsTTY,
    platform: options.platform ?? process.platform,
    rawModeAvailable: options.rawModeAvailable ?? inputStream.setRawMode !== undefined,
    term: environment.term ?? process.env.TERM,
  });
  const interactiveTTY = selection.kind !== "plain";
  const terminal = createStdioTerminal({
    ...(input === undefined ? {} : { input }),
    modes: selection.modes,
    output,
    rawMode: selection.rawMode && (options.rawMode ?? true),
  });
  const route = routeEvidence(selection);
  const viewport = options.viewport ?? initialViewport(output);
  const parser = new InputParser({ routeGeneration: route.routeGeneration });
  const capabilities = new CapabilityLedger({
    route: route.routeId,
    routeGeneration: route.routeGeneration,
  });
  const session = new TerminalSession({
    initialModes: interactiveTTY ? ["raw", "alternate-screen", "cursor"] : [],
    modes: new ModeLeaseManager(),
    parser,
    routeGeneration: route.routeGeneration,
    surfaceId: "sytui-shell-demo",
    writer: new SerializedWriter(terminal.sink),
  });
  const probes = new ProbeBroker({
    ledger: capabilities,
    parserLeases: {
      acquire(context) {
        return Object.freeze({ ...context, release: () => undefined });
      },
    },
    querySink: { send: () => undefined },
  });
  let app: TerminalAppFacade<ShellSnapshot, ShellSnapshot> | null = null;
  let quitRequested = false;
  let searchTargetId: string | null = null;
  let dialogTargetId: string | null = null;
  const requestQuit = (): void => {
    if (quitRequested) return;
    quitRequested = true;
    setImmediate(() => {
      if (app !== null) void app.close();
    });
  };
  const host = new QuitAwareNodeTerminalHost(
    {
      adapter: selection.adapter ?? routeAdapter(selection),
      capabilities,
      clock: options.clock ?? { now: () => Date.now() },
      handle: terminal.handle,
      probes,
      route: routeConfiguration(route, selection, environment),
      session,
      teardown: { scheduler: teardownScheduler(), timeoutMs: 5_000 },
    },
    requestQuit,
    () => {
      const snapshot = shell.snapshot();
      return (
        !snapshot.dialogOpen &&
        snapshot.focusedNodeId !== searchTargetId &&
        snapshot.focusedNodeId !== dialogTargetId
      );
    },
  );
  const interaction = shell.interaction;

  const source: TerminalAppSource<ShellSnapshot, ShellSnapshot> = {
    getSnapshot: shell.snapshot,
    render: (state) => state,
    subscribe: () => () => undefined,
  };
  const appInstance = createApp({
    host,
    interaction,
    profile: selection.profile,
    renderRoot: async (_state, context) => {
      if (context.events.length > 0) {
        const settled = await shell.settleTerminalInput(context.events);
        if (!settled.ok) {
          throw new ShellTerminalError(settled.error.code, settled.error.remedy);
        }
      }
      const current = context.reason === "initial" ? viewport : shell.snapshot().viewport;
      const rendered = shell.render(current, { publishInteraction: false });
      if (!rendered.ok) {
        throw new ShellTerminalError(rendered.error.code, rendered.error.remedy);
      }
      searchTargetId = rendered.value.targets.search;
      dialogTargetId = rendered.value.targets.dialog;
      return {
        artifacts: rendered.value.artifacts,
        frame: rendered.value.frame,
        onCommit: () => shell.commitRender(rendered.value),
      };
    },
    source,
    resourceProfile: resourceProfile(),
  });
  app = appInstance;

  return Object.freeze({ app: appInstance, host, interaction, shell, terminal });
}

function initialViewport(
  output: StdioOutputStream,
): Readonly<{ readonly columns: number; readonly rows: number }> {
  const columns = output.columns;
  const rows = output.rows;
  if (
    columns !== undefined &&
    rows !== undefined &&
    Number.isSafeInteger(columns) &&
    Number.isSafeInteger(rows) &&
    columns > 0 &&
    rows > 0
  ) {
    return Object.freeze({ columns, rows });
  }
  return Object.freeze({ columns: DEFAULT_COLUMNS, rows: DEFAULT_ROWS });
}

export async function runShellTerminal(
  options: ShellTerminalOptions = {},
): Promise<TerminalAppRunReceipt> {
  const terminal = createShellTerminal(options);
  let closeOperation: ReturnType<ShellTerminal["app"]["close"]> | null = null;
  const close = (): ReturnType<ShellTerminal["app"]["close"]> => {
    closeOperation ??= terminal.app.close();
    return closeOperation;
  };
  const onSignal = (): void => {
    void close();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    return await terminal.app.run();
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    await close();
  }
}

class QuitAwareNodeTerminalHost extends NodeTerminalHost {
  readonly #requestQuit: () => void;
  readonly #isQuitEvent: (event: NodeHostReadReceipt["events"][number]) => boolean;

  constructor(
    options: ConstructorParameters<typeof NodeTerminalHost>[0],
    requestQuit: () => void,
    isQuitEventForCurrentMode: () => boolean,
  ) {
    super(options);
    this.#requestQuit = requestQuit;
    this.#isQuitEvent = (event) =>
      isQuitEvent(event) && (event.type !== "text" || isQuitEventForCurrentMode());
  }

  override async read(): Promise<NodeHostReadReceipt> {
    const receipt = await super.read();
    if (receipt.events.some(this.#isQuitEvent)) this.#requestQuit();
    return receipt;
  }
}

class ShellTerminalError extends Error {
  constructor(code: string, remedy: string) {
    super(`${code}: ${remedy}`);
    this.name = "ShellTerminalError";
  }
}

function routeEvidence(selection: PlatformProfileSelection) {
  const isConpty = selection.kind === "conpty";
  return {
    routeId: ROUTE_ID,
    routeGeneration: ROUTE_GENERATION,
    observedAt: "0",
    topology: [
      {
        kind: isConpty ? ("conpty" as const) : ("terminal" as const),
        name: isConpty ? "declared-pseudoconsole" : "stdio",
        version: "0.1",
        configurationHash: ROUTE_HASH,
      },
    ],
  };
}

function routeConfiguration(
  route: ReturnType<typeof routeEvidence>,
  selection: PlatformProfileSelection,
  environment: ShellTerminalEnvironment,
): PlatformRouteConfiguration {
  if (selection.kind === "conpty" && environment.conptyBuild !== undefined) {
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
  const terminfoProfile = selection.profile.kind === "terminfo" ? selection.profile.name : "ansi";
  return {
    kind: "posix-tty" as const,
    adapterVersion: "0.1" as const,
    configurationRevision: "0.1" as const,
    route,
    profile: {
      kind: "posix-tty" as const,
      revision: "0.1" as const,
      terminfoProfile,
    },
  };
}

function routeAdapter(selection: PlatformProfileSelection) {
  return selection.adapter ?? POSIX_TTY_ADAPTER;
}

function resourceProfile(): ResourceProfile {
  return {
    profileId: "sytui-shell-demo",
    revision: "0.1",
    memoryBytes: 1_048_576,
    stackBytes: 65_536,
    executionMicros: 100_000,
    hostCallMicros: 10_000,
    messageBytes: 1_048_576,
    sceneNodes: 256,
    sceneDepth: 32,
    pendingTasks: 8,
    eventsPerSecond: 100,
    outputBytes: 1_048_576,
    terminalOperations: 4_096,
    writeBoundaries: 4_096,
    persistentStateBytes: 0,
    restartsPerMinute: 3,
  };
}

function teardownScheduler(): NodeHostTeardownScheduler {
  return {
    schedule(timeoutMs) {
      let resolveExpired: (() => void) | null = null;
      const expired = new Promise<void>((resolve) => {
        resolveExpired = resolve;
      });
      const timer = setTimeout(() => resolveExpired?.(), timeoutMs);
      return {
        expired,
        cancel: () => clearTimeout(timer),
      };
    },
  };
}

export async function main(): Promise<void> {
  const receipt = await runShellTerminal();
  if (receipt.outcome === "unavailable") process.exitCode = 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch((cause: unknown) => {
    process.stderr.write(
      `sytui shell demo failed: ${cause instanceof Error ? cause.message : String(cause)}\n`,
    );
    process.exitCode = 1;
  });
}

function isQuitEvent(event: NodeHostReadReceipt["events"][number]): boolean {
  if (event.type === "text") return event.text === "q";
  return (
    event.type === "key" &&
    event.key === "c" &&
    event.modifiers.length === 1 &&
    event.modifiers[0] === "ctrl"
  );
}

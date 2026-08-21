import { pathToFileURL } from "node:url";

import {
  CapabilityLedger,
  InputParser,
  ModeLeaseManager,
  NodeTerminalHost,
  POSIX_TTY_ADAPTER,
  ProbeBroker,
  SerializedWriter,
  createStdioTerminal,
  TerminalApp,
  TerminalSession,
  type NodeHostClock,
  type NodeHostReadReceipt,
  type NodeHostTeardownScheduler,
  type InputInteractionHost,
  type StdioInputStream,
  type StdioOutputStream,
  type StdioTerminal,
  type TerminalAppRunReceipt,
} from "@sytui/host-node";
import type { ResourceProfile } from "@sytui/spec";

import { createShellDemo, type ShellDemo } from "./shell.js";

const ROUTE_HASH = "a".repeat(64);
const ROUTE_ID = "sytui-shell-demo";
const ROUTE_GENERATION = "1";
const DEFAULT_COLUMNS = 80;
const DEFAULT_ROWS = 24;

export interface ShellTerminalOptions {
  readonly clock?: NodeHostClock;
  readonly input?: StdioInputStream;
  readonly output?: StdioOutputStream;
  readonly rawMode?: boolean;
  readonly viewport?: Readonly<{ readonly columns: number; readonly rows: number }>;
}

export interface ShellTerminal {
  readonly app: TerminalApp;
  readonly host: NodeTerminalHost;
  readonly interaction: InputInteractionHost;
  readonly shell: ShellDemo;
  readonly terminal: StdioTerminal;
}

export function createShellTerminal(options: ShellTerminalOptions = {}): ShellTerminal {
  const shell = createShellDemo();
  const output = options.output ?? process.stdout;
  const interactiveTTY = output.isTTY === true;
  const terminal = createStdioTerminal({
    ...(options.input === undefined ? {} : { input: options.input }),
    modes: interactiveTTY
      ? { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true }
      : {},
    output,
    rawMode: interactiveTTY && (options.rawMode ?? true),
  });
  const route = routeEvidence();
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
  let app: TerminalApp | null = null;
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
      adapter: POSIX_TTY_ADAPTER,
      capabilities,
      clock: options.clock ?? { now: () => Date.now() },
      handle: terminal.handle,
      probes,
      route: routeConfiguration(route),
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

  const appInstance = new TerminalApp({
    host,
    interaction,
    profile: interactiveTTY ? { kind: "ansi" } : { kind: "plain" },
    render: async ({ events }) => {
      if (events.length > 0) {
        const settled = await shell.settleTerminalInput(events);
        if (!settled.ok) {
          throw new ShellTerminalError(settled.error.code, settled.error.remedy);
        }
      }
      const current = events.length === 0 ? viewport : shell.snapshot().viewport;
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
  let closeOperation: ReturnType<TerminalApp["close"]> | null = null;
  const close = (): ReturnType<TerminalApp["close"]> => {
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

function routeEvidence() {
  return {
    routeId: ROUTE_ID,
    routeGeneration: ROUTE_GENERATION,
    observedAt: "0",
    topology: [
      {
        kind: "terminal" as const,
        name: "stdio",
        version: "0.1",
        configurationHash: ROUTE_HASH,
      },
    ],
  };
}

function routeConfiguration(route: ReturnType<typeof routeEvidence>) {
  return {
    kind: "posix-tty" as const,
    adapterVersion: "0.1" as const,
    configurationRevision: "0.1" as const,
    route,
    profile: {
      kind: "posix-tty" as const,
      revision: "0.1" as const,
      terminfoProfile: "xterm-256color",
    },
  };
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

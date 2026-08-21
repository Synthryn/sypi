import { pathToFileURL } from "node:url";

import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
import {
  CapabilityLedger,
  InputInteractionHost,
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
  type NodeHostTeardownScheduler,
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
const INPUT_TARGET_ID = 1n;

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
  const terminal = createStdioTerminal({
    ...(options.input === undefined ? {} : { input: options.input }),
    ...(options.output === undefined ? {} : { output: options.output }),
    rawMode: options.rawMode ?? true,
  });
  const route = routeEvidence();
  const parser = new InputParser({ routeGeneration: route.routeGeneration });
  const capabilities = new CapabilityLedger({
    route: route.routeId,
    routeGeneration: route.routeGeneration,
  });
  const session = new TerminalSession({
    initialModes: ["raw"],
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
  const host = new NodeTerminalHost({
    adapter: POSIX_TTY_ADAPTER,
    capabilities,
    clock: options.clock ?? { now: () => Date.now() },
    handle: terminal.handle,
    probes,
    route: routeConfiguration(route),
    session,
    teardown: { scheduler: teardownScheduler(), timeoutMs: 5_000 },
  });
  const interaction = createInteractionHost();
  const viewport = options.viewport ?? { columns: DEFAULT_COLUMNS, rows: DEFAULT_ROWS };

  const app = new TerminalApp({
    host,
    interaction,
    profile: { kind: "plain" },
    render: async ({ events }) => {
      for (const receipt of events) {
        if (receipt.event.type === "eof") continue;
        const routed = await shell.dispatchTerminal(receipt.event);
        if (!routed.ok) {
          throw new ShellTerminalError(routed.error.code, routed.error.remedy);
        }
      }
      const current = events.length === 0 ? viewport : shell.snapshot().viewport;
      const rendered = shell.render(current);
      if (!rendered.ok) {
        throw new ShellTerminalError(rendered.error.code, rendered.error.remedy);
      }
      const replaced = interaction.replaceArtifacts({
        hitRegions: [inputRegion(rendered.value.viewport)],
      });
      if (!replaced.ok) {
        throw new ShellTerminalError(replaced.error.code, replaced.error.remedy);
      }
      return rendered.value.frame;
    },
    resourceProfile: resourceProfile(),
  });

  return Object.freeze({ app, host, interaction, shell, terminal });
}

export async function runShellTerminal(
  options: ShellTerminalOptions = {},
): Promise<TerminalAppRunReceipt> {
  return createShellTerminal(options).app.run();
}

class ShellTerminalError extends Error {
  constructor(code: string, remedy: string) {
    super(`${code}: ${remedy}`);
    this.name = "ShellTerminalError";
  }
}

function createInteractionHost(): InputInteractionHost {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  const target = dispatcher.registerTarget({
    nodeId: INPUT_TARGET_ID,
    parentId: null,
    layer: "content",
    visible: true,
    pointerEvents: "auto",
    focusable: false,
    disabled: false,
  });
  if (!target.ok) throw new Error(target.error.code);
  const command = commands.register({
    id: "sytui.shell.input",
    title: "route shell input",
    source: "host-safety",
    keyboardRoutes: [
      "backtab",
      "down",
      "end",
      "enter",
      "escape",
      "home",
      "left",
      "pagedown",
      "pageup",
      "right",
      "space",
      "tab",
      "up",
    ].map((key) => ({ keys: [{ key }] })),
    pointerRoutes: [{ gesture: "activate", button: "primary" }, { gesture: "scroll" }],
  });
  if (!command.ok) throw new Error(command.error.code);
  const initial = hitTester.replace([
    inputRegion({ columns: DEFAULT_COLUMNS, rows: DEFAULT_ROWS }),
  ]);
  if (!initial.ok) throw new Error(initial.error.code);
  return new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester,
    onCommand: () => undefined,
    onPaste: () => undefined,
    onResize: () => undefined,
    onText: () => undefined,
  });
}

function inputRegion(viewport: Readonly<{ readonly columns: number; readonly rows: number }>) {
  return {
    targetId: INPUT_TARGET_ID,
    ownerId: INPUT_TARGET_ID,
    rect: { column: 1, row: 1, width: viewport.columns, height: viewport.rows },
    layer: "content" as const,
    paintOrder: 0,
    visible: true,
    pointerEvents: "auto" as const,
  };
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

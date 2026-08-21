import {
  createNodeTerminalApp,
  type NodeTerminalApp,
  type NodeTerminalAppFactoryOptions,
  type ConptyBuildConfiguration,
  type TerminalAppFacade,
  type NodeHostClock,
  type NodeHostReadReceipt,
  type InputInteractionHost,
  type StdioInputStream,
  type StdioOutputStream,
  type StdioTerminal,
  type TerminalAppRunReceipt,
  type TerminalAppSource,
  type NodeTerminalHost,
} from "@sytui/host-node";
import type { ResourceProfile } from "@sytui/spec";

import { nodeProcess, pathToFileUrl } from "./node-runtime.js";
import { createShellDemo, type ShellDemo, type ShellSnapshot } from "./shell.js";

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
  readonly inputIsTTY?: boolean;
  readonly noColor?: boolean;
  readonly outputIsTTY?: boolean;
  readonly platform?: string;
  readonly rawModeAvailable?: boolean;
  readonly term?: string;
}

export interface ShellTerminal {
  readonly app: TerminalAppFacade<ShellSnapshot, ShellSnapshot>;
  readonly host: NodeTerminalHost;
  readonly interaction: InputInteractionHost;
  readonly shell: ShellDemo;
  readonly terminal: StdioTerminal;
}

type NodeTerminalAppFactory = <State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
) => NodeTerminalApp<State, Root>;

const createNodeTerminalAppRuntime = requireNodeTerminalAppFactory(createNodeTerminalApp);

export function createShellTerminal(options: ShellTerminalOptions = {}): ShellTerminal {
  const shell = createShellDemo();
  const output = options.output ?? nodeProcess.stdout;
  const input = options.input;
  const inputStream = input ?? nodeProcess.stdin;
  const environment = shellEnvironment(options, inputStream, output);
  const viewport = options.viewport ?? initialViewport(output);
  let app: TerminalAppFacade<ShellSnapshot, ShellSnapshot> | null = null;
  let quitRequested = false;
  let searchTargetId: string | null = null;
  let dialogTargetId: string | null = null;
  const requestQuit = (): void => {
    if (quitRequested) return;
    quitRequested = true;
    queueMicrotask(() => {
      if (app !== null) void app.close();
    });
  };
  const interaction = shell.interaction;

  const source: TerminalAppSource<ShellSnapshot, ShellSnapshot> = {
    getSnapshot: shell.snapshot,
    render: (state) => state,
    subscribe: (listener) => shell.subscribe(listener),
  };
  const runtime = createNodeTerminalAppRuntime({
    clock: options.clock,
    environment,
    input,
    interaction,
    onRead: (receipt) => {
      if (
        receipt.events.some(
          (event) =>
            isQuitEvent(event) &&
            (event.type !== "text" ||
              (!shell.snapshot().dialogOpen &&
                shell.snapshot().focusedNodeId !== searchTargetId &&
                shell.snapshot().focusedNodeId !== dialogTargetId)),
        )
      ) {
        requestQuit();
      }
    },
    output,
    rawMode: options.rawMode,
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
  app = runtime.app;

  const terminal = runtime.stdio;
  if (terminal === null) throw new Error("node terminal factory did not create a stdio terminal");
  return Object.freeze({ app: runtime.app, host: runtime.host, interaction, shell, terminal });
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
  nodeProcess.on("SIGINT", onSignal);
  nodeProcess.on("SIGTERM", onSignal);
  try {
    return await terminal.app.run();
  } finally {
    nodeProcess.removeListener("SIGINT", onSignal);
    nodeProcess.removeListener("SIGTERM", onSignal);
    await close();
  }
}

class ShellTerminalError extends Error {
  constructor(code: string, remedy: string) {
    super(`${code}: ${remedy}`);
    this.name = "ShellTerminalError";
  }
}

function shellEnvironment(
  options: ShellTerminalOptions,
  input: StdioInputStream,
  output: StdioOutputStream,
): ShellTerminalEnvironment {
  const inherited = options.environment ?? {};
  const outputIsTTY = options.outputIsTTY ?? inherited.outputIsTTY ?? output.isTTY === true;
  const inputIsTTY = options.inputIsTTY ?? inherited.inputIsTTY ?? input.isTTY ?? outputIsTTY;
  return {
    ...inherited,
    ...(inherited.conptyBuild === undefined ? {} : { conptyBuild: inherited.conptyBuild }),
    inputIsTTY,
    noColor: inherited.noColor ?? nodeProcess.env.NO_COLOR !== undefined,
    outputIsTTY,
    platform: options.platform ?? inherited.platform ?? nodeProcess.platform,
    rawModeAvailable:
      options.rawModeAvailable ?? inherited.rawModeAvailable ?? input.setRawMode !== undefined,
    ...(inherited.term === undefined
      ? nodeProcess.env.TERM === undefined
        ? {}
        : { term: nodeProcess.env.TERM }
      : { term: inherited.term }),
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

export async function main(options: ShellTerminalOptions = {}): Promise<void> {
  const receipt = await runShellTerminal(options);
  nodeProcess.exitCode = receipt.outcome === "unavailable" ? 1 : 0;
  if (receipt.outcome === "unavailable") {
    const detail = receipt.error?.message ?? "terminal input unavailable";
    writeText(nodeProcess.stderr, `sytui shell: terminal input unavailable: ${detail}\n`);
  }
}

if (
  nodeProcess.argv[1] !== undefined &&
  import.meta.url === pathToFileUrl(nodeProcess.argv[1]).href
) {
  await main().catch((cause: unknown) => {
    writeText(
      nodeProcess.stderr,
      `sytui shell demo failed: ${cause instanceof Error ? cause.message : String(cause)}\n`,
    );
    nodeProcess.exitCode = 1;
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

function requireNodeTerminalAppFactory(value: unknown): NodeTerminalAppFactory {
  if (!isNodeTerminalAppFactory(value)) {
    throw new Error("node terminal factory is unavailable");
  }
  return value;
}

function isNodeTerminalAppFactory(value: unknown): value is NodeTerminalAppFactory {
  return typeof value === "function";
}

function writeText(stream: StdioOutputStream, value: string): void {
  stream.write(new TextEncoder().encode(value));
}

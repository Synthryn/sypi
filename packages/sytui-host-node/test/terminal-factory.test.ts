import { describe, expect, it } from "vitest";

import {
  CommandRegistry,
  composeCellFrame,
  EventDispatcher,
  FocusManager,
  HitTester,
  type CellFrameInput,
} from "@sytui/core";
import type { CellFrame, ResourceProfile, RouteEvidence } from "@sytui/spec";
import {
  CapabilityLedger,
  createTerminalApp,
  InputInteractionHost,
  InputParser,
  ModeLeaseManager,
  NodeTerminalHost,
  POSIX_TTY_ADAPTER,
  ProbeBroker,
  SerializedWriter,
  TerminalAppFacade,
  TerminalSession,
  type NodeTerminalHandle,
  type TerminalAppFactoryOptions,
  type WriterSink,
} from "../src/index.ts";

const HASH = "a".repeat(64);

function route(): RouteEvidence {
  return {
    routeId: "factory-route",
    routeGeneration: "1",
    observedAt: "1",
    topology: [
      {
        kind: "terminal",
        name: "factory-terminal",
        version: "0.1",
        configurationHash: HASH,
      },
    ],
  };
}

function resource(): ResourceProfile {
  return {
    profileId: "factory-test",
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

function inputs(): Readonly<{
  readonly host: NodeTerminalHost;
  readonly session: TerminalSession;
}> {
  const terminalRoute = route();
  const capabilities = new CapabilityLedger({
    route: terminalRoute.routeId,
    routeGeneration: terminalRoute.routeGeneration,
  });
  const session = new TerminalSession({
    parser: new InputParser({ routeGeneration: terminalRoute.routeGeneration }),
    writer: new SerializedWriter(emptySink()),
    modes: new ModeLeaseManager(),
    routeGeneration: terminalRoute.routeGeneration,
    surfaceId: "factory-test",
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
  const handle: NodeTerminalHandle = {
    open: () => ({ outcome: "opened" }),
    read: () => ({ outcome: "eof" }),
    close: () => ({ outcome: "closed" }),
  };
  const host = new NodeTerminalHost({
    adapter: POSIX_TTY_ADAPTER,
    capabilities,
    clock: { now: () => 0 },
    handle,
    probes,
    route: {
      kind: "posix-tty",
      adapterVersion: "0.1",
      configurationRevision: "0.1",
      route: terminalRoute,
      profile: { kind: "posix-tty", revision: "0.1", terminfoProfile: "xterm-256color" },
    },
    session,
    teardown: {
      scheduler: {
        schedule: () => ({ expired: new Promise<void>(() => undefined), cancel: () => undefined }),
      },
      timeoutMs: 5_000,
    },
  });
  return Object.freeze({ host, session });
}

function emptySink(): WriterSink {
  return {
    write: (bytes, offset) => ({ status: "accepted", acceptedBytes: bytes.byteLength - offset }),
    close: () => undefined,
  };
}

function interaction(): InputInteractionHost {
  return new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
  });
}

function frame(): CellFrame {
  const input: CellFrameInput = {
    frameId: "factory-frame",
    sceneRevision: "factory-frame",
    columns: 1,
    rows: 1,
    unicodeProfileHash: HASH,
    themeProfileHash: HASH,
    cursor: null,
    links: [],
    spans: [],
  };
  const result = composeCellFrame(input);
  if (!result.ok) throw new Error(`unexpected frame error: ${result.error.code}`);
  return result.value;
}

describe("terminal app factory", () => {
  it("wraps a validated source and injected lifecycle inputs", () => {
    const injected = inputs();
    const options: TerminalAppFactoryOptions<string, string> = {
      host: injected.host,
      interaction: interaction(),
      profile: { kind: "plain" },
      resourceProfile: resource(),
      session: injected.session,
      source: {
        getSnapshot: () => "root",
        render: (state) => state,
        subscribe: () => () => undefined,
      },
      renderRoot: () => frame(),
    };

    const app = createTerminalApp(options);

    expect(app).toBeInstanceOf(TerminalAppFacade);
    app.dispose();
  });

  it("refuses a host that has already opened", async () => {
    const injected = inputs();
    await injected.host.open();
    const options = {
      host: injected.host,
      interaction: interaction(),
      profile: { kind: "plain" as const },
      resourceProfile: resource(),
      session: injected.session,
      source: {
        getSnapshot: () => "root",
        render: (state: string) => state,
        subscribe: () => () => undefined,
      },
      renderRoot: () => frame(),
    } satisfies TerminalAppFactoryOptions<string, string>;

    expect(() => createTerminalApp(options)).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }),
    );
    await injected.host.close();
  });
});

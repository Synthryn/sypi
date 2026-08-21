import { describe, expect, it } from "vitest";

import {
  CommandRegistry,
  composeCellFrame,
  EventDispatcher,
  FocusManager,
  HitTester,
  type CellFrameInput,
  type CommandInvocation,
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
  TerminalSession,
  type ModeController,
  type NodeTerminalHandle,
  type NodeHostTeardownScheduler,
  type PosixTtyRouteConfiguration,
  type WriterSink,
} from "../src/index.ts";

const HASH = "a".repeat(64);
const NEVER = new Promise<void>(() => undefined);

function route(): RouteEvidence {
  return {
    routeId: "app-route",
    routeGeneration: "1",
    observedAt: "1",
    topology: [
      {
        kind: "terminal",
        name: "declared-terminal",
        version: "0.1",
        configurationHash: HASH,
      },
    ],
  };
}

function configuration(routeEvidence: RouteEvidence): PosixTtyRouteConfiguration {
  return {
    kind: "posix-tty",
    adapterVersion: "0.1",
    configurationRevision: "0.1",
    route: routeEvidence,
    profile: {
      kind: "posix-tty",
      revision: "0.1",
      terminfoProfile: "xterm-256color",
    },
  };
}

function resource(): ResourceProfile {
  return {
    profileId: "app-test",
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

function frame(frameId: string, text: string): CellFrame {
  const input: CellFrameInput = {
    frameId,
    sceneRevision: frameId,
    columns: 4,
    rows: 1,
    unicodeProfileHash: HASH,
    themeProfileHash: HASH,
    cursor: null,
    links: [],
    spans: [
      {
        id: `span-${frameId}`,
        row: 0,
        startColumn: 0,
        width: 4,
        text,
        linkId: null,
        semanticOwner: "surface",
        hitOwner: null,
      },
    ],
  };
  const result = composeCellFrame(input);
  if (!result.ok) throw new Error(`unexpected frame error: ${result.error.code}`);
  return result.value;
}

interface AppFixture {
  readonly app: ReturnType<typeof createTerminalApp>;
  readonly closeCalls: number[];
  readonly frames: string[];
  readonly host: NodeTerminalHost;
  readonly interaction: InputInteractionHost;
  readonly writes: number[];
}

interface FixtureOptions {
  readonly onCommand?: (invocation: CommandInvocation) => void | Promise<void>;
  readonly trace?: string[];
}

function fixture(options: FixtureOptions = {}): AppFixture {
  const terminalRoute = route();
  const capabilities = new CapabilityLedger({
    route: terminalRoute.routeId,
    routeGeneration: terminalRoute.routeGeneration,
  });
  const parser = new InputParser({ routeGeneration: terminalRoute.routeGeneration });
  const reads: Array<
    | Readonly<{ readonly outcome: "input"; readonly input: string }>
    | Readonly<{ readonly outcome: "resize"; readonly columns: number; readonly rows: number }>
    | Readonly<{ readonly outcome: "eof" }>
  > = [
    {
      outcome: "input",
      input: `${String.fromCharCode(0x1b)}[<0;3;2M${String.fromCharCode(0x1b)}[<0;3;2m`,
    },
    { outcome: "input", input: "\r" },
    { outcome: "resize", columns: 80, rows: 24 },
    { outcome: "eof" },
  ];
  const writes: number[] = [];
  const sink: WriterSink = {
    write(bytes, offset) {
      writes.push(...bytes.subarray(offset));
      return { status: "accepted", acceptedBytes: bytes.byteLength - offset };
    },
    close() {
      return undefined;
    },
  };
  const modeController: ModeController = {
    read: () => "disabled",
    set: () => undefined,
  };
  const session = new TerminalSession({
    parser,
    writer: new SerializedWriter(sink),
    modes: new ModeLeaseManager(modeController),
    initialModes: ["raw"],
    routeGeneration: terminalRoute.routeGeneration,
    surfaceId: "app-test",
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
  const closeCalls: number[] = [];
  const handle: NodeTerminalHandle = {
    open: () => ({ outcome: "opened" }),
    read: () => reads.shift() ?? { outcome: "eof" },
    close: () => {
      closeCalls.push(1);
      return { outcome: "closed" };
    },
  };
  const scheduler: NodeHostTeardownScheduler = {
    schedule: () => ({ expired: NEVER, cancel: () => undefined }),
  };
  const host = new NodeTerminalHost({
    adapter: POSIX_TTY_ADAPTER,
    capabilities,
    clock: { now: () => 10 },
    handle,
    probes,
    route: configuration(terminalRoute),
    session,
    teardown: { scheduler, timeoutMs: 100 },
  });
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  expect(
    dispatcher.registerTarget({
      nodeId: 2n,
      parentId: null,
      layer: "content",
      visible: true,
      pointerEvents: "auto",
      focusable: true,
      disabled: false,
    }).ok,
  ).toBe(true);
  expect(focus.registerScope({ id: "main", nodeIds: [2n] }).ok).toBe(true);
  expect(
    commands.register({
      id: "button.activate",
      title: "activate button",
      source: "focused-component",
      keyboardRoutes: [{ keys: [{ key: "enter" }] }],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    }).ok,
  ).toBe(true);
  expect(
    hitTester.replace([
      {
        targetId: 2n,
        ownerId: 2n,
        rect: { column: 2, row: 1, width: 4, height: 2 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]).ok,
  ).toBe(true);
  const interaction = new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester,
    onCommand: options.onCommand,
  });
  const frames: string[] = [];
  const app = createTerminalApp({
    host,
    interaction,
    profile: { kind: "terminfo", name: "xterm-256color" },
    resourceProfile: resource(),
    render: ({ events, previousFrame, reason }) => {
      const id = String(frames.length + 1);
      frames.push(`${reason}:${events.length}:${previousFrame?.frameId ?? "none"}`);
      options.trace?.push("render");
      return frame(id, `${id}   `);
    },
  });
  return { app, closeCalls, frames, host, interaction, writes };
}

describe("SyTUI terminal app runner", () => {
  it("runs input, interaction, resize, frame encoding, writing, and cleanup in order", async () => {
    const fixtureState = fixture();
    const first = fixtureState.app.run();
    const duplicate = fixtureState.app.run();
    expect(duplicate).toBe(first);
    await expect(first).resolves.toMatchObject({
      outcome: "eof",
      steps: 4,
      framesWritten: 4,
      inputEvents: 4,
      close: { outcome: "closed", issues: [] },
    });
    expect(fixtureState.app.snapshot).toEqual({
      frameId: "4",
      framesWritten: 4,
      inputEvents: 4,
      state: "closed",
    });
    expect(fixtureState.frames).toEqual([
      "initial:0:none",
      "input:2:1",
      "input:1:2",
      "input:1:none",
    ]);
    expect(fixtureState.writes.length).toBeGreaterThan(0);
    expect(fixtureState.closeCalls).toHaveLength(1);
  });

  it("waits for async interaction handlers before rerendering", async () => {
    const trace: string[] = [];
    const fixtureState = fixture({
      trace,
      onCommand: async () => {
        await Promise.resolve();
        trace.push("handler");
      },
    });
    await expect(fixtureState.app.run()).resolves.toMatchObject({ outcome: "eof" });
    expect(trace).toEqual(["render", "handler", "render", "handler", "render", "render"]);
  });

  it("closes the host when rendering fails", async () => {
    const fixtureState = fixture();
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => {
        throw new Error("render failed");
      },
    });
    await expect(app.run()).rejects.toMatchObject({ code: "SYTUI_APP_RENDER_FAILURE" });
    expect(fixtureState.closeCalls).toHaveLength(1);
  });
});

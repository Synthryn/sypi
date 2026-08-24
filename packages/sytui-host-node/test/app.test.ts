import { describe, expect, it, vi } from "vitest";

import {
  CommandRegistry,
  createAccessibilitySnapshot,
  composeCellFrame,
  EventDispatcher,
  FocusManager,
  HitTester,
  type CellFrameInput,
  type CommandDefinition,
  type CommandInvocation,
} from "@sytui/core";
import type { CellFrame, ResourceProfile, RouteEvidence } from "@sytui/spec";
import {
  CapabilityLedger,
  createApp,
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
  type PlatformAdapterAccepted,
  type PosixTtyRouteConfiguration,
  type TerminalAppFacade,
  type WriterSink,
  type InputInteractionArtifactPreparation,
  type InputInteractionArtifactSnapshot,
  type InputKeyEvent,
  type TerminalAppRenderContext,
  type TerminalAppRenderResult,
  type TerminalAppRenderOutput,
  type TerminalAppSource,
  TerminalAppError,
} from "../src/index.ts";

const HASH = "a".repeat(64);
const NEVER = new Promise<void>(() => undefined);
const NEVER_RENDER = new Promise<TerminalAppRenderResult>(() => undefined);

function consumeDelay(queue: Promise<void>[]): Promise<void> {
  const next = queue.shift();
  return next === undefined ? Promise.resolve() : next;
}

type FixtureRead =
  | Readonly<{ readonly outcome: "input"; readonly input: string }>
  | Readonly<{ readonly outcome: "resize"; readonly columns: number; readonly rows: number }>
  | Readonly<{ readonly outcome: "eof" }>;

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

function acceptedPlatformRoute(): PlatformAdapterAccepted {
  const result = POSIX_TTY_ADAPTER.validate(configuration(route()));
  if (result.outcome === "accepted") return result.value;
  throw new Error(`unexpected route error: ${result.error.code}`);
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

function expectCombinedFailure(
  failure: unknown,
  primary: Readonly<Record<string, unknown>>,
  cleanup: unknown,
): void {
  expect(failure).toBeInstanceOf(AggregateError);
  if (!(failure instanceof AggregateError)) throw new Error("expected combined lifecycle failure");
  expect(failure.errors[0]).toMatchObject(primary);
  expect(failure.errors).toContain(cleanup);
}

function requireAggregateFailure(value: unknown, message: string): AggregateError {
  if (value instanceof AggregateError) return value;
  throw new Error(message);
}

function renderRefreshFailureAfterStateChange(
  root: string,
  context: TerminalAppRenderContext,
  failed: boolean,
): TerminalAppRenderResult {
  if (failed && context.reason === "refresh") throw new Error("refresh render failed");
  return frame("1", root.padEnd(4));
}

function interactionArtifacts(column: number, revision: bigint): InputInteractionArtifactSnapshot {
  const accessibility = createAccessibilitySnapshot({
    sessionGeneration: 1n,
    revision,
    focusedNodeId: null,
    nodes: [],
    fullResync: true,
  });
  if (!accessibility.ok)
    throw new Error(`unexpected accessibility error: ${accessibility.error.code}`);
  return {
    accessibility: accessibility.value,
    bindings: [],
    focusOrder: [2n],
    focusScopes: [{ id: "root", nodeIds: [2n] }],
    hitRegions: [
      {
        targetId: 2n,
        ownerId: 2n,
        rect: { column, row: 1, width: 4, height: 2 },
        layer: "content",
        paintOrder: Number(revision),
        visible: true,
        pointerEvents: "auto",
      },
    ],
    parents: [{ childId: 2n, parentId: null }],
    sceneRevision: revision.toString(10),
    sessionGeneration: "1",
    targets: [
      {
        nodeId: 2n,
        parentId: null,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      },
    ],
  };
}

function withSessionGeneration(
  artifacts: InputInteractionArtifactSnapshot,
  sessionGeneration: string,
): InputInteractionArtifactSnapshot {
  return {
    ...artifacts,
    accessibility: { ...artifacts.accessibility, sessionGeneration },
    sessionGeneration,
  };
}

function buttonBinding(): CommandDefinition {
  return {
    id: "button.activate",
    title: "activate button",
    source: "focused-component",
    targetId: 2n,
    keyboardRoutes: [{ keys: [{ key: "enter" }] }],
    pointerRoutes: [{ gesture: "activate", button: "primary" }],
  };
}

function childBinding(): CommandDefinition {
  return {
    id: "child.activate",
    title: "activate child",
    source: "focused-component",
    targetId: 3n,
    keyboardRoutes: [{ keys: [{ key: "space" }] }],
    pointerRoutes: [{ gesture: "activate", button: "primary" }],
  };
}

function legacyBinding(): CommandDefinition {
  return {
    id: "legacy.activate",
    title: "activate legacy",
    source: "focused-component",
    targetId: 4n,
    keyboardRoutes: [{ keys: [{ key: "delete" }] }],
  };
}

function artifactA(column: number, revision: bigint): InputInteractionArtifactSnapshot {
  const base = interactionArtifacts(column, revision);
  return {
    ...base,
    bindings: [buttonBinding(), legacyBinding()],
    focusOrder: [2n, 4n],
    focusScopes: [{ id: "root", nodeIds: [2n, 4n] }],
    hitRegions: [
      ...base.hitRegions,
      {
        targetId: 4n,
        ownerId: 4n,
        rect: { column: 14, row: 1, width: 4, height: 2 },
        layer: "content",
        paintOrder: 1,
        visible: true,
        pointerEvents: "auto",
      },
    ],
    parents: [...base.parents, { childId: 4n, parentId: null }],
    targets: [
      ...base.targets,
      {
        nodeId: 4n,
        parentId: null,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      },
    ],
  };
}

function artifactB(revision: bigint): InputInteractionArtifactSnapshot {
  const base = artifactA(2, revision);
  const target2 = base.targets.filter((target) => target.nodeId === 2n);
  const parent2 = base.parents.filter((parent) => parent.childId === 2n);
  const hit2 = base.hitRegions.filter((region) => region.targetId === 2n);
  return {
    ...base,
    bindings: [buttonBinding(), childBinding()],
    focusOrder: [2n, 3n],
    focusScopes: [{ id: "root", nodeIds: [2n, 3n] }],
    hitRegions: [
      ...hit2,
      {
        targetId: 3n,
        ownerId: 3n,
        rect: { column: 8, row: 1, width: 4, height: 2 },
        layer: "content",
        paintOrder: 1,
        visible: true,
        pointerEvents: "auto",
      },
    ],
    parents: [...parent2, { childId: 3n, parentId: 2n }],
    targets: [
      ...target2,
      {
        nodeId: 3n,
        parentId: 2n,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      },
    ],
  };
}

function renderSequence(
  sequence: readonly TerminalAppRenderOutput[],
  index: number,
): TerminalAppRenderOutput {
  const rendered = sequence.at(index);
  if (rendered === undefined) throw new Error(`missing render fixture at ${index}`);
  return rendered;
}

function invokeRender(
  sequence: readonly (() => TerminalAppRenderResult | Promise<TerminalAppRenderResult>)[],
  index: number,
): TerminalAppRenderResult | Promise<TerminalAppRenderResult> {
  const render = sequence.at(index);
  if (render === undefined) throw new Error(`missing render fixture at ${index}`);
  return render();
}

function preparedArtifact(
  result: ReturnType<InputInteractionHost["prepareArtifacts"]>,
): InputInteractionArtifactPreparation {
  if (!result.ok) throw new Error(result.error.received[0] ?? result.error.code);
  return result.value;
}

function duplicateTargetArtifact(
  artifacts: InputInteractionArtifactSnapshot,
): InputInteractionArtifactSnapshot {
  const first = artifacts.targets.at(0);
  if (first === undefined) throw new Error("invalid fixture has no target");
  return { ...artifacts, targets: [...artifacts.targets, first] };
}

function failSecondWrite(writeNumber: number): Promise<void> {
  return writeNumber === 2 ? Promise.reject(new Error("write failed")) : Promise.resolve();
}

function delaySecondWrite(writeNumber: number, gate: Promise<void>): Promise<void> {
  return writeNumber === 2 ? gate : Promise.resolve();
}

function signalSecondWrite(writeNumber: number, signal: () => void): void {
  if (writeNumber === 2) signal();
}

function refreshFailureRender(renderNumber: number): TerminalAppRenderResult {
  if (renderNumber === 2) throw new Error("refresh render failed");
  return frame(String(renderNumber), `${renderNumber}   `);
}

function failRefreshRender(
  _root: string,
  context: TerminalAppRenderContext,
): TerminalAppRenderResult {
  if (context.reason === "refresh") throw new Error("refresh render failed");
  return frame("1", "1   ");
}

async function awaitWithTimeout<Value>(
  operation: Promise<Value>,
  release: () => void,
): Promise<Value> {
  const timeout = Symbol("operation-timeout");
  const timeoutGate = Promise.withResolvers<typeof timeout>();
  const timer = setTimeout(() => timeoutGate.resolve(timeout), 100);
  const result = await Promise.race([operation, timeoutGate.promise]);
  clearTimeout(timer);
  if (result === timeout) {
    release();
    throw new Error("operation did not settle before timeout");
  }
  return result;
}

interface AppFixture {
  readonly app: ReturnType<typeof createTerminalApp>;
  readonly closeCalls: number[];
  readonly frames: string[];
  readonly focus: FocusManager;
  readonly host: NodeTerminalHost;
  readonly interaction: InputInteractionHost;
  readonly writes: number[];
}

interface FixtureOptions {
  readonly onCommand?: (invocation: CommandInvocation) => undefined;
  readonly onCommandAsync?: (invocation: CommandInvocation) => undefined | Promise<void>;
  readonly onKey?: (event: InputKeyEvent) => boolean | void;
  readonly onWriteStart?: (writeNumber: number) => void;
  readonly readDelay?: (readNumber: number) => Promise<void>;
  readonly reads?: readonly FixtureRead[];
  readonly trace?: string[];
  readonly writeDelay?: (writeNumber: number) => Promise<void>;
}

function fixture(options: FixtureOptions = {}): AppFixture {
  const terminalRoute = route();
  const capabilities = new CapabilityLedger({
    route: terminalRoute.routeId,
    routeGeneration: terminalRoute.routeGeneration,
  });
  const parser = new InputParser({ routeGeneration: terminalRoute.routeGeneration });
  const reads: FixtureRead[] = [
    ...(options.reads ?? [
      {
        outcome: "input",
        input: `${String.fromCharCode(0x1b)}[<0;3;2M${String.fromCharCode(0x1b)}[<0;3;2m`,
      },
      { outcome: "input", input: "\r" },
      { outcome: "resize", columns: 80, rows: 24 },
      { outcome: "eof" },
    ]),
  ];
  const writes: number[] = [];
  let readCalls = 0;
  let writeCalls = 0;
  const sink: WriterSink = {
    write(bytes, offset) {
      writeCalls += 1;
      options.onWriteStart?.(writeCalls);
      const result = { status: "accepted" as const, acceptedBytes: bytes.byteLength - offset };
      const delay = options.writeDelay?.(writeCalls);
      if (delay === undefined) {
        writes.push(...bytes.subarray(offset));
        return result;
      }
      return delay.then(() => {
        writes.push(...bytes.subarray(offset));
        return result;
      });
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
    read: () => {
      readCalls += 1;
      const result = reads.shift() ?? { outcome: "eof" };
      const delay = options.readDelay?.(readCalls);
      return delay === undefined ? result : delay.then(() => result);
    },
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
    onCommandAsync: options.onCommandAsync,
    onKey: options.onKey,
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
  return { app, closeCalls, focus, frames, host, interaction, writes };
}

describe("SyTUI terminal app runner", () => {
  it("shares concurrent start callers while the initial frame is opening", async () => {
    const fixtureState = fixture();
    const first = fixtureState.app.start();
    const second = fixtureState.app.start();

    expect(second).toBe(first);
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(fixtureState.app.snapshot).toMatchObject({ state: "active", framesWritten: 1 });
    await fixtureState.app.close();
  });

  it("cancels startup before a delayed host can render after close", async () => {
    const fixtureState = fixture();
    const openedSnapshot = Object.freeze({
      ...fixtureState.host.snapshot,
      acceptedRoute: acceptedPlatformRoute(),
    });
    const openGate = Promise.withResolvers<typeof openedSnapshot>();
    let writes = 0;
    let renders = 0;
    vi.spyOn(fixtureState.host, "open").mockReturnValue(openGate.promise);
    vi.spyOn(fixtureState.host, "snapshot", "get").mockReturnValue(openedSnapshot);
    vi.spyOn(fixtureState.host, "write").mockImplementation(() => {
      writes += 1;
      throw new Error("write after close");
    });
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => {
        renders += 1;
        return frame("1", "1   ");
      },
    });

    try {
      const starting = app.start();
      const closing = app.close();
      openGate.resolve(openedSnapshot);

      await expect(closing).resolves.toMatchObject({ outcome: "closed" });
      await expect(starting).rejects.toMatchObject({ code: "SYTUI_APP_INVALID_STATE" });
      expect(renders).toBe(0);
      expect(writes).toBe(0);
      expect(app.snapshot).toMatchObject({ framesWritten: 0, state: "closed" });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("counts each input event once for single-event and batched reads", async () => {
    const fixtureState = fixture();
    await fixtureState.app.start();

    const batch = await fixtureState.app.step();
    expect(batch.input.events).toHaveLength(2);
    expect(batch.events).toHaveLength(2);
    expect(fixtureState.app.snapshot.inputEvents).toBe(2);

    const single = await fixtureState.app.step();
    expect(single.input.events).toHaveLength(1);
    expect(single.events).toHaveLength(1);
    expect(fixtureState.app.snapshot.inputEvents).toBe(3);

    await fixtureState.app.close();
  });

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
      onCommandAsync: async () => {
        await Promise.resolve();
        trace.push("handler");
      },
    });
    await expect(fixtureState.app.run()).resolves.toMatchObject({ outcome: "eof" });
    expect(trace).toEqual(["render", "handler", "render", "handler", "render", "render"]);
  });

  it("does not deadlock when an async handler awaits public invalidation and idle", async () => {
    const handlerStarted = Promise.withResolvers<void>();
    const listeners = new Set<() => void>();
    let value = "before";
    let facade: TerminalAppFacade<string, string> | undefined;
    const fixtureState = fixture({
      reads: [{ outcome: "input", input: "\r" }, { outcome: "eof" }],
      onCommandAsync: async () => {
        value = "after";
        handlerStarted.resolve();
        for (const listener of listeners) listener();
        await facade?.invalidate();
        await facade?.whenIdle();
      },
    });
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => value,
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const reasons: TerminalAppRenderContext["reason"][] = [];
    facade = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: (root, context) => {
        reasons.push(context.reason);
        return frame(String(reasons.length), root.padEnd(4));
      },
    });

    await facade.start();
    const run = facade.run();
    await awaitWithTimeout(handlerStarted.promise, () => void facade?.close());
    await expect(awaitWithTimeout(run, () => void facade?.close())).resolves.toMatchObject({
      outcome: "eof",
      framesWritten: 2,
    });
    expect(reasons).toEqual(["initial", "input"]);
  });

  it("makes external idle await an input-deferred repaint after a handler acknowledgement", async () => {
    const handlerStarted = Promise.withResolvers<void>();
    const renderStarted = Promise.withResolvers<void>();
    const renderGate = Promise.withResolvers<void>();
    const listeners = new Set<() => void>();
    let value = "before";
    let facade: TerminalAppFacade<string, string> | undefined;
    const fixtureState = fixture({
      reads: [{ outcome: "input", input: "\r" }, { outcome: "eof" }],
      onCommandAsync: async () => {
        value = "after";
        handlerStarted.resolve();
        for (const listener of listeners) listener();
        await facade?.invalidate();
        await facade?.whenIdle();
      },
    });
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => value,
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    let renderCount = 0;
    const renders: readonly (() => TerminalAppRenderResult | Promise<TerminalAppRenderResult>)[] = [
      () => frame("1", "before"),
      () => {
        renderStarted.resolve();
        return renderGate.promise.then(() => frame("2", "after"));
      },
    ];
    facade = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: () => invokeRender(renders, renderCount++),
    });

    await facade.start();
    const run = facade.run();
    await handlerStarted.promise;
    let idleSettled = false;
    const idle = facade.whenIdle().then(() => {
      idleSettled = true;
      return undefined;
    });
    await renderStarted.promise;
    expect(idleSettled).toBe(false);

    renderGate.resolve();
    await idle;
    await expect(run).resolves.toMatchObject({ outcome: "eof", framesWritten: 2 });
  });

  it("makes external idle observe an input-deferred repaint failure", async () => {
    const handlerStarted = Promise.withResolvers<void>();
    const listeners = new Set<() => void>();
    let value = "before";
    let facade: TerminalAppFacade<string, string> | undefined;
    const fixtureState = fixture({
      reads: [{ outcome: "input", input: "\r" }],
      onCommandAsync: async () => {
        value = "after";
        handlerStarted.resolve();
        for (const listener of listeners) listener();
        await facade?.invalidate();
        await facade?.whenIdle();
      },
    });
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => value,
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    let renderCount = 0;
    const renders: readonly (() => TerminalAppRenderResult)[] = [
      () => frame("1", "ready"),
      () => {
        throw new Error("input repaint failed");
      },
    ];
    facade = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: () => invokeRender(renders, renderCount++),
    });

    await facade.start();
    const run = facade.run();
    await handlerStarted.promise;
    await expect(facade.whenIdle()).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "input repaint failed",
    });
    await expect(run).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "input repaint failed",
    });
  });

  it("closes and reports a run when an async command never settles", async () => {
    const commandStarted = Promise.withResolvers<void>();
    const fixtureState = fixture({
      reads: [{ outcome: "input", input: "\r" }],
      onCommandAsync: () => {
        commandStarted.resolve();
        return NEVER;
      },
    });

    const run = fixtureState.app.run();
    await commandStarted.promise;

    await expect(
      awaitWithTimeout(fixtureState.app.close(), () => undefined),
    ).resolves.toMatchObject({
      outcome: "closed",
    });
    await expect(run).resolves.toMatchObject({ outcome: "closed", close: { outcome: "closed" } });
    expect(fixtureState.app.snapshot.state).toBe("closed");
  });

  it("closes and reports a run when a renderer never settles", async () => {
    const renderStarted = Promise.withResolvers<void>();
    const fixtureState = fixture({ reads: [] });
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => {
        renderStarted.resolve();
        return NEVER_RENDER;
      },
    });

    const run = app.run();
    await renderStarted.promise;

    await expect(awaitWithTimeout(app.close(), () => undefined)).resolves.toMatchObject({
      outcome: "closed",
    });
    await expect(awaitWithTimeout(run, () => undefined)).resolves.toMatchObject({
      outcome: "closed",
      close: { outcome: "closed" },
    });
    expect(app.snapshot.state).toBe("closed");
  });

  it("refreshes an active app for external state without input", async () => {
    const fixtureState = fixture();
    const reasons: string[] = [];
    const eventCounts: number[] = [];
    let value = "before";
    let renderCount = 0;
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: ({ events, reason }) => {
        reasons.push(reason);
        eventCounts.push(events.length);
        renderCount += 1;
        return frame(String(renderCount), value.padEnd(4));
      },
    });

    await app.start();
    value = "after";
    await expect(app.requestRender()).resolves.toMatchObject({ session: { outcome: "completed" } });
    expect(reasons).toEqual(["initial", "refresh"]);
    expect(eventCounts).toEqual([0, 0]);
    expect(app.snapshot).toMatchObject({ frameId: "2", framesWritten: 2, inputEvents: 0 });
    await app.close();
  });

  it("keeps a requested close distinct from a refresh cancelled by teardown", async () => {
    const renderStarted = Promise.withResolvers<void>();
    const renderGate = Promise.withResolvers<void>();
    const fixtureState = fixture();
    let renderCount = 0;
    const renders: readonly (() => TerminalAppRenderResult | Promise<TerminalAppRenderResult>)[] = [
      () => frame("1", "x   "),
      async () => {
        renderStarted.resolve();
        await renderGate.promise;
        return frame("2", "x   ");
      },
    ];
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => invokeRender(renders, renderCount++),
    });

    await app.start();
    const refresh = app.requestRender();
    await renderStarted.promise;

    const close = app.close();
    renderGate.resolve();

    await expect(refresh).rejects.toMatchObject({
      code: "SYTUI_APP_INVALID_STATE",
      received: "closing",
    });
    await expect(close).resolves.toMatchObject({ outcome: "closed" });
    expect(app.snapshot).toMatchObject({ state: "closed", framesWritten: 1 });
  });

  it("rejects an input-deferred repaint when close interrupts dispatch", async () => {
    const handlerStarted = Promise.withResolvers<void>();
    let app: ReturnType<typeof createTerminalApp> | undefined;
    const fixtureState = fixture({
      onCommandAsync: async () => {
        handlerStarted.resolve();
        await app?.requestRender();
      },
    });
    app = fixtureState.app;

    await app.start();
    const step = app.step();
    await handlerStarted.promise;
    const close = app.close();

    await expect(step).rejects.toMatchObject({
      code: "SYTUI_APP_INPUT_FAILURE",
      received: "handler threw an Error",
    });
    await expect(close).resolves.toMatchObject({ outcome: "closed" });
    expect(app.snapshot).toMatchObject({ state: "closed" });
  });

  it("returns closed when requested close cancels a deferred repaint in run", async () => {
    const handlerStarted = Promise.withResolvers<void>();
    let app: ReturnType<typeof createTerminalApp> | undefined;
    const fixtureState = fixture({
      onCommandAsync: async () => {
        handlerStarted.resolve();
        await app?.requestRender();
      },
    });
    app = fixtureState.app;

    const run = app.run();
    await handlerStarted.promise;
    const close = app.close();

    await expect(run).resolves.toMatchObject({
      close: { outcome: "closed", issues: [] },
      error: null,
      outcome: "closed",
    });
    await expect(close).resolves.toMatchObject({ outcome: "closed" });
    expect(app.snapshot).toMatchObject({ state: "closed" });
  });

  it("preserves an unrelated handler failure during requested close", async () => {
    const handlerStarted = Promise.withResolvers<void>();
    const handlerGate = Promise.withResolvers<void>();
    let app: ReturnType<typeof createTerminalApp> | undefined;
    const fixtureState = fixture({
      onCommandAsync: async () => {
        handlerStarted.resolve();
        await handlerGate.promise;
        throw new Error("handler failed");
      },
    });
    app = fixtureState.app;

    const run = app.run();
    await handlerStarted.promise;
    const close = app.close();
    handlerGate.resolve();

    await expect(run).rejects.toMatchObject({
      code: "SYTUI_APP_INPUT_FAILURE",
      received: "handler threw an Error",
    });
    await expect(close).resolves.toMatchObject({ outcome: "closed" });
    expect(app.snapshot).toMatchObject({ state: "closed" });
  });

  it("does not translate a forged requested-close error from a handler", async () => {
    const handlerStarted = Promise.withResolvers<void>();
    const handlerGate = Promise.withResolvers<void>();
    let app: ReturnType<typeof createTerminalApp> | undefined;
    const fixtureState = fixture({
      onCommandAsync: async () => {
        handlerStarted.resolve();
        await handlerGate.promise;
        throw new TerminalAppError(
          "SYTUI_APP_INVALID_STATE",
          "a terminal app that can continue",
          "closing",
          "repair the forged lifecycle error",
        );
      },
    });
    app = fixtureState.app;

    const run = app.run();
    await handlerStarted.promise;
    const close = app.close();
    handlerGate.resolve();

    await expect(run).rejects.toMatchObject({
      code: "SYTUI_APP_INPUT_FAILURE",
      received: "handler threw an Error",
    });
    await expect(close).resolves.toMatchObject({ outcome: "closed" });
    expect(app.snapshot).toMatchObject({ state: "closed" });
  });

  it("does not admit the next input after a concurrent app close", async () => {
    const handlerStarted = Promise.withResolvers<void>();
    const handlerGate = Promise.withResolvers<void>();
    const invocations: CommandInvocation[] = [];
    const fixtureState = fixture({
      reads: [{ outcome: "input", input: "\r\r" }],
      onCommandAsync: async (invocation) => {
        invocations.push(invocation);
        handlerStarted.resolve();
        await handlerGate.promise;
      },
    });

    const step = fixtureState.app.step();
    await handlerStarted.promise;
    const close = fixtureState.app.close();

    await expect(close).resolves.toMatchObject({ outcome: "closed" });
    expect(invocations).toHaveLength(1);
    handlerGate.resolve();
    await expect(step).rejects.toMatchObject({ code: "SYTUI_APP_INVALID_STATE" });
    expect(invocations).toHaveLength(1);
  });

  it("mounts a source and invalidates the terminal app when state changes", async () => {
    const fixtureState = fixture();
    const listeners = new Set<() => void>();
    let value = "before";
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => value,
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const reasons: string[] = [];
    let renderCount = 0;
    const app = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: (root, context) => {
        reasons.push(context.reason);
        renderCount += 1;
        return frame(String(renderCount), root.slice(0, 4).padEnd(4));
      },
    });

    await app.start();
    value = "after";
    for (const listener of listeners) listener();
    await app.whenIdle();

    expect(reasons).toEqual(["initial", "refresh"]);
    expect(app.snapshot).toMatchObject({ frameId: "2", framesWritten: 2, inputEvents: 0 });
    await app.close();
  });

  it("disposes source-owned resources exactly once when the app closes", async () => {
    const fixtureState = fixture();
    const dispose = vi.fn<() => void>();
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => "ready",
      render: (state) => state,
      subscribe: () => () => undefined,
      dispose,
    };
    const app = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: (root) => frame("1", root.padEnd(4)),
    });

    await app.start();
    await Promise.all([app.close(), app.close()]);

    expect(dispose).toHaveBeenCalledTimes(1);
    expect(fixtureState.closeCalls).toHaveLength(1);
  });

  it("surfaces subscription cleanup after awaited host restoration", async () => {
    const fixtureState = fixture();
    const order: string[] = [];
    const unsubscribeFailure = new Error("source unsubscribe failed");
    const originalClose = fixtureState.host.close.bind(fixtureState.host);
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => "ready",
      render: (state) => state,
      subscribe: () => () => {
        order.push("unsubscribe");
        throw unsubscribeFailure;
      },
      dispose: () => {
        order.push("dispose");
      },
    };
    vi.spyOn(fixtureState.host, "close").mockImplementation(async () => {
      order.push("host-close");
      const report = await originalClose();
      order.push("host-restored");
      return report;
    });
    const app = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: (root) => frame("1", root.padEnd(4)),
    });

    await app.start();
    const failure = await app.close().then(
      () => new Error("expected close failure"),
      (cause: unknown) => cause,
    );

    expect(failure).toBe(unsubscribeFailure);
    expect(order).toEqual(["host-close", "host-restored", "unsubscribe", "dispose"]);
    expect(fixtureState.host.snapshot.state).toBe("closed");
  });

  it("combines host close and source cleanup failures", async () => {
    const fixtureState = fixture();
    const hostFailure = new Error("host close failed");
    const cleanupFailure = new Error("source disposal failed");
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => "ready",
      render: (state) => state,
      subscribe: () => () => undefined,
      dispose: () => {
        throw cleanupFailure;
      },
    };
    vi.spyOn(fixtureState.host, "close").mockRejectedValue(hostFailure);
    const app = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: (root) => frame("1", root.padEnd(4)),
    });

    await app.start();
    const failure = await app.close().then(
      () => new Error("expected close failure"),
      (cause: unknown) => cause,
    );

    expect(failure).toBeInstanceOf(AggregateError);
    expectCombinedFailure(failure, { message: "host close failed" }, cleanupFailure);
  });

  it("preserves a render failure when source disposal also fails", async () => {
    const fixtureState = fixture();
    const cleanupFailure = new Error("source disposal failed");
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => "broken",
      render: (state) => state,
      subscribe: () => () => undefined,
      dispose: () => {
        throw cleanupFailure;
      },
    };
    const app = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: () => {
        throw new Error("initial render failed");
      },
    });

    const failure = await app.start().then(
      () => new Error("expected start failure"),
      (cause: unknown) => cause,
    );
    expectCombinedFailure(
      failure,
      { code: "SYTUI_APP_RENDER_FAILURE", received: "initial render failed" },
      cleanupFailure,
    );
    expect(app.lastError).toBe(cleanupFailure);
    expect(fixtureState.closeCalls).toHaveLength(1);
  });

  it("coalesces source invalidation raised by one input action", async () => {
    const listeners = new Set<() => void>();
    let value = "before";
    const fixtureState = fixture({
      onKey: () => {
        value = "after";
        for (const listener of listeners) {
          listener();
          listener();
          listener();
        }
        return true;
      },
    });
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => value,
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const reasons: string[] = [];
    const app = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: (root, context) => {
        reasons.push(context.reason);
        return frame(String(reasons.length), root.slice(0, 4).padEnd(4));
      },
    });

    await app.start();
    await app.app.step();
    const framesBeforeAction = app.snapshot.framesWritten;
    const write = vi.spyOn(fixtureState.host, "write");
    const step = await app.app.step();
    await app.whenIdle();

    expect(step.events.at(-1)?.event.type).toBe("key");
    expect(app.snapshot.framesWritten).toBe(framesBeforeAction + 1);
    expect(reasons).toHaveLength(framesBeforeAction + 1);
    expect(write).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("repaints a source while the next input read is pending", async () => {
    const readStarted = Promise.withResolvers<void>();
    const readGate = Promise.withResolvers<void>();
    let repaintStarted = false;
    const markRepaintStarted = (): void => {
      repaintStarted = true;
    };
    const fixtureState = fixture({
      onWriteStart: (writeNumber) => signalSecondWrite(writeNumber, markRepaintStarted),
      readDelay: () => {
        readStarted.resolve();
        return readGate.promise;
      },
    });
    const listeners = new Set<() => void>();
    let value = "before";
    let renderCount = 0;
    const reasons: string[] = [];
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => value,
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const app = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: (root, context) => {
        reasons.push(context.reason);
        renderCount += 1;
        return frame(String(renderCount), root.slice(0, 4).padEnd(4));
      },
    });

    await app.start();
    const write = vi.spyOn(fixtureState.host, "write");
    let stepSettled = false;
    const step = app.app.step().finally(() => {
      stepSettled = true;
    });
    await readStarted.promise;

    value = "after";
    for (const listener of listeners) listener();
    const idle = app.whenIdle();
    for (let index = 0; index < 32; index += 1) await Promise.resolve();

    expect(stepSettled).toBe(false);
    expect(repaintStarted).toBe(true);
    expect(app.snapshot).toMatchObject({ framesWritten: 2, frameId: "2" });
    expect(reasons).toEqual(["initial", "refresh"]);
    expect(write).toHaveBeenCalledTimes(1);

    readGate.resolve();
    await expect(step).resolves.toMatchObject({ outcome: "events" });
    await idle;
    expect(reasons).toEqual(["initial", "refresh", "input"]);
    await app.close();
  });

  it("rejects a run when a source repaint fails during a pending read", async () => {
    const readStarted = Promise.withResolvers<void>();
    const readGate = Promise.withResolvers<void>();
    const fixtureState = fixture({
      readDelay: () => {
        readStarted.resolve();
        return readGate.promise;
      },
    });
    const listeners = new Set<() => void>();
    let value = "before";
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => value,
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const app = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: failRefreshRender,
    });

    await app.start();
    const run = app.run();
    await readStarted.promise;

    value = "after";
    for (const listener of listeners) listener();
    await expect(app.whenIdle()).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "refresh render failed",
    });
    expect(listeners).toHaveLength(0);

    const runFailure = await awaitWithTimeout(
      run.then(
        () => null,
        (cause: unknown) => cause,
      ),
      readGate.resolve,
    );
    expect(runFailure).toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "refresh render failed",
    });
    expect(app.lastError).toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "refresh render failed",
    });
    expect(fixtureState.closeCalls).toHaveLength(1);
    expect(fixtureState.host.snapshot.state).toBe("closed");
    expect(fixtureState.host.snapshot.session.state).toBe("closed");
    expect(fixtureState.host.snapshot.session.mode.leases).toHaveLength(0);

    readGate.resolve();
  });

  it("keeps a source repaint failure when the pending read exits normally", async () => {
    const readStarted = Promise.withResolvers<void>();
    const readGate = Promise.withResolvers<void>();
    const fixtureState = fixture({
      reads: [{ outcome: "eof" }],
      readDelay: () => {
        readStarted.resolve();
        return readGate.promise;
      },
    });
    const listeners = new Set<() => void>();
    let value = "before";
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => value,
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const app = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: failRefreshRender,
    });

    await app.start();
    const run = app.run();
    await readStarted.promise;

    value = "after";
    for (const listener of listeners) listener();
    await expect(app.whenIdle()).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "refresh render failed",
    });

    readGate.resolve();
    await expect(run).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "refresh render failed",
    });
    expect(fixtureState.closeCalls).toHaveLength(1);
    expect(fixtureState.host.snapshot.state).toBe("closed");
  });

  it("waits for an external repaint before tearing down the terminal", async () => {
    const renderStarted = Promise.withResolvers<void>();
    const renderGate = Promise.withResolvers<void>();
    const fixtureState = fixture();
    const listeners = new Set<() => void>();
    const renderWaits: Array<(() => Promise<void>) | undefined> = [
      undefined,
      async () => {
        renderStarted.resolve();
        await renderGate.promise;
      },
    ];
    let value = "before";
    let renderCount = 0;
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => value,
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const app = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: async (root) => {
        renderCount += 1;
        const wait = renderWaits.shift();
        await wait?.();
        return frame(String(renderCount), root.slice(0, 4).padEnd(4));
      },
    });

    await app.start();
    value = "after";
    for (const listener of listeners) listener();
    await renderStarted.promise;

    let teardownSettled = false;
    const teardown = app.close().then(
      (report) => {
        teardownSettled = true;
        return report;
      },
      (cause: unknown) => {
        teardownSettled = true;
        throw cause;
      },
    );
    await Promise.resolve();
    expect(teardownSettled).toBe(false);

    renderGate.resolve();
    await expect(teardown).resolves.toMatchObject({ outcome: "closed" });
    expect(fixtureState.closeCalls).toHaveLength(1);
    expect(app.snapshot).toMatchObject({ state: "closed", inputEvents: 0 });
  });

  it("coalesces concurrent refresh requests to one trailing rerun", async () => {
    const writeGate = Promise.withResolvers<void>();
    const writeStarted = Promise.withResolvers<void>();
    const fixtureState = fixture({
      onWriteStart: (writeNumber) => signalSecondWrite(writeNumber, writeStarted.resolve),
      writeDelay: (writeNumber) => delaySecondWrite(writeNumber, writeGate.promise),
    });

    await fixtureState.app.start();
    const first = fixtureState.app.requestRender();
    await writeStarted.promise;
    const second = fixtureState.app.requestRender();
    expect(second).toBe(first);
    writeGate.resolve();
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(fixtureState.frames).toEqual(["initial:0:none", "refresh:0:1", "refresh:0:2"]);
    expect(fixtureState.app.snapshot).toMatchObject({ framesWritten: 3, frameId: "3" });
    await fixtureState.app.close();
  });

  it("reruns one refresh invalidated during a deferred write", async () => {
    const writeGate = Promise.withResolvers<void>();
    const writeStarted = Promise.withResolvers<void>();
    let app: ReturnType<typeof createTerminalApp> | undefined;
    let rerun: ReturnType<ReturnType<typeof createTerminalApp>["requestRender"]> | undefined;
    const writeStartActions: Array<(() => void) | undefined> = [
      undefined,
      () => {
        writeStarted.resolve();
        rerun = app?.requestRender();
      },
    ];
    const fixtureState = fixture({
      onWriteStart: () => writeStartActions.shift()?.(),
      writeDelay: (writeNumber) => delaySecondWrite(writeNumber, writeGate.promise),
    });
    let renderCount = 0;
    app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => {
        renderCount += 1;
        return frame(String(renderCount), `${renderCount}   `);
      },
    });

    await app.start();
    const refresh = app.requestRender();
    await writeStarted.promise;
    writeGate.resolve();

    await expect(refresh).resolves.toMatchObject({ session: { outcome: "completed" } });
    expect(rerun).toBe(refresh);
    expect(renderCount).toBe(3);
    expect(app.snapshot).toMatchObject({ framesWritten: 3, frameId: "3" });
    await app.close();
  });

  it("serializes concurrent steps across delayed reads and writes", async () => {
    const readGate = Promise.withResolvers<void>();
    const writeGate = Promise.withResolvers<void>();
    const firstStepWriteStarted = Promise.withResolvers<void>();
    const readDelays: Array<Promise<void>> = [readGate.promise];
    const writeDelays: Array<Promise<void>> = [Promise.resolve(), writeGate.promise];
    const writeStartSignals: Array<(() => void) | undefined> = [
      undefined,
      firstStepWriteStarted.resolve,
    ];
    const fixtureState = fixture({
      onWriteStart: () => writeStartSignals.shift()?.(),
      readDelay: () => consumeDelay(readDelays),
      writeDelay: () => consumeDelay(writeDelays),
    });

    await fixtureState.app.start();
    const first = fixtureState.app.step();
    const second = fixtureState.app.step();
    await Promise.resolve();
    expect(fixtureState.frames).toEqual(["initial:0:none"]);

    readGate.resolve();
    await firstStepWriteStarted.promise;
    await Promise.resolve();
    expect(fixtureState.frames).toEqual(["initial:0:none", "input:2:1"]);

    writeGate.resolve();
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(fixtureState.frames).toEqual(["initial:0:none", "input:2:1", "input:1:2"]);
    expect(fixtureState.app.snapshot).toMatchObject({
      frameId: "3",
      framesWritten: 3,
    });
    await fixtureState.app.close();
  });

  it("publishes a complete interaction snapshot with each dynamic frame", async () => {
    const fixtureState = fixture();
    let renderCount = 0;
    let column = 2;
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => {
        renderCount += 1;
        const artifacts = interactionArtifacts(column, BigInt(renderCount));
        column = 8;
        return {
          artifacts,
          frame: frame(String(renderCount), `${renderCount}   `),
        };
      },
    });

    await app.start();
    expect(fixtureState.interaction.artifacts).toMatchObject({
      accessibility: { revision: "1" },
      focusOrder: [2n],
      hitRegions: [{ rect: { column: 2 } }],
      targets: [{ nodeId: 2n }],
    });

    await app.step();
    expect(fixtureState.interaction.artifacts).toMatchObject({
      accessibility: { revision: "2" },
      focusScopes: [{ id: "root", nodeIds: [2n] }],
      hitRegions: [{ rect: { column: 8 } }],
      parents: [{ childId: 2n, parentId: null }],
    });
  });

  it("publishes frame B registries together and dispatches them immediately", async () => {
    const invocations: CommandInvocation[] = [];
    const fixtureState = fixture({
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
    });
    let renderCount = 0;
    const sequence = [
      { artifacts: artifactA(2, 1n), frame: frame("1", "1   ") },
      { artifacts: artifactB(2n), frame: frame("2", "2   ") },
    ];
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => {
        renderCount += 1;
        return renderSequence(sequence, renderCount - 1);
      },
    });

    await app.start();
    await expect(app.step()).resolves.toMatchObject({ outcome: "events", output: { session: {} } });
    expect(fixtureState.interaction.artifacts).toMatchObject({
      bindings: [{ id: "button.activate" }, { id: "child.activate" }],
      focusScopes: [{ id: "root", nodeIds: [2n, 3n] }],
      targets: [{ nodeId: 2n }, { nodeId: 3n, parentId: 2n }],
    });

    expect(fixtureState.focus.focus(3n)).toEqual({ ok: true, value: 3n });
    expect(
      fixtureState.interaction.dispatch({
        type: "key",
        key: "space",
        modifiers: [],
        routeGeneration: "1",
      }),
    ).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "child.activate" }, targetId: 3n },
    });
    const pointerEvents = new InputParser({ routeGeneration: "1" }).feed(
      `${String.fromCharCode(0x1b)}[<0;9;2M${String.fromCharCode(0x1b)}[<0;9;2m`,
      { atMs: 1 },
    );
    expect(fixtureState.interaction.dispatchBatch(pointerEvents)).toMatchObject([
      { ok: true, value: { targetId: 3n } },
      { ok: true, value: { command: { commandId: "child.activate" }, targetId: 3n } },
    ]);
    expect(invocations.map((invocation) => invocation.commandId)).toContain("child.activate");
  });

  it("rejects a frame-only render after publishing interaction artifacts", async () => {
    const fixtureState = fixture();
    const renders: readonly (() => TerminalAppRenderResult)[] = [
      () => ({ artifacts: artifactA(2, 1n), frame: frame("1", "1   ") }),
      () => frame("2", "2   "),
    ];
    let renderCount = 0;
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => invokeRender(renders, renderCount++),
    });

    await app.start();
    const writesBefore = fixtureState.writes.length;
    await expect(app.step()).rejects.toMatchObject({
      code: "SYTUI_APP_ARTIFACT_FAILURE",
      expected: "a complete interaction artifact snapshot or explicit artifact reuse",
    });
    expect(fixtureState.writes.length).toBe(writesBefore);
    expect(fixtureState.interaction.artifacts).toMatchObject({ sceneRevision: "1" });
    expect(app.snapshot).toMatchObject({ state: "failed", frameId: "1" });
    await fixtureState.app.close();
  });

  it("leases publication while a delayed write blocks artifact replacement", async () => {
    const writeGate = Promise.withResolvers<void>();
    const writeStarted = Promise.withResolvers<void>();
    const fixtureState = fixture({
      onWriteStart: (writeNumber) => signalSecondWrite(writeNumber, writeStarted.resolve),
      writeDelay: (writeNumber) => delaySecondWrite(writeNumber, writeGate.promise),
    });
    let renderCount = 0;
    const sequence = [
      { artifacts: artifactA(2, 1n), frame: frame("1", "1   ") },
      { artifacts: artifactB(2n), frame: frame("2", "2   ") },
    ];
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => {
        const rendered = renderSequence(sequence, renderCount);
        renderCount += 1;
        return rendered;
      },
    });

    await app.start();
    const bypassPreparation = preparedArtifact(
      fixtureState.interaction.prepareArtifacts(artifactA(2, 3n)),
    );
    const step = app.step();
    await writeStarted.promise;
    expect(fixtureState.interaction.prepareArtifacts(artifactB(2n))).toMatchObject({
      ok: false,
      error: { operation: "interaction.artifacts.prepare" },
    });
    expect(fixtureState.interaction.commitArtifacts(bypassPreparation)).toMatchObject({
      ok: false,
      error: { operation: "interaction.artifacts.commit" },
    });
    expect(fixtureState.interaction.replaceArtifacts(artifactA(2, 3n))).toMatchObject({
      ok: false,
      error: {
        operation: "interaction.artifacts.replace",
        received: ["renderer publication is in progress"],
      },
    });
    writeGate.resolve();
    await expect(step).resolves.toMatchObject({ output: { session: { outcome: "completed" } } });
    expect(fixtureState.interaction.artifacts).toMatchObject({ sceneRevision: "2" });
    await fixtureState.app.close();
  });

  it("pins artifact identity across a delayed write and rejects a stale revision", async () => {
    const writeGate = Promise.withResolvers<void>();
    const writeStarted = Promise.withResolvers<void>();
    const fixtureState = fixture({
      onWriteStart: () => writeStarted.resolve(),
      writeDelay: () => writeGate.promise,
    });
    const firstArtifacts = artifactA(2, 1n);
    let renderCount = 0;
    const sequence = [
      { artifacts: firstArtifacts, frame: frame("1", "1   ") },
      { artifacts: artifactA(2, 3n), frame: frame("2", "2   ") },
    ];
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => {
        const rendered = renderSequence(sequence, renderCount);
        renderCount += 1;
        return rendered;
      },
    });

    const start = app.start();
    await writeStarted.promise;
    Object.assign(firstArtifacts, { sceneRevision: "99", sessionGeneration: "8" });
    writeGate.resolve();
    await start;

    expect(fixtureState.interaction.artifacts).toMatchObject({
      sceneRevision: "1",
      sessionGeneration: "1",
    });
    const writesBefore = fixtureState.writes.length;
    await expect(app.step()).rejects.toMatchObject({
      code: "SYTUI_APP_ARTIFACT_FAILURE",
      expected: "artifacts with the same scene revision as the rendered frame",
    });
    expect(fixtureState.writes.length).toBe(writesBefore);
    expect(app.snapshot).toMatchObject({ frameId: "1", framesWritten: 1 });
    await fixtureState.app.close();
  });

  it("rejects a new artifact session generation before writing", async () => {
    const fixtureState = fixture();
    let renderCount = 0;
    const sequence = [
      { artifacts: artifactA(2, 1n), frame: frame("1", "1   ") },
      {
        artifacts: withSessionGeneration(artifactA(2, 2n), "2"),
        frame: frame("2", "2   "),
      },
    ];
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => {
        const rendered = renderSequence(sequence, renderCount);
        renderCount += 1;
        return rendered;
      },
    });

    await app.start();
    const writesBefore = fixtureState.writes.length;
    await expect(app.step()).rejects.toMatchObject({
      code: "SYTUI_APP_ARTIFACT_FAILURE",
      expected: "artifacts with the same session generation as the active terminal app",
    });
    expect(fixtureState.writes.length).toBe(writesBefore);
    expect(app.snapshot).toMatchObject({ frameId: "1", framesWritten: 1 });
    await fixtureState.app.close();
  });

  it("rejects an invalid frame B before writing and keeps frame A dispatchable", async () => {
    const invocations: CommandInvocation[] = [];
    const fixtureState = fixture({
      onCommand: (invocation) => {
        invocations.push(invocation);
      },
    });
    let renderCount = 0;
    const sequence = [
      { artifacts: artifactA(2, 1n), frame: frame("1", "1   ") },
      { artifacts: duplicateTargetArtifact(artifactB(2n)), frame: frame("2", "2   ") },
    ];
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => {
        renderCount += 1;
        return renderSequence(sequence, renderCount - 1);
      },
    });

    await app.start();
    const writesBefore = fixtureState.writes.length;
    await expect(app.step()).rejects.toMatchObject({ code: "SYTUI_APP_ARTIFACT_FAILURE" });
    expect(fixtureState.writes.length).toBe(writesBefore);
    expect(fixtureState.interaction.artifacts).toMatchObject({
      accessibility: { revision: "1" },
      bindings: [{ id: "button.activate" }, { id: "legacy.activate" }],
      targets: [{ nodeId: 2n }, { nodeId: 4n }],
    });
    expect(
      fixtureState.interaction.dispatch({
        type: "key",
        key: "enter",
        modifiers: [],
        routeGeneration: "1",
      }),
    ).toMatchObject({
      ok: true,
      value: { handled: true, command: { commandId: "button.activate" }, targetId: 2n },
    });
    expect(invocations.map((invocation) => invocation.commandId)).toContain("button.activate");
  });

  it("keeps frame A registries when frame B write fails", async () => {
    const fixtureState = fixture({ writeDelay: failSecondWrite });
    let commits = 0;
    let renderCount = 0;
    const sequence = [
      { artifacts: artifactA(2, 1n), frame: frame("1", "1   ") },
      { artifacts: artifactB(2n), frame: frame("2", "2   ") },
    ];
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => {
        renderCount += 1;
        const rendered = renderSequence(sequence, renderCount - 1);
        return {
          ...rendered,
          onCommit: () => {
            commits += 1;
          },
        };
      },
    });

    await app.start();
    expect(commits).toBe(1);
    await expect(app.step()).rejects.toMatchObject({ code: "SYTUI_APP_WRITE_FAILURE" });
    expect(commits).toBe(1);
    expect(fixtureState.interaction.artifacts).toMatchObject({
      accessibility: { revision: "1" },
      bindings: [{ id: "button.activate" }, { id: "legacy.activate" }],
      targets: [{ nodeId: 2n }, { nodeId: 4n }],
    });
    expect(app.snapshot).toMatchObject({ frameId: "1", framesWritten: 1 });
  });

  it("marks an input-step render failure as terminally failed", async () => {
    const fixtureState = fixture();
    const renders: readonly (() => TerminalAppRenderResult)[] = [
      () => ({ artifacts: artifactA(2, 1n), frame: frame("1", "1   ") }),
      () => {
        throw new Error("step render failed");
      },
    ];
    let renderCount = 0;
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => invokeRender(renders, renderCount++),
    });

    await app.start();
    await expect(app.step()).rejects.toMatchObject({ code: "SYTUI_APP_RENDER_FAILURE" });
    expect(app.snapshot).toMatchObject({
      frameId: "1",
      framesWritten: 1,
      state: "failed",
    });
    await expect(fixtureState.app.close()).resolves.toMatchObject({ outcome: "closed" });
    expect(fixtureState.closeCalls).toHaveLength(1);
    expect(fixtureState.app.snapshot.state).toBe("closed");
  });

  it("rejects refresh requests after close", async () => {
    const fixtureState = fixture();
    await fixtureState.app.start();
    await fixtureState.app.close();

    await expect(fixtureState.app.requestRender()).rejects.toMatchObject({
      code: "SYTUI_APP_INVALID_STATE",
      received: "closed",
    });
  });

  it("fails refresh and rejects later requests after the app enters failed state", async () => {
    const fixtureState = fixture();
    let renderCount = 0;
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => refreshFailureRender((renderCount += 1)),
    });

    await app.start();
    await expect(app.requestRender()).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "refresh render failed",
    });
    expect(app.snapshot).toMatchObject({ state: "closed", framesWritten: 1, frameId: "1" });
    await expect(app.requestRender()).rejects.toMatchObject({
      code: "SYTUI_APP_INVALID_STATE",
      received: "closed",
    });
    await app.close();
  });

  it("records the committed frame before a post-publication callback fails", async () => {
    const fixtureState = fixture();
    const app = createTerminalApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => ({
        artifacts: artifactA(2, 1n),
        frame: frame("1", "1   "),
        onCommit: () => {
          throw new Error("commit failed");
        },
      }),
    });

    await expect(app.start()).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "commit failed",
    });
    expect(app.snapshot).toMatchObject({
      frameId: "1",
      framesWritten: 1,
      state: "closed",
    });
    expect(fixtureState.interaction.artifacts).toMatchObject({
      accessibility: { revision: "1" },
      bindings: [{ id: "button.activate" }, { id: "legacy.activate" }],
    });
    expect(fixtureState.closeCalls).toHaveLength(1);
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

  it("disposes a source subscription when initial mounting fails", async () => {
    const fixtureState = fixture();
    const listeners = new Set<() => void>();
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => "broken",
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const app = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: () => {
        throw new Error("initial render failed");
      },
    });

    await expect(app.start()).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "initial render failed",
    });
    expect(listeners).toHaveLength(0);
    expect(fixtureState.closeCalls).toHaveLength(1);
    expect(fixtureState.host.snapshot.state).toBe("closed");
    expect(fixtureState.host.snapshot.session.state).toBe("closed");
    expect(fixtureState.host.snapshot.session.mode.leases).toHaveLength(0);
    expect(() => app.invalidate()).toThrowError(/SYTUI_APP_INVALID_STATE/);
  });

  it("waits for the lifecycle join before source cleanup after initial failure", async () => {
    const fixtureState = fixture();
    const beforeStarted = Promise.withResolvers<void>();
    const beforeGate = Promise.withResolvers<void>();
    const order: string[] = [];
    const listeners = new Set<() => void>();
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => "broken",
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          order.push("unsubscribe");
          listeners.delete(listener);
        };
      },
      dispose: () => {
        order.push("dispose");
      },
    };
    const app = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      beforeSourceCleanup: async () => {
        order.push("before");
        beforeStarted.resolve();
        await beforeGate.promise;
        order.push("before-complete");
      },
      renderRoot: () => {
        throw new Error("initial render failed");
      },
    });

    const starting = app.start();
    await beforeStarted.promise;
    expect(order).toEqual(["before"]);
    expect(listeners).toHaveLength(1);

    beforeGate.resolve();
    await expect(starting).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "initial render failed",
    });
    expect(order).toEqual(["before", "before-complete", "unsubscribe", "dispose"]);
    expect(listeners).toHaveLength(0);
  });

  it("joins lifecycle cleanup before disposing after a background refresh failure", async () => {
    const fixtureState = fixture();
    const beforeStarted = Promise.withResolvers<void>();
    const beforeGate = Promise.withResolvers<void>();
    const cleanupFinished = Promise.withResolvers<void>();
    const order: string[] = [];
    const listeners = new Set<() => void>();
    let failed = false;
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => "state",
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          order.push("unsubscribe");
          listeners.delete(listener);
        };
      },
      dispose: () => {
        order.push("dispose");
        cleanupFinished.resolve();
      },
    };
    const app = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      beforeSourceCleanup: async () => {
        order.push("before");
        beforeStarted.resolve();
        await beforeGate.promise;
        order.push("before-complete");
      },
      renderRoot: (root, context) => renderRefreshFailureAfterStateChange(root, context, failed),
    });

    await app.start();
    failed = true;
    for (const listener of listeners) listener();
    const idle = app.whenIdle();
    await beforeStarted.promise;
    expect(order).toEqual(["before"]);
    expect(listeners).toHaveLength(1);
    expect(app.lastError).toBeNull();

    beforeGate.resolve();
    await expect(idle).rejects.toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "refresh render failed",
    });
    await cleanupFinished.promise;
    for (let index = 0; index < 4; index += 1) await Promise.resolve();
    expect(order).toEqual(["before", "before-complete", "unsubscribe", "dispose"]);
    expect(listeners).toHaveLength(0);
    expect(app.lastError).toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "refresh render failed",
    });
    expect(() => app.invalidate()).toThrowError(/SYTUI_APP_INVALID_STATE/);
  });

  it("runs lifecycle cleanup once for explicit low-level disposal", async () => {
    const fixtureState = fixture();
    const beforeStarted = Promise.withResolvers<void>();
    const beforeGate = Promise.withResolvers<void>();
    const order: string[] = [];
    let disposeCalls = 0;
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => "state",
      render: (state) => state,
      subscribe: () => () => {
        order.push("unsubscribe");
      },
      dispose: () => {
        disposeCalls += 1;
        order.push("dispose");
      },
    };
    const app = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      beforeSourceCleanup: async () => {
        order.push("before");
        beforeStarted.resolve();
        await beforeGate.promise;
      },
      renderRoot: () => frame("1", "1   "),
    });

    app.dispose();
    app.dispose();
    await beforeStarted.promise;
    expect(order).toEqual(["before"]);
    beforeGate.resolve();
    for (let index = 0; index < 4; index += 1) await Promise.resolve();
    expect(order).toEqual(["before", "unsubscribe", "dispose"]);
    expect(disposeCalls).toBe(1);
    expect(() => app.start()).toThrowError(/SYTUI_APP_INVALID_STATE/);
  });

  it("preserves the primary failure when lifecycle and source cleanup both fail", async () => {
    const fixtureState = fixture();
    const beforeFailure = new Error("interaction lifecycle cleanup failed");
    const sourceFailure = new Error("source cleanup failed");
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => "broken",
      render: (state) => state,
      subscribe: () => () => undefined,
      dispose: () => {
        throw sourceFailure;
      },
    };
    const app = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      beforeSourceCleanup: () => {
        throw beforeFailure;
      },
      renderRoot: () => {
        throw new Error("initial render failed");
      },
    });

    const failure = await app.start().then(
      () => new Error("expected start failure"),
      (cause: unknown) => cause,
    );
    const combined = requireAggregateFailure(failure, "expected combined start failure");
    expect(combined.errors[0]).toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      received: "initial render failed",
    });
    const cleanup = requireAggregateFailure(
      combined.errors[1],
      "expected combined cleanup failure",
    );
    expect(cleanup.errors).toContain(beforeFailure);
    expect(cleanup.errors).toContain(sourceFailure);
  });

  it("preserves the start failure when source cleanup also fails", async () => {
    const fixtureState = fixture();
    const listeners = new Set<() => void>();
    const cleanupFailure = new Error("source cleanup failed");
    const source: TerminalAppSource<string, string> = {
      getSnapshot: () => "broken",
      render: (state) => state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
          throw cleanupFailure;
        };
      },
    };
    const app = createApp({
      host: fixtureState.host,
      interaction: fixtureState.interaction,
      profile: { kind: "plain" },
      resourceProfile: resource(),
      source,
      renderRoot: () => {
        throw new Error("initial render failed");
      },
    });

    const failure = await app.start().then(
      () => new Error("expected start failure"),
      (cause: unknown) => cause,
    );
    expectCombinedFailure(
      failure,
      { code: "SYTUI_APP_RENDER_FAILURE", received: "initial render failed" },
      cleanupFailure,
    );
    expect(app.lastError).toBe(cleanupFailure);
    expect(listeners).toHaveLength(0);
    expect(fixtureState.closeCalls).toHaveLength(1);
  });
});

import { describe, expect, it } from "vitest";

import { composeCellFrame, type CellFrameInput } from "@sytui/core";
import type { CellFrame, ResourceProfile, RouteEvidence, TerminalTransaction } from "@sytui/spec";
import {
  CapabilityLedger,
  InputParser,
  ModeLeaseError,
  ModeLeaseManager,
  NodeTerminalHost,
  NodeTerminalHostError,
  PLAIN_ADAPTER,
  POSIX_TTY_ADAPTER,
  ProbeBroker,
  SerializedWriter,
  TerminalSession,
  TerminalSessionError,
  encodeTerminalTransaction,
  type ActiveProbeSnapshot,
  type InputParserEvent,
  type InputParserFeedOptions,
  type InputParserFeedResult,
  type InputParserRemainderContinuation,
  type ModeController,
  type NodeHostTeardownScheduler,
  type NodeHostReadReceipt,
  type NodeTerminalHandle,
  type NodeTerminalHandleCloseResult,
  type NodeTerminalHandleOpenResult,
  type NodeTerminalHandleReadResult,
  type PlatformOpenPlan,
  type PlatformTeardownPlan,
  type PlainRouteConfiguration,
  type PosixTtyRouteConfiguration,
  type ProbeBrokerOptions,
  type ProbeBrokerSnapshot,
  type SessionCloseReport,
  type SessionParser,
  type TerminalSessionOptions,
  type WriterSink,
} from "../src/index.ts";

const HASH = "a".repeat(64);
const NEVER = new Promise<void>(() => undefined);
const ESC = String.fromCharCode(0x1b);

interface HarnessOptions {
  readonly clockNow?: () => number;
  readonly handleClose?: NodeTerminalHandle["close"];
  readonly handleCloseResult?: NodeTerminalHandleCloseResult;
  readonly handleOpen?: NodeTerminalHandle["open"];
  readonly handleOpenResult?: NodeTerminalHandleOpenResult;
  readonly handleRead?: NodeTerminalHandle["read"];
  readonly maxEventsPerFeed?: number;
  readonly maxInputBytes?: number;
  readonly probeClose?: () => Promise<ProbeBrokerSnapshot>;
  readonly parser?: SessionParser;
  readonly plainRoute?: boolean;
  readonly reads?: readonly NodeTerminalHandleReadResult[];
  readonly scheduler?: NodeHostTeardownScheduler;
  readonly sessionClose?: () => Promise<SessionCloseReport>;
  readonly sessionRouteGeneration?: string;
  readonly sequenceTimeoutMs?: number;
  readonly writerWrite?: WriterSink["write"];
  readonly writerCloseFailure?: boolean;
}

interface HostHarness {
  readonly calls: string[];
  readonly capabilities: CapabilityLedger;
  readonly closePlans: PlatformTeardownPlan[];
  readonly host: NodeTerminalHost;
  readonly openPlans: PlatformOpenPlan[];
  readonly route: RouteEvidence;
  readonly session: TerminalSession;
  readonly teardownOrder: string[];
  readonly written: number[];
}

class OrderedTerminalSession extends TerminalSession {
  readonly #closeAction: (() => Promise<SessionCloseReport>) | undefined;
  readonly #teardownOrder: string[];

  constructor(
    options: TerminalSessionOptions,
    teardownOrder: string[],
    closeAction?: () => Promise<SessionCloseReport>,
  ) {
    super(options);
    this.#teardownOrder = teardownOrder;
    this.#closeAction = closeAction;
  }

  override close(): Promise<SessionCloseReport> {
    this.#teardownOrder.push("session");
    if (this.#closeAction !== undefined) return this.#closeAction();
    return super.close();
  }
}

class OrderedProbeBroker extends ProbeBroker {
  readonly #closeAction: (() => Promise<ProbeBrokerSnapshot>) | undefined;
  readonly #teardownOrder: string[];

  constructor(
    options: ProbeBrokerOptions,
    teardownOrder: string[],
    closeAction?: () => Promise<ProbeBrokerSnapshot>,
  ) {
    super(options);
    this.#teardownOrder = teardownOrder;
    this.#closeAction = closeAction;
  }

  override close(): Promise<ProbeBrokerSnapshot> {
    this.#teardownOrder.push("probes");
    if (this.#closeAction !== undefined) return this.#closeAction();
    return super.close();
  }
}

class StalledFeedResult extends Array<InputParserEvent> implements InputParserFeedResult {
  declare readonly events: readonly InputParserEvent[];
  declare readonly acceptedBytes: number;
  declare readonly acceptedByteOffset: number;
  declare readonly remainder: Uint8Array;
  declare readonly remainderContinuation: InputParserFeedResult["remainderContinuation"];

  static get [Symbol.species](): ArrayConstructor {
    return Array;
  }

  constructor(
    events: readonly InputParserEvent[],
    acceptedBytes: number,
    remainder: Uint8Array,
    remainderContinuation: InputParserFeedResult["remainderContinuation"] = null,
  ) {
    super(...events);
    Object.defineProperties(this, {
      events: { value: this, enumerable: false },
      acceptedBytes: { value: acceptedBytes, enumerable: false },
      acceptedByteOffset: { value: acceptedBytes, enumerable: false },
      remainder: { value: remainder, enumerable: false },
      remainderContinuation: { value: remainderContinuation, enumerable: false },
    });
  }
}

class StalledInputParser extends InputParser {
  override feed(
    input: Uint8Array | string,
    _options?: InputParserFeedOptions,
  ): InputParserFeedResult {
    const remainder = input instanceof Uint8Array ? input : new TextEncoder().encode(input);
    return new StalledFeedResult([], 0, remainder);
  }
}

class PublicContinuationInputParser extends InputParser {
  #firstFeed = true;

  constructor() {
    super({ limits: { maxInputBytes: 3 }, routeGeneration: "1" });
  }

  override feed(
    input: Uint8Array | string,
    options?: InputParserFeedOptions,
  ): InputParserFeedResult {
    if (!this.#firstFeed) return super.feed(input, options);
    this.#firstFeed = false;
    const continuation: InputParserRemainderContinuation = Object.freeze({
      next: () =>
        Object.freeze({
          bytes: Uint8Array.of(0x63),
          continuation: null,
        }),
    });
    return new StalledFeedResult(
      [{ type: "text", text: "a", routeGeneration: "1" }],
      1,
      Uint8Array.of(0x62),
      continuation,
    );
  }
}

interface Deferred<Value> {
  readonly promise: Promise<Value>;
  reject(cause: unknown): void;
  resolve(value: Value): void;
}

function deferred<Value>(): Deferred<Value> {
  const callbacks: {
    reject?: (cause: unknown) => void;
    resolve?: (value: Value) => void;
  } = {};
  const promise = new Promise<Value>((resolve, reject) => {
    callbacks.resolve = resolve;
    callbacks.reject = reject;
  });
  return Object.freeze({
    promise,
    resolve(value: Value) {
      const resolve = callbacks.resolve;
      if (resolve === undefined) throw new Error("deferred resolve callback unavailable");
      resolve(value);
    },
    reject(cause: unknown) {
      const reject = callbacks.reject;
      if (reject === undefined) throw new Error("deferred reject callback unavailable");
      reject(cause);
    },
  });
}

function queuedHandleReads(
  reads: readonly Promise<NodeTerminalHandleReadResult>[],
): NodeTerminalHandle["read"] {
  const queue = [...reads];
  return () =>
    queue.shift() ?? Promise.resolve({ outcome: "unavailable", reason: "read queue empty" });
}

function queuedHandleReadFactories(
  reads: readonly (() => NodeTerminalHandleReadResult | Promise<NodeTerminalHandleReadResult>)[],
): NodeTerminalHandle["read"] {
  const queue = [...reads];
  return () => {
    const next = queue.shift();
    return next === undefined
      ? Promise.resolve({ outcome: "unavailable" as const, reason: "read queue empty" })
      : next();
  };
}

function oneInputThen(followup: Promise<NodeTerminalHandleReadResult>): NodeTerminalHandle["read"] {
  let first = true;
  return () => {
    if (first) {
      first = false;
      return { outcome: "input", input: ESC };
    }
    return followup;
  };
}

function deadlineScheduler(
  deadline: Promise<void>,
  onSchedule: (timeoutMs: number) => void,
  onCancel: () => void,
): NodeHostTeardownScheduler {
  let first = true;
  return {
    schedule(timeoutMs) {
      onSchedule(timeoutMs);
      const expiration = first ? deadline : NEVER;
      first = false;
      return { expired: expiration, cancel: onCancel };
    },
  };
}

interface InjectedSessionCloseOptions {
  readonly activeAcceptedByteOffset?: number;
  readonly activeTransactionId?: string | null;
  readonly errors?: SessionCloseReport["errors"];
  readonly modeErrors?: SessionCloseReport["modeReport"]["errors"];
  readonly queuedBytes?: number;
  readonly queuedTransactions?: number;
  readonly writerState?: SessionCloseReport["writer"]["state"];
}

function injectedSessionCloseReport(options: InjectedSessionCloseOptions = {}): SessionCloseReport {
  return {
    state: "closed",
    modeReport: { restored: [], errors: options.modeErrors ?? [] },
    writer: {
      state: options.writerState ?? "closed",
      queuedTransactions: options.queuedTransactions ?? 0,
      queuedBytes: options.queuedBytes ?? 0,
      activeTransactionId: options.activeTransactionId ?? null,
      activeAcceptedByteOffset: options.activeAcceptedByteOffset ?? 0,
    },
    errors: options.errors ?? [],
  };
}

function injectedProbeCloseSnapshot(
  overrides: Readonly<Partial<ProbeBrokerSnapshot>> = {},
): ProbeBrokerSnapshot {
  return {
    route: "route-1",
    routeGeneration: "1",
    epoch: "0",
    firstUsableFrame: false,
    active: null,
    quarantinedReplies: 0,
    cleanupPending: false,
    cleanupState: "clean",
    closed: true,
    ...overrides,
  };
}

function injectedActiveProbeSnapshot(): ActiveProbeSnapshot {
  return {
    probeId: "probe-1",
    feature: "focus-events",
    leaseId: "probe:1:0:1",
    routeGeneration: "1",
    epoch: "0",
    startedAtMs: 10,
    deadlineMs: 20,
    replyCount: 0,
    maxReplies: 8,
    phase: "waiting",
  };
}

function oversizedSessionErrorCloseReport(): SessionCloseReport {
  const error = new TerminalSessionError(
    "SYTUI_SESSION_RESTORE_FAILURE",
    "successful terminal restoration",
    "injected restoration failure",
    "restore the terminal before reopening the route",
  );
  return injectedSessionCloseReport({
    errors: Array.from({ length: 1_024 }, () => error),
  });
}

function oversizedModeErrorCloseReport(): SessionCloseReport {
  const error = new ModeLeaseError(
    "SYTUI_MODE_CONTROLLER_FAILURE",
    "successful mode restoration",
    "injected mode restoration failure",
    "restore terminal mode state before reopening the route",
  );
  return injectedSessionCloseReport({
    modeErrors: Array.from({ length: 1_024 }, () => error),
  });
}

function publicErrorDiagnostics(error: NodeTerminalHostError): readonly string[] {
  return [error.message, error.expected, error.received, error.remedy];
}

function route(): RouteEvidence {
  return {
    routeId: "route-1",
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

function plainConfiguration(routeEvidence: RouteEvidence): PlainRouteConfiguration {
  return {
    kind: "plain",
    adapterVersion: "0.1",
    configurationRevision: "0.1",
    route: routeEvidence,
    profile: { kind: "plain", revision: "0.1" },
  };
}

function createHarness(options: HarnessOptions = {}): HostHarness {
  const routeEvidence = route();
  const calls: string[] = [];
  const teardownOrder: string[] = [];
  const written: number[] = [];
  const openPlans: PlatformOpenPlan[] = [];
  const closePlans: PlatformTeardownPlan[] = [];
  const reads = [...(options.reads ?? [])];
  const sessionRouteGeneration = options.sessionRouteGeneration ?? routeEvidence.routeGeneration;
  const modeController: ModeController = {
    read(mode) {
      calls.push(`mode:read:${mode}`);
      return "disabled";
    },
    set(mode, enabled) {
      calls.push(`mode:set:${mode}:${enabled ? "enabled" : "disabled"}`);
    },
  };
  const sink: WriterSink = {
    write(bytes, offset) {
      calls.push(`writer:write:${offset}`);
      written.push(...bytes.subarray(offset));
      if (options.writerWrite !== undefined) return options.writerWrite(bytes, offset);
      return { status: "accepted", acceptedBytes: bytes.byteLength - offset };
    },
    close() {
      calls.push("writer:close");
      if (options.writerCloseFailure === true) throw new Error("injected writer close failure");
    },
  };
  const parser =
    options.parser ??
    new InputParser({
      limits:
        options.sequenceTimeoutMs === undefined &&
        options.maxEventsPerFeed === undefined &&
        options.maxInputBytes === undefined
          ? undefined
          : {
              ...(options.sequenceTimeoutMs === undefined
                ? {}
                : { sequenceTimeoutMs: options.sequenceTimeoutMs }),
              ...(options.maxEventsPerFeed === undefined
                ? {}
                : { maxEventsPerFeed: options.maxEventsPerFeed }),
              ...(options.maxInputBytes === undefined
                ? {}
                : { maxInputBytes: options.maxInputBytes }),
            },
      routeGeneration: sessionRouteGeneration,
    });
  const session = new OrderedTerminalSession(
    {
      parser,
      writer: new SerializedWriter(sink),
      modes: new ModeLeaseManager(modeController),
      initialModes: ["raw"],
      routeGeneration: sessionRouteGeneration,
      surfaceId: "host-test",
    },
    teardownOrder,
    options.sessionClose,
  );
  const capabilities = new CapabilityLedger({
    route: routeEvidence.routeId,
    routeGeneration: routeEvidence.routeGeneration,
  });
  const probes = new OrderedProbeBroker(
    {
      ledger: capabilities,
      parserLeases: {
        acquire(context) {
          return Object.freeze({ ...context, release: () => undefined });
        },
      },
      querySink: { send: () => undefined },
    },
    teardownOrder,
    options.probeClose,
  );
  const handle: NodeTerminalHandle = {
    open(plan) {
      calls.push(`handle:open:${plan.kind}`);
      openPlans.push(plan);
      if (options.handleOpen !== undefined) return options.handleOpen(plan);
      return options.handleOpenResult ?? { outcome: "opened" };
    },
    read() {
      calls.push("handle:read");
      if (options.handleRead !== undefined) return options.handleRead();
      return reads.shift() ?? { outcome: "unavailable", reason: "no injected read" };
    },
    close(plan) {
      teardownOrder.push("handle");
      calls.push(`handle:close:${plan.kind}`);
      closePlans.push(plan);
      if (options.handleClose !== undefined) return options.handleClose(plan);
      return options.handleCloseResult ?? { outcome: "closed" };
    },
  };
  const scheduler =
    options.scheduler ??
    Object.freeze<NodeHostTeardownScheduler>({
      schedule() {
        return { expired: NEVER, cancel: () => undefined };
      },
    });
  const host = new NodeTerminalHost({
    adapter: options.plainRoute === true ? PLAIN_ADAPTER : POSIX_TTY_ADAPTER,
    route:
      options.plainRoute === true
        ? plainConfiguration(routeEvidence)
        : configuration(routeEvidence),
    capabilities,
    probes,
    session,
    handle,
    clock: { now: options.clockNow ?? (() => 10) },
    teardown: { scheduler, timeoutMs: 100 },
  });
  return {
    calls,
    capabilities,
    closePlans,
    host,
    openPlans,
    route: routeEvidence,
    session,
    teardownOrder,
    written,
  };
}

function frame(frameId = "1", text = "hi"): CellFrame {
  const input: CellFrameInput = {
    frameId,
    sceneRevision: "1",
    columns: 2,
    rows: 1,
    unicodeProfileHash: HASH,
    themeProfileHash: HASH,
    cursor: null,
    links: [],
    spans: [
      {
        id: "row-0",
        row: 0,
        startColumn: 0,
        width: 2,
        text,
        linkId: null,
        semanticOwner: "surface",
        hitOwner: null,
      },
    ],
  };
  const result = composeCellFrame(input);
  if (!result.ok) throw new Error(`unexpected frame failure: ${result.error.code}`);
  return result.value;
}

function resource(): ResourceProfile {
  return {
    profileId: "host-test",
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
    terminalOperations: 4096,
    writeBoundaries: 4096,
    persistentStateBytes: 0,
    restartsPerMinute: 3,
  };
}

interface TransactionOptions {
  readonly baselineFrame?: CellFrame | null;
  readonly capabilitySnapshot?: TerminalTransaction["capabilitySnapshot"];
  readonly modeEpoch?: string;
  readonly routeEvidence?: RouteEvidence;
  readonly targetFrame?: CellFrame;
  readonly transactionId?: string;
}

function transaction(harness: HostHarness, options: TransactionOptions = {}): TerminalTransaction {
  const result = encodeTerminalTransaction({
    transactionId: options.transactionId ?? "1",
    targetFrame: options.targetFrame ?? frame(),
    baselineFrame: options.baselineFrame,
    routeEvidence: options.routeEvidence ?? harness.route,
    capabilitySnapshot: options.capabilitySnapshot ?? harness.capabilities.snapshot.capabilities,
    resourceProfile: resource(),
    modeEpoch: options.modeEpoch ?? harness.session.snapshot.mode.epoch,
    profile: { kind: "terminfo", name: "xterm-256color" },
  });
  if (!result.ok) throw new Error(`unexpected encoder failure: ${result.error.code}`);
  return result.value;
}

describe("SyTUI native-free Node host", () => {
  it("opens and closes a control-free route without a POSIX plan", async () => {
    const harness = createHarness({ plainRoute: true });

    await expect(harness.host.open()).resolves.toMatchObject({
      state: "active",
      acceptedRoute: {
        kind: "plain",
        open: { kind: "open-plain" },
        teardown: { kind: "close-plain-handle" },
      },
    });
    expect(harness.openPlans).toEqual([
      {
        kind: "open-plain",
        revision: "0.1",
        routeId: "route-1",
        routeGeneration: "1",
        profile: { kind: "plain", revision: "0.1" },
      },
    ]);

    await expect(harness.host.close()).resolves.toMatchObject({
      outcome: "closed",
      issues: [],
    });
    expect(harness.closePlans).toEqual([
      {
        kind: "close-plain-handle",
        revision: "0.1",
        routeId: "route-1",
        routeGeneration: "1",
      },
    ]);
  });

  it("flushes one Escape after the parser deadline without leaking its timer", async () => {
    const deadline = deferred<void>();
    const followup = deferred<NodeTerminalHandleReadResult>();
    let readCalls = 0;
    let cancellations = 0;
    const scheduled: number[] = [];
    const handleRead = oneInputThen(followup.promise);
    const harness = createHarness({
      sequenceTimeoutMs: 10,
      handleRead: () => {
        readCalls += 1;
        return handleRead();
      },
      scheduler: deadlineScheduler(
        deadline.promise,
        (timeoutMs) => scheduled.push(timeoutMs),
        () => {
          cancellations += 1;
        },
      ),
    });
    await harness.host.open();

    const read = harness.host.read();
    for (let index = 0; index < 16; index += 1) await Promise.resolve();
    expect(readCalls).toBe(2);
    expect(scheduled).toEqual([10]);
    deadline.resolve(undefined);

    await expect(read).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "key", key: "escape", modifiers: [] }],
      error: null,
    });
    expect(cancellations).toBe(1);

    followup.resolve({ outcome: "eof" });
    await expect(harness.host.read()).resolves.toMatchObject({ outcome: "eof" });
    await harness.host.close();
  });

  it("owns open, read, write, resize, and close through injected boundaries", async () => {
    const harness = createHarness({
      reads: [
        { outcome: "input", input: "a" },
        { outcome: "resize", columns: 100, rows: 30 },
        { outcome: "eof" },
      ],
    });
    const firstOpen = harness.host.open();
    const duplicateOpen = harness.host.open();

    expect(duplicateOpen).toBe(firstOpen);
    await expect(firstOpen).resolves.toMatchObject({ state: "active" });
    expect(harness.openPlans).toHaveLength(1);
    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "text", text: "a", routeGeneration: "1" }],
      error: null,
    });
    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "resize", columns: 100, rows: 30, routeGeneration: "1" }],
    });
    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "eof",
      events: [{ type: "eof", routeGeneration: "1" }],
    });
    expect(harness.host.resize(120, 40)).toEqual([
      { type: "resize", columns: 120, rows: 40, routeGeneration: "1" },
    ]);

    const output = transaction(harness);
    const writeReceipt = await harness.host.write(output);
    expect(writeReceipt).toMatchObject({
      probeError: null,
      probeReadiness: "ready",
      session: { outcome: "completed", acceptedByteOffset: harness.written.length },
    });
    expect(harness.written).toEqual([...decodeBase64(output.encodedBase64)]);

    const firstClose = harness.host.close();
    const duplicateClose = harness.host.close();
    expect(duplicateClose).toBe(firstClose);
    await expect(firstClose).resolves.toMatchObject({
      outcome: "closed",
      issues: [],
      steps: [
        { stage: "probes", outcome: "completed" },
        { stage: "session", outcome: "completed" },
        { stage: "handle", outcome: "completed" },
      ],
    });
    expect(harness.teardownOrder).toEqual(["probes", "session", "handle"]);
    expect(harness.closePlans).toEqual([
      {
        kind: "close-posix-tty-handle",
        revision: "0.1",
        routeId: "route-1",
        routeGeneration: "1",
      },
    ]);
    expect(harness.calls).toContain("mode:set:raw:disabled");
  });

  it("refuses route mismatch before mutating a terminal boundary", async () => {
    const harness = createHarness({ sessionRouteGeneration: "2" });

    await expect(harness.host.open()).rejects.toMatchObject({
      code: "SYTUI_HOST_ROUTE_MISMATCH",
    });
    expect(harness.host.snapshot).toMatchObject({ state: "new", acceptedRoute: null });
    expect(harness.openPlans).toEqual([]);
    expect(harness.calls).toEqual([]);
    expect(harness.teardownOrder).toEqual([]);
  });

  it("invalidates a delayed open and closes the acquired handle exactly once", async () => {
    const handleOpen = deferred<NodeTerminalHandleOpenResult>();
    let handleCloseCalls = 0;
    const harness = createHarness({
      handleOpen: () => handleOpen.promise,
      handleClose: () => {
        handleCloseCalls += 1;
        return { outcome: "closed" };
      },
    });
    const open = harness.host.open().then(
      () => Object.freeze({ outcome: "resolved" as const }),
      (error: unknown) => Object.freeze({ outcome: "rejected" as const, error }),
    );
    await Promise.resolve();
    expect(harness.openPlans).toHaveLength(1);

    const close = harness.host.close();
    handleOpen.resolve({ outcome: "opened" });

    await expect(close).resolves.toMatchObject({ outcome: "closed" });
    await expect(open).resolves.toMatchObject({
      outcome: "rejected",
      error: { code: "SYTUI_HOST_OPEN_FAILURE" },
    });
    expect(handleCloseCalls).toBe(1);
    expect(harness.closePlans).toHaveLength(1);
    expect(harness.host.snapshot.state).toBe("closed");
    await harness.host.close();
    expect(handleCloseCalls).toBe(1);
  });

  it("settles close at its deadline and retires a handle acquired afterward", async () => {
    const handleOpen = deferred<NodeTerminalHandleOpenResult>();
    const expiration = deferred<void>();
    let handleCloseCalls = 0;
    const harness = createHarness({
      handleOpen: () => handleOpen.promise,
      handleClose: () => {
        handleCloseCalls += 1;
        return { outcome: "closed" };
      },
      scheduler: {
        schedule() {
          return { expired: expiration.promise, cancel: () => undefined };
        },
      },
    });
    const open = harness.host.open().then(
      () => Object.freeze({ outcome: "resolved" as const }),
      (error: unknown) => Object.freeze({ outcome: "rejected" as const, error }),
    );
    await Promise.resolve();

    const close = harness.host.close();
    await Promise.resolve();
    await Promise.resolve();
    expiration.resolve(undefined);

    await expect(close).resolves.toMatchObject({
      outcome: "uncertain",
      steps: [
        { stage: "probes", outcome: "completed" },
        { stage: "session", outcome: "uncertain" },
        { stage: "handle", outcome: "uncertain" },
      ],
    });
    await expect(open).resolves.toMatchObject({ outcome: "rejected" });
    expect(handleCloseCalls).toBe(0);

    handleOpen.resolve({ outcome: "opened" });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(handleCloseCalls).toBe(1);
    expect(harness.host.snapshot.state).toBe("closed");
  });

  it("retires attempted handle ownership when open throws after allocation", async () => {
    let partialAllocation = false;
    let handleCloseCalls = 0;
    const harness = createHarness({
      handleOpen() {
        partialAllocation = true;
        throw new Error("injected partial allocation failure");
      },
      handleClose() {
        handleCloseCalls += 1;
        partialAllocation = false;
        return { outcome: "closed" };
      },
    });

    await expect(harness.host.open()).rejects.toMatchObject({ code: "SYTUI_HOST_OPEN_FAILURE" });
    expect(partialAllocation).toBe(false);
    expect(handleCloseCalls).toBe(1);
    await expect(harness.host.close()).resolves.toMatchObject({ outcome: "closed" });
    expect(handleCloseCalls).toBe(1);
    expect(harness.host.snapshot.state).toBe("closed");
  });

  it("serializes reads, latches EOF, and preserves invocation order", async () => {
    const firstRead = deferred<NodeTerminalHandleReadResult>();
    const secondRead = deferred<NodeTerminalHandleReadResult>();
    const harness = createHarness({
      handleRead: queuedHandleReads([firstRead.promise, secondRead.promise]),
    });
    await harness.host.open();

    const first = harness.host.read();
    const second = harness.host.read();
    await Promise.resolve();
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(1);

    firstRead.resolve({ outcome: "input", input: "a" });
    await expect(first).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "text", text: "a" }],
    });
    await Promise.resolve();
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(2);

    secondRead.resolve({ outcome: "eof" });
    const eof = await second;
    expect(eof).toMatchObject({ outcome: "eof", events: [{ type: "eof" }] });
    await expect(harness.host.read()).resolves.toBe(eof);
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(2);
    await harness.host.close();
  });

  it("drains a byte-limited burst before requesting another handle read", async () => {
    const burst = new TextEncoder().encode("a".repeat(65_537));
    const harness = createHarness({
      maxInputBytes: 65_536,
      reads: [{ outcome: "input", input: burst }, { outcome: "eof" }],
    });
    await harness.host.open();

    const first = await harness.host.read();
    expect(first).toMatchObject({ outcome: "events", error: null });
    expect(first.events).toEqual([
      { type: "text", text: "a".repeat(65_536), routeGeneration: "1" },
    ]);
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(1);

    const second = await harness.host.read();
    expect(second).toEqual({
      outcome: "events",
      events: [{ type: "text", text: "a", routeGeneration: "1" }],
      error: null,
    });
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(1);

    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "eof",
      events: [{ type: "eof", routeGeneration: "1" }],
    });
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(2);
    await harness.host.close();
  });

  it("rejects a clock rollback without losing pending input or spinning", async () => {
    let clockNow = 10;
    const harness = createHarness({
      clockNow: () => clockNow,
      maxInputBytes: 1,
      reads: [{ outcome: "input", input: "ab" }, { outcome: "eof" }],
    });
    await harness.host.open();

    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "text", text: "a" }],
    });
    clockNow = 9;
    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_CLOCK_INVALID" },
    });
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(1);

    clockNow = 11;
    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "text", text: "b" }],
    });
    await expect(harness.host.read()).resolves.toMatchObject({ outcome: "eof" });
    await harness.host.close();
  });

  it("retains a resolved input when the clock rolls back before parsing it", async () => {
    let clockNow = 10;
    const handleCalls: number[] = [];
    const harness = createHarness({
      clockNow: () => clockNow,
      handleRead: queuedHandleReadFactories([
        () => {
          handleCalls.push(1);
          clockNow = 9;
          return { outcome: "input", input: "a" };
        },
        () => {
          handleCalls.push(1);
          return { outcome: "eof" };
        },
      ]),
    });
    await harness.host.open();
    harness.host.resize(2, 1);

    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_CLOCK_INVALID" },
    });
    expect(handleCalls).toHaveLength(1);

    clockNow = 11;
    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "text", text: "a" }],
    });
    await expect(harness.host.read()).resolves.toMatchObject({ outcome: "eof" });
    await harness.host.close();
  });

  it("does not duplicate a pending read after a deadline clock rollback", async () => {
    let clockNow = 10;
    const followup = deferred<NodeTerminalHandleReadResult>();
    const handleCalls: number[] = [];
    const harness = createHarness({
      clockNow: () => clockNow,
      sequenceTimeoutMs: 10,
      handleRead: queuedHandleReadFactories([
        () => {
          handleCalls.push(1);
          return { outcome: "input", input: `${ESC}[` };
        },
        () => {
          handleCalls.push(1);
          clockNow = 9;
          return followup.promise;
        },
      ]),
    });
    await harness.host.open();

    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "unavailable",
      error: { code: "SYTUI_HOST_CLOCK_INVALID" },
    });
    expect(handleCalls).toHaveLength(2);

    clockNow = 11;
    const retry = harness.host.read();
    await Promise.resolve();
    expect(handleCalls).toHaveLength(2);
    followup.resolve({ outcome: "eof" });
    await expect(retry).resolves.toMatchObject({ outcome: "eof" });
    await harness.host.close();
  });

  it("stops when a parser returns an unchanged remainder without events", async () => {
    const harness = createHarness({
      parser: new StalledInputParser(),
      reads: [{ outcome: "input", input: "a" }],
    });
    await harness.host.open();

    await expect(harness.host.read()).resolves.toEqual({
      outcome: "events",
      events: [],
      error: null,
    });
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(1);
    await harness.host.close();
  });

  it("drains a public parser remainder continuation without dropping its tail", async () => {
    const harness = createHarness({
      parser: new PublicContinuationInputParser(),
      reads: [{ outcome: "input", input: "abc" }, { outcome: "eof" }],
    });
    await harness.host.open();

    await expect(harness.host.read()).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "text", text: "a" }],
    });
    const second = await harness.host.read();
    expect(second).toEqual({
      outcome: "events",
      events: [{ type: "text", text: "b", routeGeneration: "1" }],
      error: null,
    });
    const third = await harness.host.read();
    expect(third).toEqual({
      outcome: "events",
      events: [{ type: "text", text: "c", routeGeneration: "1" }],
      error: null,
    });
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(1);
    const eof = await harness.host.read();
    expect(eof).toEqual({
      outcome: "eof",
      events: [{ type: "eof", routeGeneration: "1" }],
      error: null,
    });
    await harness.host.close();
  });

  it("drains string reads in bounded UTF-8 chunks", async () => {
    const input = "🙂a!".repeat(40);
    const harness = createHarness({
      maxInputBytes: 3,
      reads: [{ outcome: "input", input }, { outcome: "eof" }],
    });
    await harness.host.open();

    const chunks = Math.ceil(new TextEncoder().encode(input).byteLength / 3);
    const receipts: NodeHostReadReceipt[] = [];
    for (let index = 0; index < chunks; index += 1) {
      receipts.push(await harness.host.read());
    }

    const events = receipts.flatMap((receipt) => receipt.events);
    expect(
      events
        .filter((event) => event.type === "text")
        .map((event) => event.text)
        .join(""),
    ).toBe(input);
    expect(events.filter((event) => event.type === "error")).toEqual([]);
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(2);
    await harness.host.close();
  });

  it("drains event-limited parser bursts without dropping pending events", async () => {
    const burst = `${ESC}[A`.repeat(8);
    const harness = createHarness({
      maxEventsPerFeed: 2,
      reads: [{ outcome: "input", input: burst }, { outcome: "eof" }],
    });
    await harness.host.open();

    const receipts: NodeHostReadReceipt[] = [];
    for (let index = 0; index < 8; index += 1) receipts.push(await harness.host.read());

    const events = receipts.flatMap((receipt) => receipt.events);
    expect(events.filter((event) => event.type === "key")).toHaveLength(8);
    expect(events.filter((event) => event.type === "error")).not.toHaveLength(0);
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(1);

    await expect(harness.host.read()).resolves.toMatchObject({ outcome: "eof" });
    expect(harness.calls.filter((call) => call === "handle:read")).toHaveLength(2);
    await harness.host.close();
  });

  it("settles an active handle read on close and records unconfirmed late cleanup", async () => {
    const delayedRead = deferred<NodeTerminalHandleReadResult>();
    const harness = createHarness({ handleRead: () => delayedRead.promise });
    await harness.host.open();

    const read = harness.host.read();
    await Promise.resolve();
    const close = await harness.host.close();

    await expect(read).resolves.toMatchObject({
      outcome: "unavailable",
      events: [],
      error: { code: "SYTUI_HOST_INVALID_STATE" },
    });
    expect(close).toMatchObject({
      outcome: "uncertain",
      steps: [
        { stage: "probes", outcome: "completed" },
        { stage: "session", outcome: "completed" },
        { stage: "handle", outcome: "uncertain" },
      ],
      issues: [
        {
          stage: "handle",
          outcome: "uncertain",
          error: { code: "SYTUI_HOST_TEARDOWN_UNCERTAIN" },
        },
      ],
    });

    delayedRead.resolve({ outcome: "input", input: "late" });
    await Promise.resolve();
    await Promise.resolve();
    expect(harness.host.snapshot.lateTeardownIssues).toMatchObject([
      {
        stage: "handle",
        outcome: "uncertain",
        error: { code: "SYTUI_HOST_TEARDOWN_UNCERTAIN" },
      },
    ]);
  });

  it("serializes transaction validation with writer acceptance", async () => {
    const harness = createHarness();
    await harness.host.open();
    const firstFrame = frame("1", "hi");
    const secondFrame = frame("2", "ho");
    const first = transaction(harness, {
      transactionId: "1",
      targetFrame: firstFrame,
    });
    const second = transaction(harness, {
      transactionId: "2",
      baselineFrame: firstFrame,
      targetFrame: secondFrame,
    });

    const receipts = await Promise.all([harness.host.write(first), harness.host.write(second)]);
    expect(receipts.map((receipt) => receipt.session.outcome)).toEqual(["completed", "completed"]);
    expect(harness.session.snapshot.baselineFrameId).toBe("2");
    await harness.host.close();
  });

  it("rejects stale route, capability, mode, baseline, and writer evidence before send", async () => {
    const harness = createHarness();
    await harness.host.open();

    const staleRoute = transaction(harness, {
      transactionId: "1",
      routeEvidence: { ...harness.route, observedAt: "2" },
    });
    await expect(harness.host.write(staleRoute)).rejects.toMatchObject({
      code: "SYTUI_HOST_ROUTE_MISMATCH",
    });
    expect(harness.written).toEqual([]);

    harness.capabilities.observe({
      feature: "osc8",
      state: "observed",
      source: "terminfo",
      route: harness.route.routeId,
      routeGeneration: harness.route.routeGeneration,
      observedAt: "2",
    });
    const incompleteCapabilities = transaction(harness, {
      transactionId: "2",
      capabilitySnapshot: { routeGeneration: harness.route.routeGeneration, evidence: [] },
    });
    await expect(harness.host.write(incompleteCapabilities)).rejects.toMatchObject({
      code: "SYTUI_HOST_TRANSACTION_INVALID",
    });
    expect(harness.written).toEqual([]);

    const staleMode = transaction(harness, { transactionId: "3" });
    await harness.session.acquireMode("cursor");
    await expect(harness.host.write(staleMode)).rejects.toMatchObject({
      code: "SYTUI_HOST_TRANSACTION_INVALID",
    });
    expect(harness.written).toEqual([]);

    const firstFrame = frame("4", "hi");
    await harness.host.write(transaction(harness, { transactionId: "4", targetFrame: firstFrame }));
    const acceptedBytes = harness.written.length;
    const staleBaseline = transaction(harness, {
      transactionId: "5",
      baselineFrame: frame("9", "ha"),
      targetFrame: frame("5", "ho"),
    });
    await expect(harness.host.write(staleBaseline)).rejects.toMatchObject({
      code: "SYTUI_HOST_TRANSACTION_INVALID",
    });

    const fresh = transaction(harness, {
      transactionId: "6",
      targetFrame: frame("6", "hu"),
    });
    const activeWriter: TerminalTransaction = { ...fresh, writerState: "writing" };
    await expect(harness.host.write(activeWriter)).rejects.toMatchObject({
      code: "SYTUI_HOST_TRANSACTION_INVALID",
    });
    expect(harness.written).toHaveLength(acceptedBytes);
    await harness.host.close();
  });

  it("uses one teardown deadline and records late cleanup failures", async () => {
    const secret = "api_key=late-test-secret";
    const expiration = deferred<void>();
    const probeClose = deferred<ProbeBrokerSnapshot>();
    const sessionClose = deferred<SessionCloseReport>();
    const handleClose = deferred<NodeTerminalHandleCloseResult>();
    const scheduled: number[] = [];
    let cancellations = 0;
    const scheduler: NodeHostTeardownScheduler = {
      schedule(timeoutMs) {
        scheduled.push(timeoutMs);
        return {
          expired: expiration.promise,
          cancel() {
            cancellations += 1;
          },
        };
      },
    };
    const harness = createHarness({
      scheduler,
      probeClose: () => probeClose.promise,
      sessionClose: () => sessionClose.promise,
      handleClose: () => handleClose.promise,
    });
    await harness.host.open();

    const close = harness.host.close();
    await Promise.resolve();
    await Promise.resolve();
    expect(harness.teardownOrder).toEqual(["probes"]);
    expiration.resolve(undefined);

    await expect(close).resolves.toMatchObject({
      outcome: "uncertain",
      steps: [
        { stage: "probes", outcome: "uncertain" },
        { stage: "session", outcome: "uncertain" },
        { stage: "handle", outcome: "uncertain" },
      ],
      issues: [
        { error: { code: "SYTUI_HOST_TEARDOWN_TIMEOUT" } },
        { error: { code: "SYTUI_HOST_TEARDOWN_TIMEOUT" } },
        { error: { code: "SYTUI_HOST_TEARDOWN_TIMEOUT" } },
      ],
    });
    expect(scheduled).toEqual([100]);
    expect(cancellations).toBe(1);
    expect(harness.teardownOrder).toEqual(["probes", "session", "handle"]);

    probeClose.reject(new Error("late probe failure"));
    sessionClose.reject(new Error("late session failure"));
    handleClose.resolve({ outcome: "uncertain", reason: secret });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    const lateStages = harness.host.snapshot.lateTeardownIssues.map((issue) => issue.stage);
    expect(lateStages).toHaveLength(3);
    expect(lateStages).toContain("handle");
    expect(lateStages).toContain("probes");
    expect(lateStages).toContain("session");
    const lateDiagnostics = harness.host.snapshot.lateTeardownIssues.flatMap((issue) =>
      publicErrorDiagnostics(issue.error),
    );
    expect(lateDiagnostics.join(" ")).not.toContain(secret);
    expect(lateDiagnostics.join(" ")).not.toContain("late-test-secret");
  });

  it("turns malformed injected close results into one typed closed outcome", async () => {
    const malformed: NodeTerminalHandleCloseResult = { outcome: "closed" };
    Reflect.deleteProperty(malformed, "outcome");
    const harness = createHarness({ handleCloseResult: malformed });
    await harness.host.open();

    const first = harness.host.close();
    const duplicate = harness.host.close();
    expect(duplicate).toBe(first);
    await expect(first).resolves.toMatchObject({
      outcome: "failed",
      steps: [{ stage: "probes" }, { stage: "session" }, { stage: "handle", outcome: "failed" }],
      issues: [
        {
          stage: "handle",
          error: { code: "SYTUI_HOST_TEARDOWN_FAILURE" },
        },
      ],
    });
    expect(harness.host.snapshot.state).toBe("closed");
    expect(harness.closePlans).toHaveLength(1);
  });

  it("requires a terminally closed probe result before reporting teardown completion", async () => {
    const harness = createHarness({
      probeClose: () => Promise.resolve(injectedProbeCloseSnapshot({ closed: false })),
    });
    await harness.host.open();

    const report = await harness.host.close();

    expect(report).toMatchObject({
      outcome: "uncertain",
      steps: [
        { stage: "probes", outcome: "uncertain" },
        { stage: "session", outcome: "completed" },
        { stage: "handle", outcome: "completed" },
      ],
      issues: [
        {
          stage: "probes",
          outcome: "uncertain",
          error: { code: "SYTUI_HOST_TEARDOWN_UNCERTAIN" },
        },
      ],
    });
  });

  it.each([
    ["writing writer", { writerState: "writing" as const }],
    [
      "queued writer output",
      {
        queuedTransactions: 1,
        queuedBytes: 8,
        activeTransactionId: "pending-output",
        activeAcceptedByteOffset: 2,
      },
    ],
  ])("keeps an injected session close with %s uncertain", async (_label, sessionOptions) => {
    const harness = createHarness({
      sessionClose: () => Promise.resolve(injectedSessionCloseReport(sessionOptions)),
    });
    await harness.host.open();

    const report = await harness.host.close();

    expect(report).toMatchObject({
      outcome: "uncertain",
      steps: [
        { stage: "probes", outcome: "completed" },
        { stage: "session", outcome: "uncertain" },
        { stage: "handle", outcome: "completed" },
      ],
      issues: [
        {
          stage: "session",
          outcome: "uncertain",
          error: { code: "SYTUI_HOST_TEARDOWN_UNCERTAIN" },
        },
      ],
    });
  });

  it("records an injected unreported mode restoration error as failed", async () => {
    const modeError = new ModeLeaseError(
      "SYTUI_MODE_CONTROLLER_FAILURE",
      "successful mode restoration",
      "injected mode restoration failure",
      "restore terminal mode state before reopening the route",
    );
    const harness = createHarness({
      sessionClose: () => Promise.resolve(injectedSessionCloseReport({ modeErrors: [modeError] })),
    });
    await harness.host.open();

    const report = await harness.host.close();

    expect(report).toMatchObject({
      outcome: "failed",
      steps: [
        { stage: "probes", outcome: "completed" },
        { stage: "session", outcome: "failed" },
        { stage: "handle", outcome: "completed" },
      ],
      issues: [
        {
          stage: "session",
          outcome: "failed",
          error: {
            code: "SYTUI_HOST_TEARDOWN_FAILURE",
          },
        },
      ],
    });
  });

  it.each([
    ["session errors", oversizedSessionErrorCloseReport],
    ["mode errors", oversizedModeErrorCloseReport],
  ] as const)(
    "bounds oversized injected %s as one typed teardown failure",
    async (_label, reportFactory) => {
      const harness = createHarness({
        sessionClose: () => Promise.resolve(reportFactory()),
      });
      await harness.host.open();

      const report = await harness.host.close();

      expect(report).toMatchObject({
        outcome: "failed",
        steps: [
          { stage: "probes", outcome: "completed" },
          { stage: "session", outcome: "failed" },
          { stage: "handle", outcome: "completed" },
        ],
        issues: [
          {
            stage: "session",
            outcome: "failed",
            error: { code: "SYTUI_HOST_TEARDOWN_FAILURE" },
          },
        ],
      });
      expect(report.issues).toHaveLength(1);
      expect(harness.host.snapshot.lateTeardownIssues).toEqual([]);
    },
  );

  it.each([
    ["empty record", {}],
    ["probe ID", { ...injectedActiveProbeSnapshot(), probeId: "" }],
    ["feature", { ...injectedActiveProbeSnapshot(), feature: "" }],
    ["lease ID", { ...injectedActiveProbeSnapshot(), leaseId: "" }],
    ["route generation", { ...injectedActiveProbeSnapshot(), routeGeneration: "01" }],
    [
      "outer route generation relationship",
      { ...injectedActiveProbeSnapshot(), routeGeneration: "2" },
    ],
    ["epoch", { ...injectedActiveProbeSnapshot(), epoch: "-1" }],
    ["outer epoch relationship", { ...injectedActiveProbeSnapshot(), epoch: "9" }],
    ["start timestamp", { ...injectedActiveProbeSnapshot(), startedAtMs: Number.NaN }],
    [
      "deadline timestamp",
      { ...injectedActiveProbeSnapshot(), deadlineMs: Number.POSITIVE_INFINITY },
    ],
    ["timestamp order", { ...injectedActiveProbeSnapshot(), deadlineMs: 9 }],
    ["timeout ceiling", { ...injectedActiveProbeSnapshot(), deadlineMs: 5_011 }],
    ["reply count", { ...injectedActiveProbeSnapshot(), replyCount: -1 }],
    ["reply limit", { ...injectedActiveProbeSnapshot(), maxReplies: 65 }],
    ["count relationship", { ...injectedActiveProbeSnapshot(), replyCount: 9 }],
    [
      "sending reply count relationship",
      { ...injectedActiveProbeSnapshot(), phase: "sending", replyCount: 1 },
    ],
    ["phase", { ...injectedActiveProbeSnapshot(), phase: "settled" }],
    ["extra property", { ...injectedActiveProbeSnapshot(), injected: true }],
  ] as const)("rejects malformed active probe cleanup: %s", async (_label, malformedActive) => {
    const harness = createHarness({
      probeClose: () => {
        const snapshot = injectedProbeCloseSnapshot();
        Reflect.set(snapshot, "active", malformedActive);
        return Promise.resolve(snapshot);
      },
    });
    await harness.host.open();

    const report = await harness.host.close();

    expect(report).toMatchObject({
      outcome: "failed",
      steps: [
        { stage: "probes", outcome: "failed" },
        { stage: "session", outcome: "completed" },
        { stage: "handle", outcome: "completed" },
      ],
      issues: [
        {
          stage: "probes",
          outcome: "failed",
          error: { code: "SYTUI_HOST_TEARDOWN_FAILURE" },
        },
      ],
    });
    expect(report.issues).toHaveLength(1);
    expect(report.issues.flatMap((issue) => publicErrorDiagnostics(issue.error))).toEqual([
      "SYTUI_HOST_TEARDOWN_FAILURE: terminal host teardown failed",
      "successful terminal host teardown",
      "terminal host teardown failed",
      "discard the route and verify terminal restoration before reopening it",
    ]);
    expect(harness.teardownOrder).toEqual(["probes", "session", "handle"]);
  });

  it("uses closed diagnostics for direct host errors and injected handle reasons", async () => {
    const secret = "api_key=live-test-secret";
    const harness = createHarness({
      reads: [{ outcome: "unavailable", reason: secret }],
      handleCloseResult: { outcome: "uncertain", reason: secret },
    });
    await harness.host.open();

    const receipt = await harness.host.read();
    expect(receipt.error?.received).toBe("terminal handle operation failed");
    const close = await harness.host.close();
    const direct = new NodeTerminalHostError(
      "SYTUI_HOST_HANDLE_FAILURE",
      "arbitrary expected text",
      "Authorization: Basic dXNlcjpwYXNz",
      "token=live-test-secret",
    );
    const refusedHarness = createHarness({
      handleOpenResult: { outcome: "refused", reason: secret },
    });
    const refusal = refusedHarness.host.open();

    expect(close).toMatchObject({
      outcome: "uncertain",
      issues: [{ stage: "handle", outcome: "uncertain" }],
    });
    for (const diagnostic of publicErrorDiagnostics(direct)) {
      expect(diagnostic).not.toContain("arbitrary expected text");
      expect(diagnostic).not.toContain("Authorization: Basic");
      expect(diagnostic).not.toContain("dXNlcjpwYXNz");
      expect(diagnostic).not.toContain("token=");
      expect(diagnostic).not.toContain("live-test-secret");
    }
    await expect(refusal).rejects.toMatchObject({
      message: "SYTUI_HOST_HANDLE_REFUSED: terminal handle refused the request",
      expected: "an opened terminal handle",
      received: "terminal handle refused the request",
      remedy: "correct route configuration or inject an available terminal handle",
    });
    expect(receipt.error).toMatchObject({
      message: "SYTUI_HOST_HANDLE_FAILURE: terminal handle operation failed",
      expected: "a successful terminal handle operation",
      received: "terminal handle operation failed",
      remedy: "repair or replace the injected terminal handle",
    });
    const diagnostics = [
      ...publicErrorDiagnostics(direct),
      ...close.issues.flatMap((issue) => publicErrorDiagnostics(issue.error)),
    ];
    expect(diagnostics.join(" ")).not.toContain(secret);
    expect(diagnostics.join(" ")).not.toContain("live-test-secret");
  });

  it("continues ordered teardown and records restoration failure evidence", async () => {
    const harness = createHarness({ writerCloseFailure: true });
    await harness.host.open();

    const report = await harness.host.close();

    expect(report.outcome).toBe("failed");
    expect(report.steps).toEqual([
      { stage: "probes", outcome: "completed" },
      { stage: "session", outcome: "failed" },
      { stage: "handle", outcome: "completed" },
    ]);
    expect(report.issues).toMatchObject([
      {
        stage: "session",
        outcome: "failed",
        error: { code: "SYTUI_HOST_TEARDOWN_FAILURE" },
      },
    ]);
    expect(harness.teardownOrder).toEqual(["probes", "session", "handle"]);
  });

  it("records declared handle-close uncertainty without inventing a close frame", async () => {
    const harness = createHarness({
      handleCloseResult: { outcome: "uncertain", reason: "platform confirmation unavailable" },
    });
    await harness.host.open();

    const report = await harness.host.close();

    expect(report.outcome).toBe("uncertain");
    expect(report.steps.at(-1)).toEqual({ stage: "handle", outcome: "uncertain" });
    expect(report.issues).toMatchObject([
      {
        stage: "handle",
        outcome: "uncertain",
        error: { code: "SYTUI_HOST_TEARDOWN_UNCERTAIN" },
      },
    ]);
    expect(harness.closePlans[0]).not.toHaveProperty("bytes");
    expect(harness.closePlans[0]).not.toHaveProperty("closeFrame");
  });
});

function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

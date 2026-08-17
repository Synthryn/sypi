import { describe, expect, it } from "vitest";

import { composeCellFrame, type CellFrameInput } from "@sytui/core";
import type { CellFrame, ResourceProfile, RouteEvidence, TerminalTransaction } from "@sytui/spec";
import {
  CapabilityLedger,
  InputParser,
  ModeLeaseManager,
  NodeTerminalHost,
  POSIX_TTY_ADAPTER,
  ProbeBroker,
  SerializedWriter,
  TerminalSession,
  encodeTerminalTransaction,
  type ModeController,
  type NodeHostTeardownScheduler,
  type NodeTerminalHandle,
  type NodeTerminalHandleCloseResult,
  type NodeTerminalHandleOpenResult,
  type NodeTerminalHandleReadResult,
  type PlatformOpenPlan,
  type PlatformTeardownPlan,
  type PosixTtyRouteConfiguration,
  type ProbeBrokerOptions,
  type ProbeBrokerSnapshot,
  type SessionCloseReport,
  type TerminalSessionOptions,
  type WriterSink,
} from "../src/index.ts";

const HASH = "a".repeat(64);
const NEVER = new Promise<void>(() => undefined);

interface HarnessOptions {
  readonly handleCloseResult?: NodeTerminalHandleCloseResult;
  readonly handleOpenResult?: NodeTerminalHandleOpenResult;
  readonly reads?: readonly NodeTerminalHandleReadResult[];
  readonly sessionRouteGeneration?: string;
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
  readonly #teardownOrder: string[];

  constructor(options: TerminalSessionOptions, teardownOrder: string[]) {
    super(options);
    this.#teardownOrder = teardownOrder;
  }

  override close(): Promise<SessionCloseReport> {
    this.#teardownOrder.push("session");
    return super.close();
  }
}

class OrderedProbeBroker extends ProbeBroker {
  readonly #teardownOrder: string[];

  constructor(options: ProbeBrokerOptions, teardownOrder: string[]) {
    super(options);
    this.#teardownOrder = teardownOrder;
  }

  override close(): Promise<ProbeBrokerSnapshot> {
    this.#teardownOrder.push("probes");
    return super.close();
  }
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
      return { status: "accepted", acceptedBytes: bytes.byteLength - offset };
    },
    close() {
      calls.push("writer:close");
      if (options.writerCloseFailure === true) throw new Error("injected writer close failure");
    },
  };
  const session = new OrderedTerminalSession(
    {
      parser: new InputParser({ routeGeneration: sessionRouteGeneration }),
      writer: new SerializedWriter(sink),
      modes: new ModeLeaseManager(modeController),
      initialModes: ["raw"],
      routeGeneration: sessionRouteGeneration,
      surfaceId: "host-test",
    },
    teardownOrder,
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
  );
  const handle: NodeTerminalHandle = {
    open(plan) {
      calls.push(`handle:open:${plan.kind}`);
      openPlans.push(plan);
      return options.handleOpenResult ?? { outcome: "opened" };
    },
    read() {
      calls.push("handle:read");
      return reads.shift() ?? { outcome: "unavailable", reason: "no injected read" };
    },
    close(plan) {
      teardownOrder.push("handle");
      calls.push(`handle:close:${plan.kind}`);
      closePlans.push(plan);
      return options.handleCloseResult ?? { outcome: "closed" };
    },
  };
  const scheduler: NodeHostTeardownScheduler = {
    schedule() {
      return { expired: NEVER, cancel: () => undefined };
    },
  };
  const host = new NodeTerminalHost({
    adapter: POSIX_TTY_ADAPTER,
    route: configuration(routeEvidence),
    capabilities,
    probes,
    session,
    handle,
    clock: { now: () => 10 },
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

function frame(): CellFrame {
  const input: CellFrameInput = {
    frameId: "1",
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
        text: "hi",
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

function transaction(harness: HostHarness): TerminalTransaction {
  const result = encodeTerminalTransaction({
    transactionId: "1",
    targetFrame: frame(),
    routeEvidence: harness.route,
    capabilitySnapshot: harness.capabilities.snapshot.capabilities,
    resourceProfile: resource(),
    modeEpoch: harness.session.snapshot.mode.epoch,
    profile: { kind: "terminfo", name: "xterm-256color" },
  });
  if (!result.ok) throw new Error(`unexpected encoder failure: ${result.error.code}`);
  return result.value;
}

describe("SyTUI native-free Node host", () => {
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
    await expect(harness.host.write(output)).resolves.toMatchObject({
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

import { describe, expect, it } from "vitest";

import {
  CapabilityLedger,
  ProbeBroker,
  ProbeBrokerError,
  type ActiveProbeSnapshot,
  type CapabilityProbe,
  type InputReplyEvent,
  type ProbeLeaseContext,
  type ProbeLifecycleScheduler,
  type ProbeParserLeaseController,
  type ProbeParserLeaseToken,
  type ProbeQuerySink,
  type ProbeReplyEnvelope,
  type ProbeReplyReceipt,
  type TerminalProbeQuery,
} from "../src/index.ts";

interface ProbeHarness {
  readonly ledger: CapabilityLedger;
  readonly broker: ProbeBroker;
  readonly contexts: ProbeLeaseContext[];
  readonly queries: TerminalProbeQuery[];
  readonly calls: string[];
}

interface Deferred<Value> {
  readonly promise: Promise<Value>;
  reject(reason: unknown): void;
  resolve(value: Value): void;
}

function deferred<Value>(): Deferred<Value> {
  let rejectPromise: ((reason: unknown) => void) | undefined;
  let resolvePromise: ((value: Value) => void) | undefined;
  const promise = new Promise<Value>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return {
    promise,
    reject(reason) {
      if (rejectPromise === undefined) throw new Error("missing deferred rejecter");
      rejectPromise(reason);
    },
    resolve(value) {
      if (resolvePromise === undefined) throw new Error("missing deferred resolver");
      resolvePromise(value);
    },
  };
}

interface LifecycleSchedulerHarness {
  readonly scheduler: ProbeLifecycleScheduler;
  readonly timeouts: readonly ScheduledLifecycleTimeout[];
}

interface ScheduledLifecycleTimeout {
  readonly timeout: Deferred<void>;
  cancelled: boolean;
}

function lifecycleScheduler(): LifecycleSchedulerHarness {
  const timeouts: ScheduledLifecycleTimeout[] = [];
  return {
    scheduler: {
      schedule() {
        const timeout = deferred<void>();
        const scheduled = { cancelled: false, timeout };
        timeouts.push(scheduled);
        return {
          cancel() {
            scheduled.cancelled = true;
          },
          expired: timeout.promise,
        };
      },
    },
    timeouts,
  };
}

function lifecycleTimeout(harness: LifecycleSchedulerHarness, index: number): Deferred<void> {
  const timeout = harness.timeouts.filter((scheduled) => !scheduled.cancelled)[index]?.timeout;
  if (timeout === undefined) throw new Error("missing lifecycle timeout");
  return timeout;
}

async function settleMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function oversizedPrivateCause(): string {
  return `ghp_${"x".repeat(10_000)}`;
}

function assertRedactedError(error: ProbeBrokerError, privateValue: string): void {
  expect(error.message).not.toContain(privateValue);
  expect(error.received).not.toContain(privateValue);
  expect(error.message.length).toBeLessThan(256);
  expect(error.received.length).toBeLessThan(256);
  expect(error.cause).toBeUndefined();
  expect(error.causeMetadata).toMatchObject({ name: "Error", redacted: true });
}

async function captureProbeError(action: () => Promise<unknown>): Promise<ProbeBrokerError> {
  try {
    await action();
  } catch (cause: unknown) {
    if (cause instanceof ProbeBrokerError) return cause;
    if (cause instanceof Error) throw cause;
    throw new Error("expected probe broker error", { cause });
  }
  throw new Error("expected probe broker error");
}

function createHarness(): ProbeHarness {
  const contexts: ProbeLeaseContext[] = [];
  const queries: TerminalProbeQuery[] = [];
  const calls: string[] = [];
  const parserLeases: ProbeParserLeaseController = {
    acquire(context) {
      contexts.push(context);
      calls.push(`acquire:${context.leaseId}`);
      return {
        ...context,
        release() {
          calls.push(`release:${context.leaseId}`);
        },
      };
    },
  };
  const querySink: ProbeQuerySink = {
    send(query, context) {
      queries.push(query);
      calls.push(`send:${context.leaseId}`);
    },
  };
  const ledger = new CapabilityLedger({
    route: "terminal-route",
    routeGeneration: "1",
    epoch: "4",
  });
  const broker = new ProbeBroker({ ledger, parserLeases, querySink });
  return { ledger, broker, contexts, queries, calls };
}

function capabilityProbe(
  feature = "osc-8",
  overrides: Readonly<Partial<CapabilityProbe>> = {},
): CapabilityProbe {
  return {
    probeId: `probe-${feature}`,
    feature,
    query: { family: "terminal", operation: "capability", parameters: [feature] },
    timeoutMs: 20,
    maxReplies: 2,
    resolve(normalizedReply) {
      if (normalizedReply.kind !== "osc" || normalizedReply.command !== "777") return null;
      return normalizedReply.payload === "ok"
        ? { state: "observed", recognition: "confirmed" }
        : { state: "unsupported", recognition: "confirmed" };
    },
    ...overrides,
  };
}

function currentContext(harness: ProbeHarness): ProbeLeaseContext {
  const context = harness.contexts.at(-1);
  if (context === undefined) throw new Error("missing probe lease context");
  return context;
}

function requireValue<Value>(value: Value | null, message: string): Value {
  if (value === null) throw new Error(message);
  return value;
}

function activeProbe(broker: ProbeBroker): ActiveProbeSnapshot {
  const active = broker.snapshot.active;
  if (active === null) throw new Error("missing active probe");
  return active;
}

function reply(
  context: ProbeLeaseContext,
  overrides: Readonly<Partial<InputReplyEvent>> = {},
  envelope: Readonly<Partial<Omit<ProbeReplyEnvelope, "reply">>> = {},
): ProbeReplyEnvelope {
  return {
    reply: {
      type: "reply",
      kind: "osc",
      command: "777",
      payload: "ok",
      routeGeneration: context.routeGeneration,
      ...overrides,
    },
    routeGeneration: context.routeGeneration,
    epoch: context.epoch,
    leaseId: context.leaseId,
    atMs: 2,
    ...envelope,
  };
}

describe("SyTUI capability probe broker", () => {
  it("defers optional probes until the first usable frame", async () => {
    const harness = createHarness();

    await expect(harness.broker.start(capabilityProbe(), 1)).resolves.toMatchObject({
      outcome: "deferred",
      leaseId: null,
    });
    expect(harness.contexts).toEqual([]);
    expect(harness.queries).toEqual([]);
  });

  it("holds one exclusive parser lease from query through completion", async () => {
    const harness = createHarness();
    expect(harness.broker.markFirstUsableFrame("1")).toBe("ready");

    const started = await harness.broker.start(capabilityProbe(), 1);
    await expect(harness.broker.start(capabilityProbe("mouse"), 1)).resolves.toMatchObject({
      outcome: "busy",
    });
    expect(started.outcome).toBe("started");
    expect(harness.calls).toEqual([`acquire:${started.leaseId}`, `send:${started.leaseId}`]);

    await harness.broker.handleReply(reply(currentContext(harness)));
    expect(harness.calls).toEqual([
      `acquire:${started.leaseId}`,
      `send:${started.leaseId}`,
      `release:${started.leaseId}`,
    ]);
  });

  it("reserves parser ownership while an asynchronous lease is pending", async () => {
    const pendingLease = deferred<ProbeParserLeaseToken>();
    const contexts: ProbeLeaseContext[] = [];
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return pendingLease.promise;
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");

    const first = broker.start(capabilityProbe(), 1);
    await expect(broker.start(capabilityProbe("mouse"), 1)).resolves.toMatchObject({
      outcome: "busy",
    });
    expect(contexts).toHaveLength(1);
    const context = currentContext({
      ledger,
      broker,
      contexts,
      queries: [],
      calls: [],
    });
    pendingLease.resolve({ ...context, release: () => undefined });

    await expect(first).resolves.toMatchObject({ outcome: "started", leaseId: context.leaseId });
  });

  it("invalidates a pending lease on route change and releases it once", async () => {
    const pendingLease = deferred<ProbeParserLeaseToken>();
    const contexts: ProbeLeaseContext[] = [];
    let releaseCount = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return pendingLease.promise;
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    const first = broker.start(capabilityProbe(), 1);
    const context = currentContext({ ledger, broker, contexts, queries: [], calls: [] });

    let changedCompleted = false;
    const changed = broker.beginRoute("next-route", "2", "0", 2).then((snapshot) => {
      changedCompleted = true;
      return snapshot;
    });
    await Promise.resolve();
    expect(changedCompleted).toBe(false);
    expect(releaseCount).toBe(0);

    pendingLease.resolve({
      ...context,
      release() {
        releaseCount += 1;
      },
    });

    await expect(changed).resolves.toMatchObject({ routeGeneration: "2", active: null });
    await expect(first).resolves.toMatchObject({ outcome: "deferred", leaseId: null });
    expect(releaseCount).toBe(1);
    expect(broker.snapshot.active).toBeNull();
  });

  it("waits for a pending lease before completing an epoch transition", async () => {
    const pendingLease = deferred<ProbeParserLeaseToken>();
    const contexts: ProbeLeaseContext[] = [];
    let releaseCount = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return pendingLease.promise;
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    const first = broker.start(capabilityProbe(), 1);
    const context = currentContext({ ledger, broker, contexts, queries: [], calls: [] });

    let changedCompleted = false;
    const changed = broker.beginEpoch("5", 2).then((snapshot) => {
      changedCompleted = true;
      return snapshot;
    });
    await Promise.resolve();
    expect(changedCompleted).toBe(false);
    expect(releaseCount).toBe(0);

    pendingLease.resolve({
      ...context,
      release() {
        releaseCount += 1;
      },
    });

    await expect(changed).resolves.toMatchObject({ epoch: "5", active: null });
    await expect(first).resolves.toMatchObject({ outcome: "deferred", leaseId: null });
    expect(releaseCount).toBe(1);
    expect(broker.snapshot.active).toBeNull();
  });

  it("invalidates a pending lease on close and releases it once", async () => {
    const pendingLease = deferred<ProbeParserLeaseToken>();
    const contexts: ProbeLeaseContext[] = [];
    let releaseCount = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return pendingLease.promise;
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    const first = broker.start(capabilityProbe(), 1);
    const context = currentContext({ ledger, broker, contexts, queries: [], calls: [] });

    let closeCompleted = false;
    const closed = broker.close().then((snapshot) => {
      closeCompleted = true;
      return snapshot;
    });
    await Promise.resolve();
    expect(closeCompleted).toBe(false);
    expect(releaseCount).toBe(0);

    pendingLease.resolve({
      ...context,
      release() {
        releaseCount += 1;
      },
    });

    await expect(closed).resolves.toMatchObject({ closed: true, active: null });
    await expect(first).resolves.toMatchObject({ outcome: "deferred", leaseId: null });
    expect(releaseCount).toBe(1);
    expect(broker.snapshot.active).toBeNull();
  });

  it("waits for an in-flight query send before completing a route transition", async () => {
    const pendingSend = deferred<void>();
    let releaseCount = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          return {
            ...context,
            release() {
              releaseCount += 1;
            },
          };
        },
      },
      querySink: { send: () => pendingSend.promise },
    });
    broker.markFirstUsableFrame("1");
    const first = broker.start(capabilityProbe(), 1);
    await settleMicrotasks();
    expect(broker.snapshot.active).not.toBeNull();

    let changedCompleted = false;
    const changed = broker.beginRoute("next-route", "2", "0", 2).then((snapshot) => {
      changedCompleted = true;
      return snapshot;
    });
    await Promise.resolve();
    expect(changedCompleted).toBe(false);
    expect(releaseCount).toBe(0);

    pendingSend.resolve();

    await expect(changed).resolves.toMatchObject({ routeGeneration: "2", active: null });
    await expect(first).resolves.toMatchObject({ outcome: "deferred", leaseId: null });
    expect(releaseCount).toBe(1);
  });

  it("quarantines replies emitted while a probe query is still sending", async () => {
    const pendingSend = deferred<void>();
    const brokerRef: { value: ProbeBroker | null } = { value: null };
    let earlyReply: Promise<ProbeReplyReceipt> | null = null;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          return { ...context, release() {} };
        },
      },
      querySink: {
        send(_query, context) {
          const current = requireValue(brokerRef.value, "missing probe broker");
          earlyReply = current.handleReply(reply(context));
          return pendingSend.promise;
        },
      },
    });
    brokerRef.value = broker;
    broker.markFirstUsableFrame("1");

    const starting = broker.start(capabilityProbe(), 1);
    await settleMicrotasks();
    await expect(requireValue(earlyReply, "missing early reply")).resolves.toMatchObject({
      outcome: "quarantined",
      reason: "no-active-probe",
      feature: "osc-8",
    });
    expect(broker.snapshot.active).toMatchObject({ phase: "sending", replyCount: 0 });

    pendingSend.resolve();
    await expect(starting).resolves.toMatchObject({ outcome: "started" });
    await broker.close();
  });

  it("fails closed on a bounded stalled acquire and releases a late lease exactly once", async () => {
    const pendingLease = deferred<ProbeParserLeaseToken>();
    const lifecycle = lifecycleScheduler();
    const contexts: ProbeLeaseContext[] = [];
    let releases = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      lifecycleScheduler: lifecycle.scheduler,
      lifecycleTimeoutMs: 9,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return pendingLease.promise;
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");

    const starting = broker.start(capabilityProbe(), 1);
    await settleMicrotasks();
    lifecycleTimeout(lifecycle, 0).resolve();

    await expect(starting).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    expect(broker.snapshot).toMatchObject({ cleanupState: "uncertain", closed: true });
    await expect(broker.close()).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });

    const context = currentContext({ ledger, broker, contexts, queries: [], calls: [] });
    pendingLease.resolve({
      ...context,
      release() {
        releases += 1;
      },
    });
    await settleMicrotasks();
    await settleMicrotasks();
    expect(releases).toBe(1);
    expect(ledger.get("osc-8").state).toBe("unknown");
  });

  it("bounds a late release after a stalled acquire without releasing twice", async () => {
    const pendingLease = deferred<ProbeParserLeaseToken>();
    const pendingRelease = deferred<void>();
    const lifecycle = lifecycleScheduler();
    const contexts: ProbeLeaseContext[] = [];
    let releases = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      lifecycleScheduler: lifecycle.scheduler,
      lifecycleTimeoutMs: 9,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return pendingLease.promise;
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");

    const starting = broker.start(capabilityProbe(), 1);
    await settleMicrotasks();
    lifecycleTimeout(lifecycle, 0).resolve();
    await expect(starting).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });

    const context = currentContext({ ledger, broker, contexts, queries: [], calls: [] });
    pendingLease.resolve({
      ...context,
      release() {
        releases += 1;
        return pendingRelease.promise;
      },
    });
    await settleMicrotasks();
    await settleMicrotasks();
    expect(releases).toBe(1);
    expect(broker.snapshot).toMatchObject({ cleanupPending: true, cleanupState: "uncertain" });

    lifecycleTimeout(lifecycle, 0).resolve();
    await settleMicrotasks();
    await expect(broker.close()).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    expect(releases).toBe(1);

    pendingRelease.resolve();
    await settleMicrotasks();
    await settleMicrotasks();
    expect(broker.snapshot).toMatchObject({ cleanupPending: false, cleanupState: "uncertain" });
    expect(ledger.get("osc-8").state).toBe("unknown");
  });

  it("bounds a route transition during a stalled send without releasing the lease early", async () => {
    const lifecycle = lifecycleScheduler();
    const pendingSend = deferred<void>();
    let releases = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      lifecycleScheduler: lifecycle.scheduler,
      lifecycleTimeoutMs: 9,
      parserLeases: {
        acquire(context) {
          return {
            ...context,
            release() {
              releases += 1;
            },
          };
        },
      },
      querySink: { send: () => pendingSend.promise },
    });
    broker.markFirstUsableFrame("1");
    const starting = broker.start(capabilityProbe(), 1);
    await settleMicrotasks();
    const changing = broker.beginRoute("next-route", "2", "0", 2);
    await settleMicrotasks();
    lifecycleTimeout(lifecycle, 1).resolve();

    await expect(changing).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    expect(releases).toBe(0);
    expect(broker.snapshot).toMatchObject({ cleanupState: "uncertain", closed: true });

    pendingSend.resolve();
    await expect(starting).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    await settleMicrotasks();
    await settleMicrotasks();
    expect(releases).toBe(1);
    expect(ledger.get("osc-8").state).toBe("unknown");
  });

  it("bounds late release after a transition times out a pending send", async () => {
    const lifecycle = lifecycleScheduler();
    const pendingSend = deferred<void>();
    const pendingRelease = deferred<void>();
    let releases = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      lifecycleScheduler: lifecycle.scheduler,
      lifecycleTimeoutMs: 9,
      parserLeases: {
        acquire(context) {
          return {
            ...context,
            release() {
              releases += 1;
              return pendingRelease.promise;
            },
          };
        },
      },
      querySink: { send: () => pendingSend.promise },
    });
    broker.markFirstUsableFrame("1");

    const starting = broker.start(capabilityProbe(), 1);
    await settleMicrotasks();
    const changing = broker.beginEpoch("5", 2);
    await settleMicrotasks();
    lifecycleTimeout(lifecycle, 1).resolve();

    await expect(changing).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    expect(releases).toBe(0);

    pendingSend.resolve();
    await expect(starting).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    await settleMicrotasks();
    await settleMicrotasks();
    expect(releases).toBe(1);

    lifecycleTimeout(lifecycle, 0).resolve();
    await settleMicrotasks();
    await expect(broker.close()).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    expect(releases).toBe(1);

    pendingRelease.resolve();
    await settleMicrotasks();
    expect(broker.snapshot).toMatchObject({ cleanupPending: false, cleanupState: "uncertain" });
    expect(ledger.get("osc-8").state).toBe("unknown");
  });

  it("bounds a stalled lease release and keeps the uncertain cleanup visible", async () => {
    const lifecycle = lifecycleScheduler();
    const pendingRelease = deferred<void>();
    let releases = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      lifecycleScheduler: lifecycle.scheduler,
      lifecycleTimeoutMs: 9,
      parserLeases: {
        acquire(context) {
          return {
            ...context,
            release() {
              releases += 1;
              return pendingRelease.promise;
            },
          };
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    await broker.start(capabilityProbe(), 1);
    const context = activeProbe(broker);
    const resolving = broker.handleReply(
      reply({
        leaseId: context.leaseId,
        probeId: context.probeId,
        feature: context.feature,
        route: "terminal-route",
        routeGeneration: context.routeGeneration,
        epoch: context.epoch,
      }),
    );
    const closing = broker.close();
    await settleMicrotasks();
    lifecycleTimeout(lifecycle, 0).resolve();

    await expect(resolving).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    await expect(closing).rejects.toMatchObject({ code: "SYTUI_PROBE_LIFECYCLE_TIMEOUT" });
    expect(releases).toBe(1);
    expect(broker.snapshot.cleanupState).toBe("uncertain");

    pendingRelease.resolve();
    await settleMicrotasks();
    expect(releases).toBe(1);
    expect(ledger.get("osc-8").state).toBe("unknown");
  });

  it("propagates a fatal lease restoration error through the transition tail", async () => {
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          return {
            ...context,
            release() {
              throw new Error("lease restore failed");
            },
          };
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    await broker.start(capabilityProbe(), 1);

    await expect(broker.beginRoute("next-route", "2", "0", 2)).rejects.toMatchObject({
      code: "SYTUI_PROBE_LEASE_FAILURE",
    });
    await expect(broker.close()).rejects.toMatchObject({ code: "SYTUI_PROBE_LEASE_FAILURE" });
    expect(broker.snapshot.cleanupState).toBe("failed");
  });

  it("propagates one redacted cleanup failure to overlapping transition and close callers", async () => {
    const pendingRelease = deferred<void>();
    const privateValue = oversizedPrivateCause();
    let releases = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          return {
            ...context,
            release() {
              releases += 1;
              return pendingRelease.promise;
            },
          };
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    await broker.start(capabilityProbe(), 1);

    const changing = captureProbeError(() => broker.beginRoute("next-route", "2", "0", 2));
    const closing = captureProbeError(() => broker.close());
    await settleMicrotasks();
    expect(releases).toBe(1);

    pendingRelease.reject(new Error(privateValue));
    const [transitionError, closeError] = await Promise.all([changing, closing]);
    expect(closeError).toBe(transitionError);
    expect(transitionError.code).toBe("SYTUI_PROBE_LEASE_FAILURE");
    assertRedactedError(transitionError, privateValue);
    expect(broker.snapshot).toMatchObject({ cleanupPending: false, cleanupState: "failed" });
  });

  it("does not commit a reply when close joins an in-flight settlement", async () => {
    const pendingRelease = deferred<void>();
    let releaseCount = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const contexts: ProbeLeaseContext[] = [];
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return {
            ...context,
            release() {
              releaseCount += 1;
              return pendingRelease.promise;
            },
          };
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    await broker.start(capabilityProbe(), 1);
    const context = currentContext({ ledger, broker, contexts, queries: [], calls: [] });

    const resolving = broker.handleReply(reply(context));
    let closeCompleted = false;
    const closed = broker.close().then((snapshot) => {
      closeCompleted = true;
      return snapshot;
    });
    await Promise.resolve();
    expect(closeCompleted).toBe(false);
    expect(releaseCount).toBe(1);
    expect(ledger.get("osc-8").state).toBe("unknown");

    pendingRelease.resolve();

    await expect(resolving).resolves.toMatchObject({ outcome: "quarantined", state: null });
    await expect(closed).resolves.toMatchObject({ closed: true, active: null });
    expect(releaseCount).toBe(1);
    expect(ledger.get("osc-8").state).toBe("unknown");
  });

  it("does not commit a reply when an epoch change joins settlement", async () => {
    const pendingRelease = deferred<void>();
    let releaseCount = 0;
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const contexts: ProbeLeaseContext[] = [];
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return {
            ...context,
            release() {
              releaseCount += 1;
              return pendingRelease.promise;
            },
          };
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    await broker.start(capabilityProbe(), 1);
    const context = currentContext({ ledger, broker, contexts, queries: [], calls: [] });

    const resolving = broker.handleReply(reply(context));
    let changedCompleted = false;
    const changed = broker.beginEpoch("5", 3).then((snapshot) => {
      changedCompleted = true;
      return snapshot;
    });
    await Promise.resolve();
    expect(changedCompleted).toBe(false);
    expect(releaseCount).toBe(1);
    expect(ledger.get("osc-8").state).toBe("unknown");

    pendingRelease.resolve();

    await expect(resolving).resolves.toMatchObject({ outcome: "quarantined", state: null });
    await expect(changed).resolves.toMatchObject({ epoch: "5", active: null });
    expect(releaseCount).toBe(1);
    expect(ledger.get("osc-8").state).toBe("unknown");
  });

  it("records one resolved feature without enabling a sibling", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(capabilityProbe("mouse"), 1);

    await expect(harness.broker.handleReply(reply(currentContext(harness)))).resolves.toMatchObject(
      {
        outcome: "resolved",
        feature: "mouse",
        state: "observed",
      },
    );
    expect(harness.ledger.get("mouse")).toMatchObject({
      state: "observed",
      source: "probe-reply",
      epoch: "4",
    });
    expect(harness.ledger.get("kitty-keyboard").state).toBe("unknown");
    expect(harness.broker.snapshot.active).toBeNull();
  });

  it("bounds unmatched replies and leaves the feature unknown", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(capabilityProbe(), 1);
    const context = currentContext(harness);

    await expect(
      harness.broker.handleReply(reply(context, { command: "unrelated" })),
    ).resolves.toMatchObject({ outcome: "unmatched", state: null });
    await expect(
      harness.broker.handleReply(reply(context, { command: "unrelated" }, { atMs: 3 })),
    ).resolves.toMatchObject({
      outcome: "quarantined",
      reason: "reply-limit",
      state: "unknown",
    });
    expect(harness.ledger.get("osc-8")).toMatchObject({
      state: "unknown",
      recognition: "unknown",
    });
    expect(harness.calls.filter((call) => call.startsWith("release:"))).toHaveLength(1);
  });

  it("treats probe silence as unknown after the bounded deadline", async () => {
    const harness = createHarness();
    harness.ledger.observe({
      feature: "pixel-geometry",
      state: "unsupported",
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
      source: "terminfo",
      observedAt: "1",
    });
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(capabilityProbe("pixel-geometry"), 10);

    await expect(harness.broker.advance(30)).resolves.toMatchObject({
      outcome: "pending",
      feature: "pixel-geometry",
    });
    await expect(harness.broker.advance(31)).resolves.toMatchObject({
      outcome: "timed-out",
      feature: "pixel-geometry",
      state: "unknown",
    });
    expect(harness.ledger.get("pixel-geometry")).toMatchObject({
      state: "unsupported",
      source: "terminfo",
    });
  });

  it("quarantines an old route tail without mutating the newer route", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(capabilityProbe("mouse"), 1);
    const oldContext = currentContext(harness);

    await harness.broker.beginRoute("next-route", "2", "0", 2);
    expect(harness.broker.markFirstUsableFrame("2")).toBe("ready");
    await harness.broker.start(capabilityProbe("images"), 3);
    const newContext = currentContext(harness);

    await expect(
      harness.broker.handleReply(reply(oldContext, {}, { atMs: 4 })),
    ).resolves.toMatchObject({ outcome: "quarantined", reason: "stale-route" });
    expect(harness.ledger.get("images").state).toBe("unknown");
    await expect(
      harness.broker.handleReply(reply(newContext, {}, { atMs: 5 })),
    ).resolves.toMatchObject({ outcome: "resolved", feature: "images", state: "observed" });
    expect(harness.ledger.snapshot.routeGeneration).toBe("2");
    expect(harness.ledger.get("mouse").state).toBe("unknown");
  });

  it("quarantines a route tail even when no replacement probe is active", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(capabilityProbe("mouse"), 1);
    const oldContext = currentContext(harness);

    await harness.broker.beginRoute("next-route", "2", "0", 2);

    await expect(
      harness.broker.handleReply(reply(oldContext, {}, { atMs: 3 })),
    ).resolves.toMatchObject({ outcome: "quarantined", reason: "stale-route" });
    expect(harness.ledger.snapshot.routeGeneration).toBe("2");
    expect(harness.ledger.get("mouse").state).toBe("unknown");
  });

  it("quarantines a stale epoch and lease on the same route", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(capabilityProbe("sync-output"), 1);
    const oldContext = currentContext(harness);

    await harness.broker.beginEpoch("5", 2);
    await harness.broker.start(capabilityProbe("sync-output"), 3);
    const newContext = currentContext(harness);

    await expect(
      harness.broker.handleReply(
        reply(oldContext, { routeGeneration: "1" }, { routeGeneration: "1", atMs: 4 }),
      ),
    ).resolves.toMatchObject({ outcome: "quarantined", reason: "stale-epoch" });
    await expect(
      harness.broker.handleReply(reply(newContext, {}, { leaseId: oldContext.leaseId, atMs: 5 })),
    ).resolves.toMatchObject({ outcome: "quarantined", reason: "stale-lease" });
    expect(harness.ledger.get("sync-output").state).toBe("unknown");
    await harness.broker.handleReply(reply(newContext, {}, { atMs: 6 }));
    expect(harness.ledger.get("sync-output").state).toBe("observed");
  });

  it("rejects missing or invalid capability epochs before resolution", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(capabilityProbe(), 1);
    const context = currentContext(harness);

    const epochless = reply(context);
    expect(Reflect.deleteProperty(epochless, "epoch")).toBe(true);
    await expect(harness.broker.handleReply(epochless)).rejects.toMatchObject({
      code: "SYTUI_PROBE_INVALID_DEFINITION",
    });
    await expect(
      harness.broker.handleReply(reply(context, {}, { epoch: "not-an-epoch", atMs: 3 })),
    ).rejects.toMatchObject({ code: "SYTUI_PROBE_INVALID_DEFINITION" });
    expect(harness.ledger.get("osc-8").state).toBe("unknown");
    expect(harness.broker.snapshot.active).not.toBeNull();

    await expect(
      harness.broker.handleReply(reply(context, {}, { atMs: 4 })),
    ).resolves.toMatchObject({ outcome: "resolved", state: "observed" });
  });

  it("rejects raw controls in semantic queries before acquiring a lease", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    const control = String.fromCharCode(0x1b);

    await expect(
      harness.broker.start(
        capabilityProbe("osc-8", {
          query: { family: "terminal", operation: "capability", parameters: [control] },
        }),
        1,
      ),
    ).rejects.toBeInstanceOf(ProbeBrokerError);
    expect(harness.contexts).toEqual([]);
  });

  it("keeps control-bearing probe identifiers out of typed errors", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    const control = String.fromCharCode(0x1b);
    const error = await captureProbeError(() =>
      harness.broker.start(capabilityProbe("osc-8", { probeId: `probe${control}` }), 1),
    );

    expect(error.message).not.toContain(control);
    expect(error.received).not.toContain(control);
    expect(error.received).toBe("control-containing value");
    expect(harness.contexts).toEqual([]);
  });

  it("redacts token-shaped probe identifiers from typed errors", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    const privateValue = oversizedPrivateCause();
    const error = await captureProbeError(() =>
      harness.broker.start(capabilityProbe("osc-8", { probeId: privateValue }), 1),
    );

    expect(error.message).not.toContain(privateValue);
    expect(error.received).toBe("<redacted>");
    expect(harness.contexts).toEqual([]);
  });

  it("redacts oversized private causes from parser lease acquisition failures", async () => {
    const privateValue = oversizedPrivateCause();
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire() {
          throw new Error(privateValue);
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");

    const error = await captureProbeError(() => broker.start(capabilityProbe(), 1));
    expect(error.code).toBe("SYTUI_PROBE_LEASE_FAILURE");
    assertRedactedError(error, privateValue);
    expect(error.causeMetadata).toMatchObject({ messageLength: privateValue.length });
  });

  it("redacts oversized private causes from query submission failures", async () => {
    const privateValue = oversizedPrivateCause();
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          return { ...context, release: () => undefined };
        },
      },
      querySink: {
        send() {
          throw new Error(privateValue);
        },
      },
    });
    broker.markFirstUsableFrame("1");

    const error = await captureProbeError(() => broker.start(capabilityProbe(), 1));
    expect(error.code).toBe("SYTUI_PROBE_QUERY_FAILURE");
    assertRedactedError(error, privateValue);
    expect(error.causeMetadata).toMatchObject({ messageLength: privateValue.length });
  });

  it("redacts oversized private causes from lease release failures", async () => {
    const privateValue = oversizedPrivateCause();
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const contexts: ProbeLeaseContext[] = [];
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          contexts.push(context);
          return {
            ...context,
            release() {
              throw new Error(privateValue);
            },
          };
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    await broker.start(capabilityProbe(), 1);
    const context = currentContext({ ledger, broker, contexts, queries: [], calls: [] });

    const error = await captureProbeError(() => broker.handleReply(reply(context)));
    expect(error.code).toBe("SYTUI_PROBE_LEASE_FAILURE");
    assertRedactedError(error, privateValue);
    expect(error.causeMetadata).toMatchObject({ messageLength: privateValue.length });
  });

  it("redacts oversized private causes from probe resolver failures", async () => {
    const privateValue = oversizedPrivateCause();
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(
      capabilityProbe("osc-8", {
        resolve() {
          throw new Error(privateValue);
        },
      }),
      1,
    );

    const error = await captureProbeError(() =>
      harness.broker.handleReply(reply(currentContext(harness))),
    );
    expect(error.code).toBe("SYTUI_PROBE_RESOLVER_FAILURE");
    assertRedactedError(error, privateValue);
    expect(error.causeMetadata).toMatchObject({ messageLength: privateValue.length });
  });

  it("releases an active parser lease when the broker closes", async () => {
    const harness = createHarness();
    harness.broker.markFirstUsableFrame("1");
    await harness.broker.start(capabilityProbe(), 1);
    const context = currentContext(harness);

    await expect(harness.broker.close()).resolves.toMatchObject({ closed: true, active: null });
    expect(harness.calls.at(-1)).toBe(`release:${context.leaseId}`);
    await expect(harness.broker.close()).resolves.toMatchObject({ closed: true });
  });

  it("fails closed when exclusive parser ownership cannot be restored", async () => {
    const ledger = new CapabilityLedger({
      route: "terminal-route",
      routeGeneration: "1",
      epoch: "4",
    });
    const broker = new ProbeBroker({
      ledger,
      parserLeases: {
        acquire(context) {
          return {
            ...context,
            release() {
              throw new Error("lease release failed");
            },
          };
        },
      },
      querySink: { send: () => undefined },
    });
    broker.markFirstUsableFrame("1");
    await broker.start(capabilityProbe(), 1);
    const active = activeProbe(broker);

    await expect(
      broker.handleReply(
        reply({
          leaseId: active.leaseId,
          probeId: active.probeId,
          feature: active.feature,
          route: "terminal-route",
          routeGeneration: active.routeGeneration,
          epoch: active.epoch,
        }),
      ),
    ).rejects.toMatchObject({ code: "SYTUI_PROBE_LEASE_FAILURE" });
    expect(broker.snapshot.closed).toBe(true);
    expect(ledger.get("osc-8")).toMatchObject({ state: "unknown", source: "fallback" });
    expect(ledger.snapshot.capabilities.evidence).toHaveLength(0);
    await expect(broker.start(capabilityProbe(), 3)).rejects.toMatchObject({
      code: "SYTUI_PROBE_LEASE_FAILURE",
    });
  });
});

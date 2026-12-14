import {
  type PluginHostJson,
  type PluginHostInstance,
  type PluginHostGrants,
  type PluginHostHandler,
  type PluginHostMethodMap,
  type PluginHostScope,
  type PluginHostMethod,
  type PluginHostSuccess,
  type PluginHostEnvelope,
  type PluginHostRequest,
} from "../../../protocol/src/plugin-host-contract.ts";
import { encodePluginHostFrame } from "../../../protocol/src/plugin-host-codec.ts";
import { type PluginHostModelReadiness, PluginHostStateModel } from "./host-state.ts";
import type { PluginHostReservationModel } from "./host-reservations.ts";
import { type PluginEffectLedger, type EffectOccurrenceInput, EffectRefusal } from "./effects.ts";
import type { PluginJobRegistry } from "./host-services.ts";
import type { ChannelFrame, ChannelNotice } from "./channels.ts";
import type {
  ContributionMode,
  ContributionDescriptor,
} from "../../../protocol/src/plugin-contribution-contract.ts";
import {
  instanceStateKey,
  readReviewedRecord,
  reviewedRecorder,
  type ReviewedKey,
  type ReviewedRecord,
  type ReviewedRecorder,
} from "./reviewed-record.ts";
import {
  notStartedResult,
  notStartedSession,
  publishDormant,
  restDormant,
} from "./dormant-host.ts";
import type { PluginGenerationRegistry, GenerationLease } from "./generations.ts";
import { reviewedHandlers, registerHandlers } from "./process-host-requests.ts";
import type { PluginEventPublisher } from "./hooks.ts";
import type { ContributionRegistry, ContributionRecord } from "./contribution-registry.ts";
import type { OwnedCommandResult } from "../commands/process-runner.ts";
import {
  type HostPlacement,
  type PlacedSession,
  type PlacementUsage,
  processPlacement,
} from "./placement.ts";
import { performance } from "node:perf_hooks";
import { AwakeClock } from "./awake-clock.ts";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { realpath, mkdir } from "node:fs/promises";
import { pluginStateWriterIdentity } from "./state-migration.ts";
import {
  HostCore,
  REGISTRATION_DEADLINE_MS,
  type Deferred,
  deferred,
} from "./process-host-state.ts";
import { receiveFrames } from "./process-host-inbound.ts";
import { observeEvent, cancelObservation, viewAction } from "./process-host-observe.ts";

export type HandlerValidators = {
  input(value: PluginHostJson): boolean;
  output(value: PluginHostJson): boolean;
};
export interface ProcessPluginHostInput {
  readonly executable: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  /** Exact allowlist values; the parent environment is never inherited. */
  readonly env: Readonly<Record<string, string>>;
  readonly stateRoot: string;
  /** Where the entry runs; one owned process unless given. */
  readonly placement?: HostPlacement;
  readonly instance: PluginHostInstance;
  readonly grants: PluginHostGrants;
  readonly readiness: PluginHostModelReadiness;
  readonly handlers: readonly {
    handler: PluginHostHandler;
    validators: HandlerValidators;
  }[];
  readonly ledger: PluginHostReservationModel;
  readonly effects?: PluginEffectLedger;
  readonly childWork?: boolean;
  /** Where a package's reports on the jobs it registered go. */
  readonly jobs?: Pick<PluginJobRegistry, "update">;
  /** Where a package's channel frames go (the instance is already this host's). */
  readonly channels?: (frame: ChannelFrame) => void;
  /** Trusted capture for the occurrences the host issues a channel package to answer with. */
  readonly captureChannel?: (deadline: number) => EffectOccurrenceInput;
  /** Masks the secrets the package read in what it publishes back. */
  readonly scrub?: <T extends PluginHostJson>(value: T) => T;
  readonly contributionMode?: ContributionMode;
  /** Called when the package's published view is refused or accepted again, so readers re-list it. */
  readonly viewProblemChanged?: () => void;
  readonly generations?: PluginGenerationRegistry;
  readonly events?: PluginEventPublisher;
  readonly contributions?: {
    readonly registry: ContributionRegistry;
    readonly reviewed?: readonly ContributionDescriptor[];
    eligible(record: ContributionRecord): boolean;
    associated(historyId: string, sessionId: string): boolean;
  };
  readonly captureObservation?: (
    params: Omit<PluginHostMethodMap["plugin.observe"]["params"], "occurrenceId">,
    deadline: number,
    admittedConfig?: PluginHostJson,
  ) => EffectOccurrenceInput;
  /** Trusted runtime capture; plugin input never supplies permission/configuration snapshots. */
  readonly captureOccurrence?: (scope: PluginHostScope, deadline: number) => EffectOccurrenceInput;
  /** Idle stop: minutes of quiet before the worker is stopped (0 never) and extra reasons to stay up. */
  readonly idle?: { minutes(): number; held(): boolean };
  /** Environment values that must be fresh when a stopped package is started again. */
  readonly wakeEnv?: () => Readonly<Record<string, string>>;
  /**
   * What the package's reviewed contributions are recorded against. Given, the host records them
   * as it learns them; `dormant` also lets a valid record stand in for the worker until first use.
   */
  readonly record?: { readonly key: ReviewedKey; readonly dormant: boolean };
  /** Set by `start` from `record`. */
  readonly recorder?: ReviewedRecorder;
}
export interface PluginInvocationResult {
  readonly status: "completed" | "cancelled" | "failed" | "unknown";
  readonly output?: PluginHostJson;
  readonly effects?: "none" | "known" | "unknown";
  readonly reason?: string;
}

/** One worker with its own protocol state; a woken package gets a fresh one. */
interface Launch {
  readonly model: PluginHostStateModel;
  readonly core: HostCore;
  readonly session: PlacedSession;
}
const BUSY_TICK_MS = 50;
const QUIET_TICK_MS = 1000;

/** A live transport around the shared lifecycle model, not an OS sandbox. */
export class ProcessPluginHost {
  private get model(): PluginHostStateModel {
    return this.live.model;
  }
  private get session(): PlacedSession {
    return this.live.session;
  }
  private get core(): HostCore {
    return this.live.core;
  }
  readonly ready: Promise<void>;
  readonly registered: Promise<void>;
  private readonly waiters = new Map<string, Deferred<PluginInvocationResult>>();
  private pendingNormalBytes = 0;
  private readonly leases = new Map<string, GenerationLease>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private timerDelay = QUIET_TICK_MS;
  /** The host's own time: deadlines, receipts, pings and idle windows leave runtime freezes out. */
  private readonly clock = new AwakeClock();
  private ended = false;
  private stopping: Promise<OwnedCommandResult> | undefined;
  private shutdownSent = false;
  private failure: string | undefined;
  private unlisten: (() => void) | undefined;
  readonly stateDirectory: string;
  readonly completed: Promise<OwnedCommandResult>;
  private readonly done = deferred<OwnedCommandResult>();
  private live: Launch;
  private parking: Deferred<void> | undefined;
  /** The stopped worker's result while the host is parked. */
  private parked: OwnedCommandResult | undefined;
  private waking: Promise<void> | undefined;
  /** Calls waiting for the wake, by invocation: a cancel answers them without waiting for it. */
  private readonly wakeWaiters = new Map<string, () => void>();
  private closing = false;
  private lastBusy = 0;
  /** True while the worker is stopped for idleness and the next call will start it again. */
  get isParked(): boolean {
    return this.parked !== undefined;
  }
  /** The owned process group's id while the plugin runs. */
  get pid(): number | undefined {
    return this.session.pid;
  }
  /** Reasons of the package's open keep-alive holds, oldest first, so a stuck one can be found. */
  holds(): readonly string[] {
    return [...this.core.holds.values()];
  }
  /** What to sample for this plugin's resources; `undefined` once nothing of it runs. */
  usage(): Promise<PlacementUsage | undefined> {
    const pid = this.session.pid;
    return (
      this.session.usage?.() ?? Promise.resolve(pid === undefined ? undefined : { groups: [pid] })
    );
  }

  static async start(input: ProcessPluginHostInput): Promise<ProcessPluginHost> {
    const directory = join(await realpath(input.stateRoot), instanceStateKey(input.instance));
    const writer = input.generations?.acquire(
      input.instance.generation,
      "state-writer",
      input.instance.instanceId,
      pluginStateWriterIdentity(input.stateRoot, input.instance.package),
    );
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const real = await realpath(directory);
      const { record, contributionMode } = input;
      const stored =
        record && contributionMode
          ? readReviewedRecord(real, record.key, contributionMode)
          : undefined;
      const recorder = record ? reviewedRecorder(real, record.key, stored) : undefined;
      const host = new ProcessPluginHost(
        { ...input, ...(recorder ? { recorder } : {}) },
        real,
        record?.dormant ? stored : undefined,
      );
      void host.completed.then((result) => {
        if (result.cleanup.status === "complete" || result.cleanup.status === "not_started")
          writer?.release();
        return result;
      });
      return host;
    } catch (error) {
      writer?.release();
      throw error;
    }
  }
  private readonly input: ProcessPluginHostInput;
  private constructor(
    input: ProcessPluginHostInput,
    directory: string,
    dormant: ReviewedRecord | undefined,
  ) {
    this.input = { ...input, instance: structuredClone(input.instance) };
    this.stateDirectory = directory;
    this.completed = this.done.promise;
    this.live = dormant ? this.rest(dormant) : this.launch(input.env, undefined);
    this.ready = this.live.core.readyGate.promise;
    this.registered = this.live.core.registrationGate.promise;
    void this.registered.catch(() => {});
    this.unlisten = input.events?.listen(({ event }) => {
      if (event.context.kind !== "operation") return;
      if (event.phase === "run.settled" || event.phase === "run.stopped")
        this.core.callbackGuard.settle(event.context.scope.runId);
      if (event.phase === "approval.resolved") {
        for (const [key, occurrence] of this.core.occurrences) {
          const pending = occurrence.event;
          if (
            pending &&
            (pending.phase === "approval.waiting" || pending.phase === "run.blocked") &&
            pending.relatedId === event.relatedId &&
            JSON.stringify(pending.context) === JSON.stringify(event.context)
          )
            this.closeOccurrence(key);
        }
      }
    });
    this.arm(BUSY_TICK_MS);
  }
  /** A worker's protocol state, before any worker. */
  private open(): { model: PluginHostStateModel; core: HostCore } {
    const { input } = this;
    const model = new PluginHostStateModel(input.ledger, input.instance, this.clock.now());
    const core = new HostCore(input, model, this.clock, {
      fail: (error) => this.fail(error),
      settle: () => this.settle(),
      write: (frame, responseMethod) => this.write(frame, responseMethod),
      retainOccurrence: (key, id, remainingMs, subscriptionId) =>
        this.retainOccurrence(key, id, remainingMs, subscriptionId),
      closeOccurrence: (key) => this.closeOccurrence(key),
      closeFinishedOccurrence: (key) => this.closeFinishedOccurrence(key),
      callback: (method, params) => this.callback(method, params),
      observe: (params, admittedConfig) => this.observe(params, admittedConfig),
      cancelObservation: (id, reason) => this.cancelObservation(id, reason),
      wake: () => this.wakeForEvent(),
    });
    // Callers may await startup after scheduling other hosts; keep failure observed in the meantime.
    void core.readyGate.promise.catch(() => {});
    // Only a package that negotiates contributions describes them; others have nothing to finish.
    core.registering = Boolean(input.contributionMode && input.contributions);
    void core.registrationGate.promise.then(
      () => (core.registering = false),
      () => {},
    );
    return { model, core };
  }
  /**
   * Stands a package up from its recorded contributions with no worker: the state a host has
   * after parking, so the first call or event wakes it.
   */
  private rest(record: ReviewedRecord): Launch {
    const { model, core } = this.open();
    core.reviewed = record.descriptors;
    restDormant(core);
    const outcome = publishDormant(core, record);
    model.drain("drained", this.clock.now());
    this.retire(model);
    if (outcome !== "published")
      return this.launch(this.input.env, outcome === "frozen" ? record.descriptors : undefined);
    this.parked = notStartedResult();
    return { model, core, session: notStartedSession() };
  }
  /** Starts one worker with its own protocol state; a woken package gets a fresh one. */
  private launch(
    env: Readonly<Record<string, string>>,
    reviewed: readonly ContributionDescriptor[] | undefined,
  ): Launch {
    const { input } = this;
    const { model, core } = this.open();
    core.launchRevision = env["SYPI_PLUGIN_REGISTRY_REVISION"];
    let session: PlacedSession;
    try {
      for (const item of input.handlers) {
        model.registerHandlerModel(item.handler, item.validators);
        core.handlerValidators.set(item.handler.id, item.validators);
      }
      if (reviewed) {
        core.reviewed = reviewed;
        core.resumed = true;
        registerHandlers(core, reviewedHandlers(reviewed));
      }
      session = (input.placement ?? processPlacement).start({
        executable: input.executable,
        argv: input.argv,
        cwd: input.cwd,
        env: { ...env, SYPI_PLUGIN_STATE_DIR: this.stateDirectory },
        stateRoot: input.stateRoot,
        onStdout: (chunk) => receiveFrames(core, chunk),
      });
    } catch (error) {
      model.fail(this.clock.now());
      this.retire(model);
      throw error;
    }
    this.lastBusy = this.clock.now();
    void session.exited.then(() => this.fail(new Error("plugin exited")));
    void session.completed.then((result) => {
      const stopped =
        result.cleanup.status === "complete" || result.cleanup.status === "not_started";
      const parking = this.parking;
      if (parking && !this.closing && stopped) {
        this.retire(model);
        this.parked = result;
        this.parking = undefined;
        this.stopping = undefined;
        this.shutdownSent = false;
        parking.resolve();
        return result;
      }
      if (parking) this.failure = "plugin did not stop when parked";
      this.parking = undefined;
      this.ended = true;
      clearTimeout(this.timer);
      this.settle();
      if (stopped) {
        if (!core.failed) this.fail(new Error("plugin exited"));
        this.retire(model);
      }
      parking?.resolve();
      this.done.resolve(result);
      return result;
    });
    return { model, core, session };
  }
  /** Deadlines are checked every `BUSY_TICK_MS` while work is in flight and every `QUIET_TICK_MS` otherwise, so an idle host costs one wakeup a second. */
  private arm(delay: number): void {
    if (this.ended || this.parking || this.parked) return;
    clearTimeout(this.timer);
    this.timerDelay = delay;
    this.timer = setTimeout(() => {
      this.tick();
      this.arm(this.busy() ? BUSY_TICK_MS : QUIET_TICK_MS);
    }, delay);
  }
  private busy(): boolean {
    return (
      this.core.registering ||
      this.core.occurrences.size > 0 ||
      this.waiters.size > 0 ||
      this.model.hasLiveWork
    );
  }
  private idleMs(): number {
    return (this.input.idle?.minutes() ?? 0) * 60_000;
  }
  /** The service's reasons to keep the worker up (loops, open panels, crash recovery) and the package's own holds. */
  private parkBlocked(): boolean {
    return this.core.holds.size > 0 || (this.input.idle?.held() ?? false);
  }
  /** New work: the next deadline check must not wait out a quiet interval. */
  private wake(): void {
    if (this.timerDelay !== BUSY_TICK_MS) this.arm(BUSY_TICK_MS);
  }
  private tick(): void {
    try {
      const now = this.clock.now();
      for (const [invocation, occurrence] of this.core.occurrences) {
        if (now < occurrence.deadline) continue;
        this.closeOccurrence(invocation);
      }
      const before = this.model.phase;
      this.model.tick(now);
      if (
        (this.model.phase === "cleanup-incomplete" ||
          (before !== "draining" && this.model.phase === "draining") ||
          [...this.waiters.keys()].some((id) => this.model.outcome(id) === "unknown")) &&
        !this.core.failed
      )
        this.fail(new Error("plugin deadline expired"));
      else if (this.model.phase === "active" && now - this.core.lastTraffic >= 30000) {
        this.send(this.model.ping(randomUUID(), now));
        this.core.lastTraffic = now;
      }
      this.settle();
      if (this.busy() || this.parkBlocked()) this.lastBusy = now;
      else if (this.idleMs() > 0 && now - this.lastBusy >= this.idleMs()) this.park();
    } catch (error) {
      this.fail(error);
    }
  }
  /** Tells the package that the person stopped the job it registered as stoppable. */
  notifyJobStop(jobId: string): void {
    if (this.core.failed) return;
    this.write({
      jsonrpc: "2.0",
      method: "plugin.job.stop",
      params: { instanceId: this.input.instance.instanceId, jobId },
    });
  }
  /** Hands a job's input text to the package that registered it with `takesInput`. */
  notifyJobInput(jobId: string, text: string): void {
    if (this.core.failed) return;
    this.write({
      jsonrpc: "2.0",
      method: "plugin.job.input",
      params: { instanceId: this.input.instance.instanceId, jobId, text },
    });
  }
  /** Tells the package something about its channel; dropped while it cannot take it. */
  notifyChannel(notice: ChannelNotice): void {
    if (this.core.failed || this.core.fenced) return;
    try {
      this.write({
        jsonrpc: "2.0",
        method: notice.method,
        params: {
          instanceId: this.input.instance.instanceId,
          ...notice.params,
        },
      } as PluginHostEnvelope);
    } catch {
      // Backpressure: the package is not keeping up, and a channel message is not worth failing it for.
    }
  }
  /** An effect occurrence the package may use for `ms` to answer one channel wake, reply or offer. */
  channelOccurrence(ms: number): string | undefined {
    if (this.core.failed || this.core.fenced || !this.input.effects || !this.input.captureChannel)
      return undefined;
    const id = this.input.effects.issue(this.input.captureChannel(performance.now() + ms));
    this.wake();
    this.core.occurrences.set(`channel:${id}`, { id, deadline: this.clock.now() + ms });
    return id;
  }
  private send(request: PluginHostRequest): void {
    this.wake();
    this.transmit(this.model.markSent(request.id, this.clock.now()));
  }
  private transmit(outgoing: PluginHostRequest): void {
    this.core.correlations.set(outgoing.id, outgoing.method);
    this.write(outgoing);
  }
  private write(frame: PluginHostEnvelope, responseMethod?: PluginHostMethod): void {
    const bytes = encodePluginHostFrame(frame, {
      direction: "host-to-plugin",
      limits: this.core.limits,
      ...this.model.decodeContext,
      ...(this.core.contributionMode ? { contributionMode: this.core.contributionMode } : {}),
      ...(responseMethod ? { responseMethod } : {}),
    });
    const control =
      responseMethod === "host.effect.cancel" ||
      ("method" in frame &&
        [
          "plugin.cancel",
          "plugin.observe.cancel",
          "host.events.closed",
          "plugin.ping",
          "plugin.shutdown",
          "plugin.job.stop",
        ].includes(frame.method));
    if (!control && this.pendingNormalBytes + bytes.length > 65536)
      throw new Error("plugin output backpressure exceeded normal capacity");
    if (!control) this.pendingNormalBytes += bytes.length;
    void this.session
      .write(bytes)
      .catch((error: unknown) => this.fail(error))
      .finally(() => {
        if (!control) this.pendingNormalBytes -= bytes.length;
      });
  }
  private retainOccurrence(
    key: string,
    id: string,
    remainingMs: number,
    subscriptionId?: string,
  ): void {
    const lease = this.input.generations?.acquire(this.input.instance.generation, "resource", key);
    this.wake();
    this.core.occurrences.set(key, {
      id,
      deadline: this.clock.now() + remainingMs,
      ...(lease ? { lease } : {}),
      ...(subscriptionId ? { subscriptionId } : {}),
    });
  }
  /** A finished call's occurrence must not hold its generation open until the deadline. */
  private closeFinishedOccurrence(key: string): void {
    const occurrence = this.core.occurrences.get(key);
    if (occurrence && (this.input.effects?.idle(occurrence.id) ?? true)) this.closeOccurrence(key);
  }
  private closeOccurrence(key: string): void {
    const occurrence = this.core.occurrences.get(key);
    if (!occurrence) return;
    this.input.effects?.close(occurrence.id);
    occurrence.lease?.release();
    this.core.occurrences.delete(key);
  }
  async callback<M extends "plugin.observe" | "plugin.observe.cancel" | "plugin.view.action">(
    method: M,
    params: PluginHostMethodMap[M]["params"],
  ): Promise<PluginHostMethodMap[M]["result"]> {
    const request = this.model.callback(
      method,
      params,
      this.clock.now(),
      method === "plugin.observe.cancel" ? 65536 : 65536 - this.pendingNormalBytes,
    );
    const waiter = deferred<PluginHostSuccess["result"]>();
    this.core.callbacks.set(request.id, waiter);
    try {
      this.send(request);
    } catch (error) {
      this.core.callbacks.delete(request.id);
      throw error;
    }
    return (await waiter.promise) as PluginHostMethodMap[M]["result"];
  }
  observe(
    params: Omit<PluginHostMethodMap["plugin.observe"]["params"], "occurrenceId">,
    admittedConfig?: PluginHostJson,
  ) {
    return observeEvent(this.core, params, admittedConfig);
  }
  private cancelObservation(
    observationId: string,
    reason: "overflow" | "revoked" | "disabled" | "deadline" | "disposed",
  ): void {
    cancelObservation(this.core, observationId, reason);
  }
  async viewAction(
    params: Omit<PluginHostMethodMap["plugin.view.action"]["params"], "occurrenceId">,
  ) {
    if (this.asleep()) await this.resume();
    return viewAction(this.core, params);
  }
  invoke(
    invocationId: string,
    scope: PluginHostScope,
    handler: PluginHostHandler,
    input: PluginHostJson,
    remainingMs = 10000,
  ): Promise<PluginInvocationResult> {
    if (this.asleep()) {
      const started = performance.now();
      const cancelled = deferred<PluginInvocationResult>();
      this.wakeWaiters.set(invocationId, () => cancelled.resolve({ status: "cancelled" }));
      const woken = this.resume()
        .then(async (): Promise<PluginInvocationResult> => {
          if (!this.wakeWaiters.delete(invocationId)) return cancelled.promise;
          const left = Math.floor(remainingMs - (performance.now() - started));
          // The wake used the whole budget: nothing was sent, so the call ends here.
          if (left < 1) return { status: "failed", effects: "none", reason: "deadline" };
          return this.invoke(invocationId, scope, handler, input, left);
        })
        .finally(() => this.wakeWaiters.delete(invocationId));
      return Promise.race([woken, cancelled.promise]);
    }
    const controller = this.core.reviewed.some(
      (descriptor) => descriptor.kind === "controller" && descriptor.handler.id === handler.id,
    );
    if (controller)
      return this.core.callbackGuard.controller(scope.runId, () =>
        this.invokeHandler(invocationId, scope, handler, input, remainingMs),
      );
    return this.invokeHandler(invocationId, scope, handler, input, remainingMs);
  }
  private invokeHandler(
    invocationId: string,
    scope: PluginHostScope,
    handler: PluginHostHandler,
    input: PluginHostJson,
    remainingMs = 10000,
  ): Promise<PluginInvocationResult> {
    if (this.core.fenced) throw new EffectRefusal("stale-instance");
    if (this.waiters.has(invocationId)) throw new EffectRefusal("occurrence-conflict");
    const validators = this.core.handlerValidators.get(handler.id);
    if (!validators) throw new Error("unknown handler");
    let occurrenceId: string | undefined;
    if (this.model.decodeContext.features.some((feature) => feature !== "host.supervision.v1")) {
      if (!this.input.effects || !this.input.captureOccurrence)
        throw new Error("occurrence issuer unavailable");
      const deadline = performance.now() + remainingMs;
      occurrenceId = this.input.effects.issue({
        ...this.input.captureOccurrence(scope, deadline),
        identity: {
          runtimeId: scope.runtimeId,
          historyId: scope.historyId,
          sessionId: scope.sessionId,
        },
      });
      this.retainOccurrence(invocationId, occurrenceId, remainingMs);
    }
    let request: PluginHostRequest;
    // Queue and send are one dispatch: validation time between them must not expire the call.
    const queued = this.clock.now();
    try {
      const lease = this.input.generations?.acquire(
        this.input.instance.generation,
        "invocation",
        invocationId,
      );
      if (lease) this.leases.set(invocationId, lease);
      request = this.model.invoke(
        invocationId,
        scope,
        handler,
        input,
        validators,
        remainingMs,
        invocationId,
        queued,
        occurrenceId,
        () => {
          // Validators can reenter; sample wire and byte capacity only after validation.
          if (
            [...this.core.correlations.values()].filter((method) => method === "plugin.invoke")
              .length >= 6
          )
            throw new Error("invoke wire slots unavailable");
          return 65536 - this.pendingNormalBytes;
        },
      );
    } catch (error) {
      this.abandon(invocationId, occurrenceId);
      throw error;
    }
    this.wake();
    let outgoing: PluginHostRequest;
    try {
      outgoing = this.model.markSent(request.id, queued);
    } catch (error) {
      // A refused send reached no worker: the call is withdrawn, holds nothing and ran nothing.
      this.model.withdraw(request.id);
      this.abandon(invocationId, occurrenceId);
      const reason = error instanceof Error ? error.message : String(error);
      return Promise.resolve({ status: "failed", effects: "none", reason: `not sent: ${reason}` });
    }
    this.transmit(outgoing);
    // Answers arrive asynchronously, so the waiter exists only once the call is on the wire.
    const waiter = deferred<PluginInvocationResult>();
    this.waiters.set(invocationId, waiter);
    return waiter.promise;
  }
  /** Releases what a call holds when it never reached the worker. */
  private abandon(invocationId: string, occurrenceId: string | undefined): void {
    this.leases.get(invocationId)?.release();
    this.leases.delete(invocationId);
    if (occurrenceId) this.input.effects?.close(occurrenceId);
    this.closeOccurrence(invocationId);
  }
  cancel(invocationId: string, scope: PluginHostScope): void {
    const unwoken = this.wakeWaiters.get(invocationId);
    if (unwoken) {
      this.wakeWaiters.delete(invocationId);
      unwoken();
      return;
    }
    const request = this.model.cancel(invocationId, scope, "user", this.clock.now());
    this.closeOccurrence(invocationId);
    if (request) this.send(request);
    this.settle();
  }
  private settle(): void {
    for (const [id, waiter] of this.waiters) {
      const status = this.model.outcome(id);
      if (status === "pending") continue;
      const output = this.core.outputs.get(id);
      waiter.resolve({
        status,
        ...this.core.failures.get(id),
        ...(status === "completed" && output !== undefined ? { output } : {}),
      });
      this.waiters.delete(id);
      this.closeFinishedOccurrence(id);
      this.leases.get(id)?.release();
      this.leases.delete(id);
      this.core.outputs.delete(id);
      this.core.failures.delete(id);
    }
  }
  private fail(error: unknown): void {
    if (this.parking && !this.closing) return;
    this.fence();
    if (this.core.failed) return;
    this.core.failed = true;
    if (!this.shutdownSent || !(error instanceof Error) || error.message !== "plugin exited")
      this.failure = error instanceof Error ? error.message : String(error);
    this.core.readyGate.reject(error);
    this.core.registrationGate.reject(error);
    this.input.events?.closeConnection(this.input.instance.instanceId, "disposed");
    for (const callback of this.core.callbacks.values()) callback.reject(error);
    this.core.callbacks.clear();
    this.model.fail(this.clock.now());
    this.input.effects?.closeInstance(this.input.instance.instanceId);
    for (const key of this.core.occurrences.keys()) this.closeOccurrence(key);
    this.input.events?.lifecycle(this.input.instance, "deactivated");
    this.settle();
    const stopped = this.session.stop();
    this.stopping ??= stopped;
  }
  private retire(model: PluginHostStateModel = this.model): void {
    model.retireModel({
      instanceId: this.input.instance.instanceId,
      generation: this.input.instance.generation,
      transportClosed: true,
      handlesClosed: true,
      ownedTreeReconciled: true,
      invocationsReconciled: true,
    });
  }
  /** Logical withdrawal is synchronous; retirement is a separate, observable operation. */
  fence(): void {
    if (this.core.fenced) return;
    this.core.fenced = true;
    this.unlisten?.();
    this.unlisten = undefined;
    const { instanceId, generation, package: pkg } = this.input.instance;
    this.input.generations?.withdraw(instanceId);
    this.input.contributions?.registry.detachOwner({
      instanceId,
      generation,
      package: pkg,
    });
    this.input.effects?.fenceInstance(instanceId);
    this.input.events?.closeConnection(instanceId, "disabled");
  }
  removalStatus(): {
    failure: string | undefined;
    viewProblem: string | undefined;
    pendingEffects: number;
  } {
    return {
      failure: this.failure,
      viewProblem: this.core.viewFailure,
      pendingEffects: this.input.effects?.pendingInstance(this.input.instance.instanceId) ?? 0,
    };
  }
  /** Drain admitted calls by default; "failed" explicitly cancels, including an existing drain. */
  shutdown(reason: "drained" | "failed" = "drained"): Promise<OwnedCommandResult> {
    this.closing = true;
    this.fence();
    if (this.parked) return this.finishParked(this.parked);
    if (this.stopping) {
      if (reason === "failed" && !this.core.failed)
        this.fail(new Error("plugin shutdown cancelled"));
      return this.stopping;
    }
    this.input.events?.closeConnection(this.input.instance.instanceId, "disabled");
    this.model.drain(reason, this.clock.now());
    this.input.events?.lifecycle(this.input.instance, "deactivated");
    this.stopping = (async () => {
      if (reason === "drained") {
        await Promise.all([...this.waiters.values()].map((waiter) => waiter.promise));
        if (this.core.failed) return this.session.stop();
      } else {
        this.model.fail(this.clock.now());
        this.settle();
      }
      this.input.effects?.closeInstance(this.input.instance.instanceId);
      for (const key of this.core.occurrences.keys()) this.closeOccurrence(key);
      return this.exitProcess(reason);
    })();
    return this.stopping;
  }
  /** Asks the package to stop, then makes sure its process tree is gone. */
  private async exitProcess(reason: "drained" | "failed"): Promise<OwnedCommandResult> {
    const request = this.model.shutdown(reason, this.clock.now());
    this.send(request);
    this.shutdownSent = true;
    const timeout = deferred<void>();
    const timer = setTimeout(() => timeout.resolve(), 500);
    await Promise.race([this.session.exited, timeout.promise]);
    clearTimeout(timer);
    this.session.closeInput();
    return this.session.stop();
  }
  /** The worker was already stopped for idleness; closing the host only has to end it. */
  private finishParked(result: OwnedCommandResult): Promise<OwnedCommandResult> {
    this.input.effects?.closeInstance(this.input.instance.instanceId);
    this.input.events?.lifecycle(this.input.instance, "deactivated");
    this.ended = true;
    this.done.resolve(result);
    return Promise.resolve(result);
  }
  /** Whether the worker is stopped, stopping or still starting after idleness, so a call must wait for its wake. */
  private asleep(): boolean {
    return this.parked !== undefined || this.parking !== undefined || this.waking !== undefined;
  }
  /** Stops an idle worker without withdrawing the package: registrations stay, the next call wakes it. */
  private park(): void {
    if (this.asleep() || this.ended || this.closing || this.live.core.fenced) return;
    if (this.live.core.failed || this.busy()) return;
    this.model.drain("drained", this.clock.now());
    this.parking = deferred<void>();
    this.live.core.parking = true;
    clearTimeout(this.timer);
    this.input.events?.parkConnection(this.input.instance.instanceId);
    const stopping = this.exitProcess("drained");
    this.stopping = stopping;
    stopping.catch(() => {
      void this.session.stop();
    });
  }
  /** An observer event arrived for a stopped worker: wake it now, and say so if that fails. */
  private async wakeForEvent(): Promise<void> {
    if (!this.asleep()) return;
    try {
      await this.resume();
    } catch (error) {
      process.stderr.write(
        `sypi runtime: plugin ${this.input.instance.package.id} could not be woken; its queued observer events were dropped: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      throw error;
    }
  }
  /** Starts a parked package again; concurrent callers share one start. */
  private resume(): Promise<void> {
    this.waking ??= this.relaunch().finally(() => {
      this.waking = undefined;
    });
    return this.waking;
  }
  private async relaunch(): Promise<void> {
    await this.parking?.promise;
    if (this.closing || this.live.core.fenced) throw new EffectRefusal("stale-instance");
    const parked = this.parked;
    if (parked === undefined)
      throw new Error(`plugin ${this.input.instance.package.id} did not stop`);
    const named = (error: unknown) =>
      new Error(
        `plugin ${this.input.instance.package.id} could not be woken: ${error instanceof Error ? error.message : String(error)}`,
      );
    try {
      this.live = this.launch(
        { ...this.input.env, ...this.input.wakeEnv?.() },
        this.live.core.reviewed,
      );
    } catch (error) {
      throw named(error);
    }
    this.parked = undefined;
    this.arm(BUSY_TICK_MS);
    const { core } = this.live;
    const timeout = deferred<never>();
    const timer = setTimeout(
      () => timeout.reject(new Error("registration deadline passed")),
      REGISTRATION_DEADLINE_MS,
    );
    try {
      await Promise.race([
        core.readyGate.promise.then(() => core.registrationGate.promise),
        timeout.promise,
      ]);
    } catch (error) {
      const failure = named(error);
      this.fail(failure);
      throw failure;
    } finally {
      clearTimeout(timer);
    }
  }
}

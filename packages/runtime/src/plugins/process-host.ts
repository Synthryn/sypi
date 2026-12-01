import {
  type PluginHostJson,
  type PluginHostInstance,
  type PluginHostGrants,
  type PluginHostHandler,
  type PluginHostMethodMap,
  type PluginHostScope,
  type PluginHostLimits,
  PLUGIN_HOST_BOOTSTRAP_LIMITS,
  type PluginHostMethod,
  type PluginHostSuccess,
  type PluginHostEnvelope,
  type PluginHostRequest,
} from "../../../protocol/src/plugin-host-contract.ts";
import {
  PluginHostFramer,
  encodePluginHostFrame,
} from "../../../protocol/src/plugin-host-codec.ts";
import { type PluginHostModelReadiness, PluginHostStateModel } from "./host-state.ts";
import type { PluginHostReservationModel } from "./host-reservations.ts";
import { type PluginEffectLedger, type EffectOccurrenceInput, EffectRefusal } from "./effects.ts";
import type { PluginJobRegistry } from "./host-services.ts";
import type { ChannelFrame, ChannelNotice } from "./channels.ts";
import type {
  ContributionMode,
  ContributionDescriptor,
} from "../../../protocol/src/plugin-contribution-contract.ts";
import type { PluginGenerationRegistry, GenerationLease } from "./generations.ts";
import { type PluginEventPublisher, PluginCallbackGuard } from "./hooks.ts";
import type { ContributionRegistry, ContributionRecord } from "./contribution-registry.ts";
import {
  type OwnedSession,
  type OwnedCommandResult,
  startOwnedSession,
} from "../commands/process-runner.ts";
import { performance } from "node:perf_hooks";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { realpath, mkdir } from "node:fs/promises";
import { pluginStateWriterIdentity } from "./state-migration.ts";
import { sessionRegistryDirectory } from "../commands/session-registry.ts";
import { receiveFrames } from "./process-host-inbound.ts";
import { observeEvent, cancelObservation, viewAction } from "./process-host-observe.ts";

type Validators = { input(value: PluginHostJson): boolean; output(value: PluginHostJson): boolean };
interface ProcessPluginHostInput {
  readonly executable: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  /** Exact allowlist values; the parent environment is never inherited. */
  readonly env: Readonly<Record<string, string>>;
  readonly stateRoot: string;
  readonly instance: PluginHostInstance;
  readonly grants: PluginHostGrants;
  readonly readiness: PluginHostModelReadiness;
  readonly handlers: readonly { handler: PluginHostHandler; validators: Validators }[];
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
}
export interface PluginInvocationResult {
  readonly status: "completed" | "cancelled" | "failed" | "unknown";
  readonly output?: PluginHostJson;
  readonly effects?: "none" | "known" | "unknown";
  readonly reason?: string;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

// The project targets ES2022, which does not expose Promise.withResolvers.
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  return { promise, resolve, reject };
}

/** A live transport around the shared lifecycle model, not an OS sandbox. */
const BUSY_TICK_MS = 50;
const QUIET_TICK_MS = 1000;

export class ProcessPluginHost {
  readonly model: PluginHostStateModel;
  private readonly session: OwnedSession;
  readonly readyGate = deferred<void>();
  readonly ready = this.readyGate.promise;
  readonly registrationGate = deferred<void>();
  readonly registered = this.registrationGate.promise;
  reviewed: readonly ContributionDescriptor[] = [];
  readonly handlerValidators = new Map<string, Validators>();
  readonly framer = new PluginHostFramer();
  limits: PluginHostLimits = PLUGIN_HOST_BOOTSTRAP_LIMITS;
  readonly correlations = new Map<string, PluginHostMethod>();
  private readonly waiters = new Map<string, Deferred<PluginInvocationResult>>();
  readonly outputs = new Map<string, PluginHostJson>();
  readonly failures = new Map<string, Pick<PluginInvocationResult, "effects" | "reason">>();
  partial: number[] = [];
  private pendingNormalBytes = 0;
  readonly occurrences = new Map<
    string,
    {
      id: string;
      deadline: number;
      lease?: GenerationLease;
      subscriptionId?: string;
      event?: PluginHostMethodMap["plugin.observe"]["params"]["event"];
    }
  >();
  contributionMode: ContributionMode | undefined;
  readonly callbacks = new Map<string, Deferred<PluginHostSuccess["result"]>>();
  private readonly leases = new Map<string, GenerationLease>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private timerDelay = QUIET_TICK_MS;
  private ended = false;
  lastTraffic = Math.floor(performance.now());
  private stopping: Promise<OwnedCommandResult> | undefined;
  failed = false;
  fenced = false;
  private shutdownSent = false;
  private failure: string | undefined;
  /** Why the package's last view was refused; its earlier view stays until a valid one replaces it. */
  viewFailure: string | undefined;
  readonly callbackGuard = new PluginCallbackGuard();
  private unlisten: (() => void) | undefined;
  readonly stateDirectory: string;
  readonly completed: Promise<OwnedCommandResult>;

  static async start(input: ProcessPluginHostInput): Promise<ProcessPluginHost> {
    const key = createHash("sha256")
      .update(
        JSON.stringify([
          input.instance.runtimeId,
          input.instance.profileId,
          input.instance.package.origin,
          input.instance.package.id,
          input.instance.stateNamespace,
        ]),
      )
      .digest("hex");
    const directory = join(await realpath(input.stateRoot), key);
    const writer = input.generations?.acquire(
      input.instance.generation,
      "state-writer",
      input.instance.instanceId,
      pluginStateWriterIdentity(input.stateRoot, input.instance.package),
    );
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const host = new ProcessPluginHost(input, await realpath(directory));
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
  readonly input: ProcessPluginHostInput;
  private constructor(input: ProcessPluginHostInput, directory: string) {
    this.input = { ...input, instance: structuredClone(input.instance) };
    this.reviewed = input.contributions?.reviewed ?? [];
    void this.registered.catch(() => {});
    this.stateDirectory = directory;
    this.model = new PluginHostStateModel(
      input.ledger,
      input.instance,
      Math.floor(performance.now()),
    );
    try {
      for (const item of input.handlers) {
        this.model.registerHandlerModel(item.handler, item.validators);
        this.handlerValidators.set(item.handler.id, item.validators);
      }
    } catch (error) {
      this.model.fail(Math.floor(performance.now()));
      this.retire();
      throw error;
    }
    // Callers may await startup after scheduling other hosts; keep failure observed in the meantime.
    void this.ready.catch(() => {});
    try {
      this.session = startOwnedSession({
        executable: input.executable,
        argv: input.argv,
        cwd: input.cwd,
        env: { ...input.env, SYPI_PLUGIN_STATE_DIR: directory },
        deadlineMs: 2_147_483_647,
        cleanupBudgetMs: 1000,
        terminationGraceMs: 150,
        maxStdoutBytes: 0,
        maxStderrBytes: 4096,
        maxPendingStdinBytes: 131072,
        registry: sessionRegistryDirectory(input.stateRoot),
        onStdout: (chunk) => receiveFrames(this, chunk),
      });
    } catch (error) {
      this.model.fail(Math.floor(performance.now()));
      this.retire();
      throw error;
    }
    this.completed = this.session.completed;
    this.unlisten = input.events?.listen(({ event }) => {
      if (event.context.kind !== "operation") return;
      if (event.phase === "run.settled" || event.phase === "run.stopped")
        this.callbackGuard.settle(event.context.scope.runId);
      if (event.phase === "approval.resolved") {
        for (const [key, occurrence] of this.occurrences) {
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
    void this.session.exited.then(() => this.fail(new Error("plugin exited")));
    void this.completed.then((result) => {
      this.ended = true;
      clearTimeout(this.timer);
      this.settle();
      if (result.cleanup.status === "complete" || result.cleanup.status === "not_started") {
        if (!this.failed) this.fail(new Error("plugin exited"));
        this.retire();
      }
      return result;
    });
    this.arm(BUSY_TICK_MS);
  }
  /** Deadlines are checked every `BUSY_TICK_MS` while work is in flight and every `QUIET_TICK_MS` otherwise, so an idle host costs one wakeup a second. */
  private arm(delay: number): void {
    if (this.ended) return;
    clearTimeout(this.timer);
    this.timerDelay = delay;
    this.timer = setTimeout(() => {
      this.tick();
      this.arm(this.busy() ? BUSY_TICK_MS : QUIET_TICK_MS);
    }, delay);
  }
  private busy(): boolean {
    return this.occurrences.size > 0 || this.waiters.size > 0 || this.model.hasLiveDeadlines;
  }
  /** New work: the next deadline check must not wait out a quiet interval. */
  private wake(): void {
    if (this.timerDelay !== BUSY_TICK_MS) this.arm(BUSY_TICK_MS);
  }
  private tick(): void {
    try {
      const now = Math.floor(performance.now());
      for (const [invocation, occurrence] of this.occurrences) {
        if (now < occurrence.deadline) continue;
        this.closeOccurrence(invocation);
      }
      const before = this.model.phase;
      this.model.tick(now);
      if (
        (this.model.phase === "cleanup-incomplete" ||
          (before !== "draining" && this.model.phase === "draining") ||
          [...this.waiters.keys()].some((id) => this.model.outcome(id) === "unknown")) &&
        !this.failed
      )
        this.fail(new Error("plugin deadline expired"));
      else if (this.model.phase === "active" && now - this.lastTraffic >= 30000) {
        this.send(this.model.ping(randomUUID(), now));
        this.lastTraffic = now;
      }
      this.settle();
    } catch (error) {
      this.fail(error);
    }
  }
  /** Tells the package that the person stopped the job it registered as stoppable. */
  notifyJobStop(jobId: string): void {
    if (this.failed) return;
    this.write({
      jsonrpc: "2.0",
      method: "plugin.job.stop",
      params: { instanceId: this.input.instance.instanceId, jobId },
    });
  }
  /** Tells the package something about its channel; dropped while it cannot take it. */
  notifyChannel(notice: ChannelNotice): void {
    if (this.failed || this.fenced) return;
    try {
      this.write({
        jsonrpc: "2.0",
        method: notice.method,
        params: { instanceId: this.input.instance.instanceId, ...notice.params },
      } as PluginHostEnvelope);
    } catch {
      // Backpressure: the package is not keeping up, and a channel message is not worth failing it for.
    }
  }
  /** An effect occurrence the package may use for `ms` to answer one channel wake, reply or offer. */
  channelOccurrence(ms: number): string | undefined {
    if (this.failed || this.fenced || !this.input.effects || !this.input.captureChannel)
      return undefined;
    const deadline = performance.now() + ms;
    const id = this.input.effects.issue(this.input.captureChannel(deadline));
    this.wake();
    this.occurrences.set(`channel:${id}`, { id, deadline });
    return id;
  }
  private send(request: PluginHostRequest): void {
    this.wake();
    const outgoing = this.model.markSent(request.id, Math.floor(performance.now()));
    this.correlations.set(outgoing.id, outgoing.method);
    this.write(outgoing);
  }
  write(frame: PluginHostEnvelope, responseMethod?: PluginHostMethod): void {
    const bytes = encodePluginHostFrame(frame, {
      direction: "host-to-plugin",
      limits: this.limits,
      ...this.model.decodeContext,
      ...(this.contributionMode ? { contributionMode: this.contributionMode } : {}),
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
  retainOccurrence(key: string, id: string, deadline: number, subscriptionId?: string): void {
    const lease = this.input.generations?.acquire(this.input.instance.generation, "resource", key);
    this.wake();
    this.occurrences.set(key, {
      id,
      deadline,
      ...(lease ? { lease } : {}),
      ...(subscriptionId ? { subscriptionId } : {}),
    });
  }
  /** A finished call's occurrence must not hold its generation open until the deadline. */
  closeFinishedOccurrence(key: string): void {
    const occurrence = this.occurrences.get(key);
    if (occurrence && (this.input.effects?.idle(occurrence.id) ?? true)) this.closeOccurrence(key);
  }
  closeOccurrence(key: string): void {
    const occurrence = this.occurrences.get(key);
    if (!occurrence) return;
    this.input.effects?.close(occurrence.id);
    occurrence.lease?.release();
    this.occurrences.delete(key);
  }
  async callback<M extends "plugin.observe" | "plugin.observe.cancel" | "plugin.view.action">(
    method: M,
    params: PluginHostMethodMap[M]["params"],
  ): Promise<PluginHostMethodMap[M]["result"]> {
    const request = this.model.callback(
      method,
      params,
      Math.floor(performance.now()),
      method === "plugin.observe.cancel" ? 65536 : 65536 - this.pendingNormalBytes,
    );
    const waiter = deferred<PluginHostSuccess["result"]>();
    this.callbacks.set(request.id, waiter);
    try {
      this.send(request);
    } catch (error) {
      this.callbacks.delete(request.id);
      throw error;
    }
    return (await waiter.promise) as PluginHostMethodMap[M]["result"];
  }
  observe(
    params: Omit<PluginHostMethodMap["plugin.observe"]["params"], "occurrenceId">,
    admittedConfig?: PluginHostJson,
  ) {
    return observeEvent(this, params, admittedConfig);
  }
  cancelObservation(
    observationId: string,
    reason: "overflow" | "revoked" | "disabled" | "deadline" | "disposed",
  ): void {
    cancelObservation(this, observationId, reason);
  }
  viewAction(params: Omit<PluginHostMethodMap["plugin.view.action"]["params"], "occurrenceId">) {
    return viewAction(this, params);
  }
  invoke(
    invocationId: string,
    scope: PluginHostScope,
    handler: PluginHostHandler,
    input: PluginHostJson,
    remainingMs = 10000,
  ): Promise<PluginInvocationResult> {
    const controller = this.reviewed.some(
      (descriptor) => descriptor.kind === "controller" && descriptor.handler.id === handler.id,
    );
    if (controller)
      return this.callbackGuard.controller(scope.runId, () =>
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
    if (this.fenced) throw new EffectRefusal("stale-instance");
    if (this.waiters.has(invocationId)) throw new EffectRefusal("occurrence-conflict");
    const validators = this.handlerValidators.get(handler.id);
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
      this.retainOccurrence(invocationId, occurrenceId, deadline);
    }
    let request: PluginHostRequest;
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
        Math.floor(performance.now()),
        occurrenceId,
        () => {
          // Validators can reenter; sample wire and byte capacity only after validation.
          if (
            [...this.correlations.values()].filter((method) => method === "plugin.invoke").length >=
            6
          )
            throw new Error("invoke wire slots unavailable");
          return 65536 - this.pendingNormalBytes;
        },
      );
    } catch (error) {
      this.leases.get(invocationId)?.release();
      this.leases.delete(invocationId);
      if (occurrenceId) this.input.effects?.close(occurrenceId);
      this.closeOccurrence(invocationId);
      throw error;
    }
    const waiter = deferred<PluginInvocationResult>();
    this.waiters.set(invocationId, waiter);
    this.send(request);
    return waiter.promise;
  }
  cancel(invocationId: string, scope: PluginHostScope): void {
    const request = this.model.cancel(invocationId, scope, "user", Math.floor(performance.now()));
    this.closeOccurrence(invocationId);
    if (request) this.send(request);
    this.settle();
  }
  settle(): void {
    for (const [id, waiter] of this.waiters) {
      const status = this.model.outcome(id);
      if (status === "pending") continue;
      const output = this.outputs.get(id);
      waiter.resolve({
        status,
        ...this.failures.get(id),
        ...(status === "completed" && output !== undefined ? { output } : {}),
      });
      this.waiters.delete(id);
      this.closeFinishedOccurrence(id);
      this.leases.get(id)?.release();
      this.leases.delete(id);
      this.outputs.delete(id);
      this.failures.delete(id);
    }
  }
  fail(error: unknown): void {
    this.fence();
    if (this.failed) return;
    this.failed = true;
    if (!this.shutdownSent || !(error instanceof Error) || error.message !== "plugin exited")
      this.failure = error instanceof Error ? error.message : String(error);
    this.readyGate.reject(error);
    this.registrationGate.reject(error);
    this.input.events?.closeConnection(this.input.instance.instanceId, "disposed");
    for (const callback of this.callbacks.values()) callback.reject(error);
    this.callbacks.clear();
    this.model.fail(Math.floor(performance.now()));
    this.input.effects?.closeInstance(this.input.instance.instanceId);
    for (const key of this.occurrences.keys()) this.closeOccurrence(key);
    this.input.events?.lifecycle(this.input.instance, "deactivated");
    this.settle();
    const stopped = this.session.stop();
    this.stopping ??= stopped;
  }
  private retire(): void {
    this.model.retireModel({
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
    if (this.fenced) return;
    this.fenced = true;
    this.unlisten?.();
    this.unlisten = undefined;
    const { instanceId, generation, package: pkg } = this.input.instance;
    this.input.generations?.withdraw(instanceId);
    this.input.contributions?.registry.detachOwner({ instanceId, generation, package: pkg });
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
      viewProblem: this.viewFailure,
      pendingEffects: this.input.effects?.pendingInstance(this.input.instance.instanceId) ?? 0,
    };
  }
  /** Drain admitted calls by default; "failed" explicitly cancels, including an existing drain. */
  shutdown(reason: "drained" | "failed" = "drained"): Promise<OwnedCommandResult> {
    this.fence();
    if (this.stopping) {
      if (reason === "failed" && !this.failed) this.fail(new Error("plugin shutdown cancelled"));
      return this.stopping;
    }
    this.input.events?.closeConnection(this.input.instance.instanceId, "disabled");
    this.model.drain(reason, Math.floor(performance.now()));
    this.input.events?.lifecycle(this.input.instance, "deactivated");
    this.stopping = (async () => {
      if (reason === "drained") {
        await Promise.all([...this.waiters.values()].map((waiter) => waiter.promise));
        if (this.failed) return this.session.stop();
      } else {
        this.model.fail(Math.floor(performance.now()));
        this.settle();
      }
      this.input.effects?.closeInstance(this.input.instance.instanceId);
      for (const key of this.occurrences.keys()) this.closeOccurrence(key);
      const request = this.model.shutdown(reason, Math.floor(performance.now()));
      this.send(request);
      this.shutdownSent = true;
      const timeout = deferred<void>();
      const timer = setTimeout(() => timeout.resolve(), 500);
      await Promise.race([this.session.exited, timeout.promise]);
      clearTimeout(timer);
      this.session.closeInput();
      return this.session.stop();
    })();
    return this.stopping;
  }
}

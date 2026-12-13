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
import type { PluginGenerationRegistry, GenerationLease } from "./generations.ts";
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
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { realpath, mkdir } from "node:fs/promises";
import { pluginStateWriterIdentity } from "./state-migration.ts";
import { HostCore, type Deferred, deferred } from "./process-host-state.ts";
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
}
export interface PluginInvocationResult {
  readonly status: "completed" | "cancelled" | "failed" | "unknown";
  readonly output?: PluginHostJson;
  readonly effects?: "none" | "known" | "unknown";
  readonly reason?: string;
}

/** A live transport around the shared lifecycle model, not an OS sandbox. */
const BUSY_TICK_MS = 50;
const QUIET_TICK_MS = 1000;

export class ProcessPluginHost {
  private readonly model: PluginHostStateModel;
  private readonly session: PlacedSession;
  private readonly core: HostCore;
  readonly ready: Promise<void>;
  readonly registered: Promise<void>;
  private readonly waiters = new Map<string, Deferred<PluginInvocationResult>>();
  private pendingNormalBytes = 0;
  private readonly leases = new Map<string, GenerationLease>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private timerDelay = QUIET_TICK_MS;
  private ended = false;
  private stopping: Promise<OwnedCommandResult> | undefined;
  private shutdownSent = false;
  private failure: string | undefined;
  private unlisten: (() => void) | undefined;
  readonly stateDirectory: string;
  readonly completed: Promise<OwnedCommandResult>;
  /** The owned process group's id while the plugin runs. */
  get pid(): number | undefined {
    return this.session.pid;
  }
  /** What to sample for this plugin's resources; `undefined` once nothing of it runs. */
  usage(): Promise<PlacementUsage | undefined> {
    const pid = this.session.pid;
    return (
      this.session.usage?.() ?? Promise.resolve(pid === undefined ? undefined : { groups: [pid] })
    );
  }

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
  private readonly input: ProcessPluginHostInput;
  private constructor(input: ProcessPluginHostInput, directory: string) {
    this.input = { ...input, instance: structuredClone(input.instance) };
    this.stateDirectory = directory;
    this.model = new PluginHostStateModel(
      input.ledger,
      input.instance,
      Math.floor(performance.now()),
    );
    this.core = new HostCore(this.input, this.model, {
      fail: (error) => this.fail(error),
      settle: () => this.settle(),
      write: (frame, responseMethod) => this.write(frame, responseMethod),
      retainOccurrence: (key, id, deadline, subscriptionId) =>
        this.retainOccurrence(key, id, deadline, subscriptionId),
      closeOccurrence: (key) => this.closeOccurrence(key),
      closeFinishedOccurrence: (key) => this.closeFinishedOccurrence(key),
      callback: (method, params) => this.callback(method, params),
      observe: (params, admittedConfig) => this.observe(params, admittedConfig),
      cancelObservation: (id, reason) => this.cancelObservation(id, reason),
    });
    this.ready = this.core.readyGate.promise;
    this.registered = this.core.registrationGate.promise;
    void this.registered.catch(() => {});
    try {
      for (const item of input.handlers) {
        this.model.registerHandlerModel(item.handler, item.validators);
        this.core.handlerValidators.set(item.handler.id, item.validators);
      }
    } catch (error) {
      this.model.fail(Math.floor(performance.now()));
      this.retire();
      throw error;
    }
    // Callers may await startup after scheduling other hosts; keep failure observed in the meantime.
    void this.ready.catch(() => {});
    try {
      this.session = (input.placement ?? processPlacement).start({
        executable: input.executable,
        argv: input.argv,
        cwd: input.cwd,
        env: { ...input.env, SYPI_PLUGIN_STATE_DIR: directory },
        stateRoot: input.stateRoot,
        onStdout: (chunk) => receiveFrames(this.core, chunk),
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
    void this.session.exited.then(() => this.fail(new Error("plugin exited")));
    void this.completed.then((result) => {
      this.ended = true;
      clearTimeout(this.timer);
      this.settle();
      if (result.cleanup.status === "complete" || result.cleanup.status === "not_started") {
        if (!this.core.failed) this.fail(new Error("plugin exited"));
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
    return this.core.occurrences.size > 0 || this.waiters.size > 0 || this.model.hasLiveDeadlines;
  }
  /** New work: the next deadline check must not wait out a quiet interval. */
  private wake(): void {
    if (this.timerDelay !== BUSY_TICK_MS) this.arm(BUSY_TICK_MS);
  }
  private tick(): void {
    try {
      const now = Math.floor(performance.now());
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
    const deadline = performance.now() + ms;
    const id = this.input.effects.issue(this.input.captureChannel(deadline));
    this.wake();
    this.core.occurrences.set(`channel:${id}`, { id, deadline });
    return id;
  }
  private send(request: PluginHostRequest): void {
    this.wake();
    const outgoing = this.model.markSent(request.id, Math.floor(performance.now()));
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
    deadline: number,
    subscriptionId?: string,
  ): void {
    const lease = this.input.generations?.acquire(this.input.instance.generation, "resource", key);
    this.wake();
    this.core.occurrences.set(key, {
      id,
      deadline,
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
      Math.floor(performance.now()),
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
  viewAction(params: Omit<PluginHostMethodMap["plugin.view.action"]["params"], "occurrenceId">) {
    return viewAction(this.core, params);
  }
  invoke(
    invocationId: string,
    scope: PluginHostScope,
    handler: PluginHostHandler,
    input: PluginHostJson,
    remainingMs = 10000,
  ): Promise<PluginInvocationResult> {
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
            [...this.core.correlations.values()].filter((method) => method === "plugin.invoke")
              .length >= 6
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
    this.model.fail(Math.floor(performance.now()));
    this.input.effects?.closeInstance(this.input.instance.instanceId);
    for (const key of this.core.occurrences.keys()) this.closeOccurrence(key);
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
    this.fence();
    if (this.stopping) {
      if (reason === "failed" && !this.core.failed)
        this.fail(new Error("plugin shutdown cancelled"));
      return this.stopping;
    }
    this.input.events?.closeConnection(this.input.instance.instanceId, "disabled");
    this.model.drain(reason, Math.floor(performance.now()));
    this.input.events?.lifecycle(this.input.instance, "deactivated");
    this.stopping = (async () => {
      if (reason === "drained") {
        await Promise.all([...this.waiters.values()].map((waiter) => waiter.promise));
        if (this.core.failed) return this.session.stop();
      } else {
        this.model.fail(Math.floor(performance.now()));
        this.settle();
      }
      this.input.effects?.closeInstance(this.input.instance.instanceId);
      for (const key of this.core.occurrences.keys()) this.closeOccurrence(key);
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

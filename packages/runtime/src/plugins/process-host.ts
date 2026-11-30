import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  PluginHostFramer,
  encodePluginHostFrame,
  PLUGIN_HOST_BOOTSTRAP_LIMITS,
  isPluginHostJson,
  type PluginHostEnvelope,
  type PluginHostInstance,
  type PluginHostGrants,
  type PluginHostMethod,
  type PluginHostLimits,
  type PluginHostRequest,
  type PluginHostHandler,
  type PluginHostJson,
  type PluginHostScope,
  type PluginHostMethodMap,
  type PluginHostSuccess,
} from "../../../protocol/src/plugin-host-contract.ts";
import { type PluginEffectLedger, EffectRefusal, type EffectOccurrenceInput } from "./effects.ts";
import {
  negotiateContributions,
  fitsContributionEnvelope,
  type ContributionMode,
  type ContributionDescriptor,
} from "../../../protocol/src/plugin-contribution-contract.ts";
import type { ContributionRegistry, ContributionRecord } from "./contribution-registry.ts";
import { PluginCallbackGuard, type PluginEventPublisher } from "./hooks.ts";
import type { PluginGenerationRegistry, GenerationLease } from "./generations.ts";
import { pluginStateWriterIdentity } from "./state-migration.ts";
import type { PluginJobRegistry } from "./host-services.ts";
import type { ChannelFrame, ChannelNotice } from "./channels.ts";
import { sessionRegistryDirectory } from "../commands/session-registry.ts";
import { viewViolation } from "./view-violation.ts";
import { parseControlFrame } from "../../../protocol/src/session-contract.ts";
import {
  startOwnedSession,
  type OwnedSession,
  type OwnedCommandResult,
} from "../commands/process-runner.ts";
import {
  PluginHostStateModel,
  type PluginHostReservationModel,
  type PluginHostModelReadiness,
} from "./host-state.ts";

type Validators = { input(value: PluginHostJson): boolean; output(value: PluginHostJson): boolean };
export interface ProcessPluginHostInput {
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
  private readonly model: PluginHostStateModel;
  private readonly session: OwnedSession;
  private readonly readyGate = deferred<void>();
  readonly ready = this.readyGate.promise;
  private readonly registrationGate = deferred<void>();
  readonly registered = this.registrationGate.promise;
  private reviewed: readonly ContributionDescriptor[] = [];
  private readonly handlerValidators = new Map<string, Validators>();
  private readonly framer = new PluginHostFramer();
  private limits: PluginHostLimits = PLUGIN_HOST_BOOTSTRAP_LIMITS;
  private readonly correlations = new Map<string, PluginHostMethod>();
  private readonly waiters = new Map<string, Deferred<PluginInvocationResult>>();
  private readonly outputs = new Map<string, PluginHostJson>();
  private readonly failures = new Map<string, Pick<PluginInvocationResult, "effects" | "reason">>();
  private partial: number[] = [];
  private pendingNormalBytes = 0;
  private readonly occurrences = new Map<
    string,
    {
      id: string;
      deadline: number;
      lease?: GenerationLease;
      subscriptionId?: string;
      event?: PluginHostMethodMap["plugin.observe"]["params"]["event"];
    }
  >();
  private contributionMode: ContributionMode | undefined;
  private readonly callbacks = new Map<string, Deferred<PluginHostSuccess["result"]>>();
  private readonly leases = new Map<string, GenerationLease>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private timerDelay = QUIET_TICK_MS;
  private ended = false;
  private lastTraffic = Math.floor(performance.now());
  private stopping: Promise<OwnedCommandResult> | undefined;
  private failed = false;
  private fenced = false;
  private shutdownSent = false;
  private failure: string | undefined;
  /** Why the package's last view was refused; its earlier view stays until a valid one replaces it. */
  private viewFailure: string | undefined;
  private readonly callbackGuard = new PluginCallbackGuard();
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
  private readonly input: ProcessPluginHostInput;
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
        onStdout: (chunk) => this.receive(chunk),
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
  private write(frame: PluginHostEnvelope, responseMethod?: PluginHostMethod): void {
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
  private receive(bytes: Uint8Array): void {
    if (this.failed) return;
    try {
      for (const byte of bytes) {
        if (this.partial.length >= this.limits.frameBytes)
          throw new Error("plugin frame exceeded limit");
        this.partial.push(byte);
        if (byte !== 10) continue;
        const raw = Uint8Array.from(this.partial);
        this.partial = [];
        // The framer needs the correlated result schema; inspect only a bounded strict frame first.
        const value = parseControlFrame(raw).value as { id?: string };
        const method = value?.id ? this.correlations.get(value.id) : undefined;
        if (this.contributionMode && this.judgeView(value, this.contributionMode)) {
          this.lastTraffic = Math.floor(performance.now());
          continue;
        }
        const [frame] = this.framer.push(raw, {
          direction: "plugin-to-host",
          limits: this.limits,
          ...this.model.decodeContext,
          ...(this.contributionMode ? { contributionMode: this.contributionMode } : {}),
          ...(method ? { responseMethod: method } : {}),
        });
        if (!frame) throw new Error("missing plugin frame");
        const now = Math.floor(performance.now());
        if (this.model.phase === "starting") {
          const response = this.model.handshake(
            raw,
            { major: 0, minor: 1, patch: 0 },
            this.input.grants,
            now,
            new Set([
              "host.supervision.v1",
              ...(this.input.effects && this.input.captureOccurrence
                ? ["host.effects.v1" as const, "host.configuration.v1" as const]
                : []),
              ...(this.input.childWork && this.input.effects && this.input.captureOccurrence
                ? ["host.child-work.v1" as const]
                : []),
              ...(this.input.events &&
              this.input.captureObservation &&
              this.input.effects &&
              this.input.contributions
                ? ["host.observation.v1" as const]
                : []),
              ...(this.input.contributionMode && this.input.contributions
                ? ["host.contributions.v1" as const]
                : []),
            ]),
          );
          this.write(response, "host.handshake");
          if ("result" in response && "limits" in response.result)
            this.limits = response.result.limits;
        } else if (this.model.phase === "negotiated") {
          const response = this.model.ready(raw, this.input.readiness, now);
          this.write(response, "host.ready");
          if (
            !("result" in response) ||
            !("status" in response.result) ||
            response.result.status !== "validated"
          )
            throw new Error("plugin readiness rejected");
          this.model.activateModel();
          this.readyGate.resolve();
        } else {
          if (
            "method" in frame &&
            (frame.method === "host.configuration.read" ||
              frame.method.startsWith("host.effect.") ||
              frame.method.startsWith("host.events.") ||
              frame.method.startsWith("host.contributions."))
          ) {
            void this.effectRequest(frame as PluginHostRequest).catch((error: unknown) =>
              this.fail(error),
            );
          } else if ("method" in frame && frame.method === "plugin.job.update") {
            const { instanceId, jobId, ...update } = frame.params;
            if (instanceId !== this.input.instance.instanceId)
              throw new Error("job report identity mismatch");
            this.input.jobs?.update(instanceId, jobId, update);
          } else if ("method" in frame && frame.method.startsWith("plugin.channel.")) {
            const channelFrame = frame as ChannelFrame;
            if (channelFrame.params.instanceId !== this.input.instance.instanceId)
              throw new Error("channel frame identity mismatch");
            this.input.channels?.(channelFrame);
          } else {
            this.model.receive(raw, now);
            if (!("method" in frame) && frame.id) {
              const callback = this.callbacks.get(frame.id);
              if (callback) {
                this.callbacks.delete(frame.id);
                if ("result" in frame) callback.resolve(frame.result);
                else callback.reject(new EffectRefusal(frame.error.data?.kind ?? "unavailable"));
              }
            }
          }
          if (!("method" in frame) && frame.id) {
            this.correlations.delete(frame.id);
            if (
              method === "plugin.invoke" &&
              "result" in frame &&
              "invocationId" in frame.result &&
              "output" in frame.result
            )
              this.outputs.set(
                frame.result.invocationId,
                this.input.scrub?.(frame.result.output) ?? frame.result.output,
              );
            if (
              method === "plugin.invoke" &&
              "result" in frame &&
              "invocationId" in frame.result &&
              "effects" in frame.result
            )
              this.failures.set(frame.result.invocationId, {
                effects: frame.result.effects,
                ...("reason" in frame.result
                  ? { reason: this.input.scrub?.(frame.result.reason) ?? frame.result.reason }
                  : {}),
              });
          }
        }
        this.lastTraffic = now;
        this.settle();
      }
    } catch (error) {
      this.fail(error);
    }
  }
  /** A view that breaks the frame contract is refused alone: the package stays up with its earlier view. */
  private judgeView(frame: { id?: string }, mode: ContributionMode): boolean {
    const violation = viewViolation(frame, mode);
    if (violation === undefined) return false;
    const problem = violation ?? undefined;
    if (problem !== this.viewFailure) {
      this.viewFailure = problem;
      this.input.viewProblemChanged?.();
    }
    if (violation === null || !frame.id) return false;
    this.write(
      {
        jsonrpc: "2.0",
        id: frame.id,
        error: {
          code: -32000,
          message: `view refused: ${problem ?? ""}`,
          data: { kind: "not-authorized" },
        },
      },
      "host.effect.admit",
    );
    return true;
  }
  private async effectRequest(request: PluginHostRequest): Promise<void> {
    const control =
      request.method === "host.effect.cancel" || request.method === "host.events.unsubscribe";
    const admitted = this.model.admitPeerRequest(request.id, control);
    try {
      if (!admitted) throw new EffectRefusal("limit-exceeded");
      if (this.fenced && !control) throw new EffectRefusal("stale-instance");
      if (
        !("instanceId" in request.params) ||
        request.params.instanceId !== this.input.instance.instanceId
      )
        throw new EffectRefusal("stale-instance");
      const ledger = this.input.effects;
      let result;
      if (request.method === "host.configuration.read") {
        if (!ledger) throw new EffectRefusal("unavailable");
        result = ledger.readConfiguration(request.params);
      } else if (request.method === "host.effect.admit") {
        if (!ledger) throw new EffectRefusal("unavailable");
        result = ledger.admit(request.params);
      } else if (request.method === "host.effect.execute") {
        if (!ledger) throw new EffectRefusal("unavailable");
        result = await ledger.execute(request.params);
      } else if (request.method === "host.effect.cancel") {
        if (!ledger) throw new EffectRefusal("unavailable");
        result = ledger.cancel(request.params);
      } else if (request.method === "host.contributions.negotiate") {
        if (!this.input.contributionMode || !this.input.contributions || this.contributionMode)
          throw new EffectRefusal("unavailable");
        const negotiation = negotiateContributions(
          request.params.handshake,
          this.input.contributionMode,
          "plugin",
        );
        if (negotiation.status === "selected") {
          this.model.setContributionMode(negotiation.mode);
          this.contributionMode = negotiation.mode;
        }
        result = { instanceId: this.input.instance.instanceId, negotiation };
      } else if (request.method === "host.contributions.describe") {
        if (!this.contributionMode || !this.input.contributions)
          throw new EffectRefusal("unavailable");
        if (!fitsContributionEnvelope(request, this.contributionMode))
          throw new EffectRefusal("limit-exceeded");
        const { instanceId, generation, package: pkg } = this.input.instance;
        if (!this.input.generations) throw new EffectRefusal("undeclared-contribution");
        if (!this.input.contributions.reviewed && this.reviewed.length === 0) {
          const descriptors = request.params.mutations.map((mutation) => {
            if (mutation.kind !== "add") throw new EffectRefusal("undeclared-contribution");
            return mutation.descriptor;
          });
          this.input.generations.freeze(this.input.instance, descriptors);
          const handlers = new Map<string, PluginHostHandler>();
          for (const descriptor of descriptors) {
            const discovered =
              descriptor.kind === "provider"
                ? [descriptor.prepare, descriptor.complete]
                : "handler" in descriptor
                  ? [descriptor.handler]
                  : "actionHandler" in descriptor && descriptor.actionHandler
                    ? [descriptor.actionHandler]
                    : [];
            for (const handler of discovered) {
              const previous = handlers.get(handler.id);
              if (
                previous &&
                (previous.inputContract !== handler.inputContract ||
                  previous.outputContract !== handler.outputContract)
              )
                throw new EffectRefusal("undeclared-contribution");
              handlers.set(handler.id, handler);
            }
          }
          for (const handler of handlers.values()) {
            const validators = { input: isPluginHostJson, output: isPluginHostJson };
            this.model.registerHandlerModel(handler, validators);
            this.handlerValidators.set(handler.id, validators);
          }
          this.reviewed = structuredClone(descriptors);
        }
        if (
          !this.reviewed.every((descriptor) =>
            this.input.generations?.declares(this.input.instance, descriptor),
          )
        )
          throw new EffectRefusal("undeclared-contribution");
        result = this.input.contributions.registry.describe(
          { instanceId, generation, package: pkg },
          this.reviewed,
          request.params,
        );
        if (result.status !== "described") throw new EffectRefusal("undeclared-contribution");
        this.registrationGate.resolve();
      } else if (request.method === "host.events.subscribe") {
        const contributions = this.input.contributions;
        if (!contributions || !this.input.events || !this.contributionMode)
          throw new EffectRefusal("unavailable");
        const { instanceId, generation, package: pkg } = this.input.instance;
        const owner = { instanceId, generation, package: pkg };
        const reference = {
          registrationId: request.params.registrationId,
          expectedRevision: request.params.expectedRevision,
        };
        const retained = contributions.registry.retainMetadata(owner, reference);
        if (!retained) throw new EffectRefusal("undeclared-contribution");
        const subscriptionRecord = contributions.registry.readRetainedMetadata(owner, retained);
        contributions.registry.releaseMetadata(owner, retained);
        if (!subscriptionRecord) throw new EffectRefusal("undeclared-contribution");
        if (!this.input.generations?.declares(this.input.instance, subscriptionRecord.descriptor))
          throw new EffectRefusal("undeclared-contribution");
        result = this.input.events.subscribe(
          {
            instance: this.input.instance,
            queueEvents: this.contributionMode.limits.queueEvents,
            eligible: (record) => contributions.eligible(record),
            belongsTo: (graphRevision) =>
              this.input.generations?.belongsTo(this.input.instance, graphRevision) ?? false,
            prepared: () => this.input.generations?.isPrepared(generation) ?? false,
            associated: (history, session) => contributions.associated(history, session),
            retain: () => {
              const lease = this.input.generations?.acquire(
                this.input.instance.generation,
                "callback",
                subscriptionRecord.registrationId,
              );
              return () => lease?.release();
            },
            observe: (params, admittedConfig) => this.observe(params, admittedConfig),
            cancel: (id, reason) => this.cancelObservation(id, reason),
            fence: (id) => {
              for (const [key, occurrence] of this.occurrences)
                if (occurrence.subscriptionId === id) this.closeOccurrence(key);
            },
            closed: (params) =>
              this.write({ jsonrpc: "2.0", method: "host.events.closed", params }),
            reserve: (id, bytes) =>
              this.input.ledger.allocate(
                this.input.instance.instanceId,
                `observer:${id}`,
                "observer",
                bytes,
              ),
            release: (id) =>
              this.input.ledger.releaseAllocation(this.input.instance.instanceId, `observer:${id}`),
          },
          subscriptionRecord,
        );
      } else if (request.method === "host.events.unsubscribe") {
        if (!this.input.events) throw new EffectRefusal("unavailable");
        result = this.input.events.unsubscribe(
          this.input.instance.instanceId,
          request.params.subscriptionId,
        );
      } else throw new EffectRefusal("unavailable");
      if (!this.failed) this.write({ jsonrpc: "2.0", id: request.id, result }, request.method);
    } catch (error) {
      if (!this.failed)
        this.write(
          {
            jsonrpc: "2.0",
            id: request.id,
            error: {
              code: -32000,
              message: error instanceof EffectRefusal ? error.message : "unavailable",
              data: { kind: error instanceof EffectRefusal ? error.kind : "unavailable" },
            },
          },
          request.method,
        );
    } finally {
      if (admitted) this.model.settlePeerRequest(control);
    }
  }
  private retainOccurrence(
    key: string,
    id: string,
    deadline: number,
    subscriptionId?: string,
  ): void {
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
  private closeFinishedOccurrence(key: string): void {
    const occurrence = this.occurrences.get(key);
    if (occurrence && (this.input.effects?.idle(occurrence.id) ?? true)) this.closeOccurrence(key);
  }
  private closeOccurrence(key: string): void {
    const occurrence = this.occurrences.get(key);
    if (!occurrence) return;
    this.input.effects?.close(occurrence.id);
    occurrence.lease?.release();
    this.occurrences.delete(key);
  }
  private async callback<
    M extends "plugin.observe" | "plugin.observe.cancel" | "plugin.view.action",
  >(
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
  async observe(
    params: Omit<PluginHostMethodMap["plugin.observe"]["params"], "occurrenceId">,
    admittedConfig?: PluginHostJson,
  ) {
    if (this.fenced) throw new EffectRefusal("stale-instance");
    if (!this.input.effects || !this.input.captureObservation)
      throw new EffectRefusal("unavailable");
    const lease = this.input.generations?.acquire(
      this.input.instance.generation,
      "callback",
      params.observationId,
    );
    let occurrenceId: string | undefined;
    try {
      const deadline = performance.now() + params.remainingMs;
      const captured = this.input.captureObservation(params, deadline, admittedConfig);
      if (
        captured.instance.instanceId !== this.input.instance.instanceId ||
        captured.instance.generation !== this.input.instance.generation ||
        captured.purpose !== "observation" ||
        captured.deadline > deadline
      )
        throw new EffectRefusal("occurrence-conflict");
      const context = params.event.context;
      const identity =
        context.kind === "operation"
          ? context.scope
          : context.kind === "session"
            ? context
            : undefined;
      occurrenceId = this.input.effects.issue({
        ...captured,
        ...(identity
          ? {
              identity: {
                runtimeId: identity.runtimeId,
                historyId: identity.historyId,
                sessionId: identity.sessionId,
              },
            }
          : {}),
      });
      this.retainOccurrence(params.observationId, occurrenceId, deadline, params.subscriptionId);
      const occurrence = this.occurrences.get(params.observationId);
      if (occurrence) occurrence.event = structuredClone(params.event);
      const capturedId = occurrenceId;
      const invoke = () => this.callback("plugin.observe", { ...params, occurrenceId: capturedId });
      let result: PluginHostMethodMap["plugin.observe"]["result"];
      if (params.event.context.kind !== "operation") result = await invoke();
      else {
        const runId = params.event.context.scope.runId;
        if (params.event.phase === "run.settled" || params.event.phase === "run.stopped")
          this.callbackGuard.settle(runId);
        result = await this.callbackGuard.observer(runId, invoke);
      }
      // The plugin has replied: holding the occurrence's lease to its deadline would stall a generation drain.
      this.closeOccurrence(params.observationId);
      return result;
    } catch (error) {
      if (occurrenceId) this.input.effects.close(occurrenceId);
      this.closeOccurrence(params.observationId);
      throw error;
    } finally {
      lease?.release();
    }
  }
  private cancelObservation(
    observationId: string,
    reason: "overflow" | "revoked" | "disabled" | "deadline" | "disposed",
  ): void {
    this.closeOccurrence(observationId);
    if (!this.failed)
      void this.callback("plugin.observe.cancel", {
        instanceId: this.input.instance.instanceId,
        observationId,
        reason: reason === "overflow" ? "disposed" : reason,
      }).catch((error: unknown) => this.fail(error));
  }
  async viewAction(
    params: Omit<PluginHostMethodMap["plugin.view.action"]["params"], "occurrenceId">,
  ) {
    if (this.fenced) throw new EffectRefusal("stale-instance");
    if (!this.input.effects || !this.input.captureOccurrence)
      throw new EffectRefusal("unavailable");
    const lease = this.input.generations?.acquire(
      this.input.instance.generation,
      "callback",
      params.invocationId,
    );
    let occurrenceId: string | undefined;
    try {
      const deadline = performance.now() + params.remainingMs;
      const captured = this.input.captureOccurrence(params.scope, deadline);
      occurrenceId = this.input.effects.issue({
        ...captured,
        identity: {
          runtimeId: params.scope.runtimeId,
          historyId: params.scope.historyId,
          sessionId: params.scope.sessionId,
        },
        purpose: "client-action",
      });
      this.retainOccurrence(params.invocationId, occurrenceId, deadline);
      const result = await this.callback("plugin.view.action", { ...params, occurrenceId });
      this.closeFinishedOccurrence(params.invocationId);
      return result;
    } catch (error) {
      if (occurrenceId) this.input.effects.close(occurrenceId);
      this.closeOccurrence(params.invocationId);
      throw error;
    } finally {
      lease?.release();
    }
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
  private settle(): void {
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
  private fail(error: unknown): void {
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

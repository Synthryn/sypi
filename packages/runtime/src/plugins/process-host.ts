import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  PluginHostFramer,
  encodePluginHostFrame,
  PLUGIN_HOST_BOOTSTRAP_LIMITS,
  type PluginHostEnvelope,
  type PluginHostInstance,
  type PluginHostGrants,
  type PluginHostMethod,
  type PluginHostLimits,
  type PluginHostRequest,
  type PluginHostHandler,
  type PluginHostJson,
  type PluginHostScope,
} from "../../../protocol/src/plugin-host-contract.ts";
import { type PluginEffectLedger, EffectRefusal, type EffectOccurrenceInput } from "./effects.ts";
import type { ContributionMode } from "../../../protocol/src/plugin-contribution-contract.ts";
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
  readonly contributionMode?: ContributionMode;
  /** Trusted runtime capture; plugin input never supplies permission/configuration snapshots. */
  readonly captureOccurrence?: (scope: PluginHostScope, deadline: number) => EffectOccurrenceInput;
}
export interface PluginInvocationResult {
  readonly status: "completed" | "cancelled" | "failed" | "unknown";
  readonly output?: PluginHostJson;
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
export class ProcessPluginHost {
  private readonly model: PluginHostStateModel;
  private readonly session: OwnedSession;
  private readonly readyGate = deferred<void>();
  readonly ready = this.readyGate.promise;
  private readonly framer = new PluginHostFramer();
  private limits: PluginHostLimits = PLUGIN_HOST_BOOTSTRAP_LIMITS;
  private readonly correlations = new Map<string, PluginHostMethod>();
  private readonly waiters = new Map<string, Deferred<PluginInvocationResult>>();
  private readonly outputs = new Map<string, PluginHostJson>();
  private partial: number[] = [];
  private pendingNormalBytes = 0;
  private readonly occurrences = new Map<string, { id: string; deadline: number }>();
  private timer: ReturnType<typeof setInterval>;
  private lastTraffic = Math.floor(performance.now());
  private stopping: Promise<OwnedCommandResult> | undefined;
  private failed = false;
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
    await mkdir(directory, { recursive: true, mode: 0o700 });
    return new ProcessPluginHost(input, await realpath(directory));
  }
  private readonly input: ProcessPluginHostInput;
  private constructor(input: ProcessPluginHostInput, directory: string) {
    this.input = input;
    this.stateDirectory = directory;
    this.model = new PluginHostStateModel(
      input.ledger,
      input.instance,
      Math.floor(performance.now()),
    );
    try {
      for (const item of input.handlers)
        this.model.registerHandlerModel(item.handler, item.validators);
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
        onStdout: (chunk) => this.receive(chunk),
      });
    } catch (error) {
      this.model.fail(Math.floor(performance.now()));
      this.retire();
      throw error;
    }
    this.completed = this.session.completed;
    void this.session.exited.then(() => this.fail(new Error("plugin exited")));
    void this.completed.then((result) => {
      clearInterval(this.timer);
      this.settle();
      if (result.cleanup.status === "complete" || result.cleanup.status === "not_started") {
        if (!this.failed) this.fail(new Error("plugin exited"));
        this.retire();
      }
      return result;
    });
    this.timer = setInterval(() => {
      try {
        const now = Math.floor(performance.now());
        for (const [invocation, occurrence] of this.occurrences) {
          if (now < occurrence.deadline) continue;
          this.input.effects?.close(occurrence.id);
          this.occurrences.delete(invocation);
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
    }, 50);
  }
  private send(request: PluginHostRequest): void {
    const outgoing = this.model.markSent(request.id, Math.floor(performance.now()));
    this.correlations.set(outgoing.id, outgoing.method);
    this.write(outgoing);
  }
  private write(frame: PluginHostEnvelope, responseMethod?: PluginHostMethod): void {
    const bytes = encodePluginHostFrame(frame, {
      direction: "host-to-plugin",
      limits: this.limits,
      ...this.model.decodeContext,
      ...(this.input.contributionMode ? { contributionMode: this.input.contributionMode } : {}),
      ...(responseMethod ? { responseMethod } : {}),
    });
    const control =
      responseMethod === "host.effect.cancel" ||
      ("method" in frame &&
        ["plugin.cancel", "plugin.ping", "plugin.shutdown"].includes(frame.method));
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
        const [frame] = this.framer.push(raw, {
          direction: "plugin-to-host",
          limits: this.limits,
          ...this.model.decodeContext,
          ...(this.input.contributionMode ? { contributionMode: this.input.contributionMode } : {}),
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
                ? ["host.effects.v1" as const]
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
          if ("method" in frame && frame.method.startsWith("host.effect.")) {
            void this.effectRequest(frame as PluginHostRequest).catch((error: unknown) =>
              this.fail(error),
            );
          } else this.model.receive(raw, now);
          if (!("method" in frame) && frame.id) {
            this.correlations.delete(frame.id);
            if ("result" in frame && "invocationId" in frame.result && "output" in frame.result)
              this.outputs.set(frame.result.invocationId, frame.result.output);
          }
        }
        this.lastTraffic = now;
        this.settle();
      }
    } catch (error) {
      this.fail(error);
    }
  }
  private async effectRequest(request: PluginHostRequest): Promise<void> {
    const control = request.method === "host.effect.cancel";
    const admitted = this.model.admitPeerRequest(request.id, control);
    try {
      if (!admitted) throw new EffectRefusal("limit-exceeded");
      if (
        !("instanceId" in request.params) ||
        request.params.instanceId !== this.input.instance.instanceId
      )
        throw new EffectRefusal("stale-instance");
      const ledger = this.input.effects;
      if (!ledger) throw new EffectRefusal("unavailable");
      let result;
      if (request.method === "host.effect.admit") result = ledger.admit(request.params);
      else if (request.method === "host.effect.execute")
        result = await ledger.execute(request.params);
      else if (request.method === "host.effect.cancel") result = ledger.cancel(request.params);
      else throw new EffectRefusal("unavailable");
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
  invoke(
    invocationId: string,
    scope: PluginHostScope,
    handler: PluginHostHandler,
    input: PluginHostJson,
    remainingMs = 10000,
  ): Promise<PluginInvocationResult> {
    const registered = this.input.handlers.find((item) => item.handler.id === handler.id);
    if (!registered) throw new Error("unknown handler");
    let occurrenceId: string | undefined;
    if (this.model.decodeContext.features.some((feature) => feature !== "host.supervision.v1")) {
      if (!this.input.effects || !this.input.captureOccurrence)
        throw new Error("occurrence issuer unavailable");
      const deadline = performance.now() + remainingMs;
      occurrenceId = this.input.effects.issue(this.input.captureOccurrence(scope, deadline));
      this.occurrences.set(invocationId, { id: occurrenceId, deadline });
    }
    let request: PluginHostRequest;
    try {
      request = this.model.invoke(
        invocationId,
        scope,
        handler,
        input,
        registered.validators,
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
      if (occurrenceId) this.input.effects?.close(occurrenceId);
      this.occurrences.delete(invocationId);
      throw error;
    }
    const waiter = deferred<PluginInvocationResult>();
    this.waiters.set(invocationId, waiter);
    this.send(request);
    return waiter.promise;
  }
  cancel(invocationId: string, scope: PluginHostScope): void {
    const request = this.model.cancel(invocationId, scope, "user", Math.floor(performance.now()));
    const occurrence = this.occurrences.get(invocationId);
    if (occurrence) this.input.effects?.close(occurrence.id);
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
        ...(status === "completed" && output !== undefined ? { output } : {}),
      });
      this.waiters.delete(id);
      this.outputs.delete(id);
    }
  }
  private fail(error: unknown): void {
    if (this.failed) return;
    this.failed = true;
    this.readyGate.reject(error);
    this.model.fail(Math.floor(performance.now()));
    this.input.effects?.closeAll();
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
  /** Drain admitted calls by default; "failed" explicitly cancels, including an existing drain. */
  shutdown(reason: "drained" | "failed" = "drained"): Promise<OwnedCommandResult> {
    if (this.stopping) {
      if (reason === "failed" && !this.failed) this.fail(new Error("plugin shutdown cancelled"));
      return this.stopping;
    }
    this.model.drain(reason, Math.floor(performance.now()));
    this.stopping = (async () => {
      if (reason === "drained") {
        await Promise.all([...this.waiters.values()].map((waiter) => waiter.promise));
        if (this.failed) return this.session.stop();
      } else {
        this.model.fail(Math.floor(performance.now()));
        this.settle();
      }
      this.input.effects?.closeAll();
      const request = this.model.shutdown(reason, Math.floor(performance.now()));
      this.send(request);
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

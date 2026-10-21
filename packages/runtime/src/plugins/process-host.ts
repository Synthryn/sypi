import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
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
  private timer: ReturnType<typeof setInterval>;
  private lastTraffic = Date.now();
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
    this.model = new PluginHostStateModel(input.ledger, input.instance, Date.now());
    for (const item of input.handlers)
      this.model.registerHandlerModel(item.handler, item.validators);
    // Callers may await startup after scheduling other hosts; keep failure observed in the meantime.
    void this.ready.catch(() => {});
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
    this.completed = this.session.completed;
    void this.session.exited.then(() => this.fail(new Error("plugin exited")));
    void this.completed.then((result) => {
      clearInterval(this.timer);
      this.settle();
      if (result.cleanup.status === "complete") {
        this.model.retireModel({
          instanceId: input.instance.instanceId,
          generation: input.instance.generation,
          transportClosed: true,
          handlesClosed: true,
          ownedTreeReconciled: true,
          invocationsReconciled: true,
        });
      }
      return result;
    });
    this.timer = setInterval(() => {
      try {
        const now = Date.now();
        this.model.tick(now);
        if (["draining", "cleanup-incomplete"].includes(this.model.phase) && !this.stopping)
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
    const outgoing = this.model.markSent(request.id, Date.now());
    this.correlations.set(outgoing.id, outgoing.method);
    this.write(outgoing);
  }
  private write(frame: PluginHostEnvelope, responseMethod?: PluginHostMethod): void {
    const bytes = encodePluginHostFrame(frame, {
      direction: "host-to-plugin",
      limits: this.limits,
      ...(responseMethod ? { responseMethod } : {}),
    });
    void this.session.write(bytes).catch((error: unknown) => this.fail(error));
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
          ...(method ? { responseMethod: method } : {}),
        });
        if (!frame) throw new Error("missing plugin frame");
        const now = Date.now();
        if (this.model.phase === "starting") {
          const response = this.model.handshake(
            raw,
            { major: 0, minor: 1, patch: 0 },
            this.input.grants,
            now,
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
          this.model.receive(raw, now);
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
  invoke(
    invocationId: string,
    scope: PluginHostScope,
    handler: PluginHostHandler,
    input: PluginHostJson,
    remainingMs = 10000,
  ): Promise<PluginInvocationResult> {
    const registered = this.input.handlers.find((item) => item.handler.id === handler.id);
    if (!registered) throw new Error("unknown handler");
    const request = this.model.invoke(
      invocationId,
      scope,
      handler,
      input,
      registered.validators,
      remainingMs,
      invocationId,
      Date.now(),
    );
    const waiter = deferred<PluginInvocationResult>();
    this.waiters.set(invocationId, waiter);
    this.send(request);
    return waiter.promise;
  }
  cancel(invocationId: string, scope: PluginHostScope): void {
    const request = this.model.cancel(invocationId, scope, "user", Date.now());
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
    this.model.fail(Date.now());
    this.settle();
    this.stopping ??= this.session.stop();
  }
  shutdown(): Promise<OwnedCommandResult> {
    if (this.stopping) return this.stopping;
    const request = this.model.shutdown("drained", Date.now());
    this.send(request);
    this.stopping = (async () => {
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

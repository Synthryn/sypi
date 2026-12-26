import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteProfilePeer,
} from "../../client/src/remote-profile-peer.ts";
import { privateRuntimeCommandApproval } from "../../client/src/remote-profile-peer/approval-wire.ts";
import { decodeEventEnvelope } from "../../protocol/src/event-decode.ts";
import type {
  EventHistoryIdentity,
  EventProtocolVersion,
  LifecycleEvent,
} from "../../protocol/src/event-contract.ts";
import type { ExecutionIdentity } from "../../protocol/src/handshake-contract.ts";
import { withholdCredentials } from "../../runtime/src/service/credential-handover.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../protocol/src/rpc-envelope.ts";
import { isRecord } from "../../protocol/src/value-guards.ts";

export type { EventHistoryIdentity, EventProtocolVersion, LifecycleEvent, ExecutionIdentity };

/** Why an embedding call failed; branch on `SypiSdkError.code`. */
export type SypiSdkErrorCode =
  /** The runtime process could not be started or never became ready. */
  | "runtime-start-failed"
  /** The local service refused or lost the connection. */
  | "connection-failed"
  /** The runtime answered a request with an error or an unexpected reply. */
  | "protocol-error"
  /** The runtime did not admit the prompt (for example the selection kept changing). */
  | "not-admitted"
  /** A run is already in progress on this session. */
  | "run-in-progress"
  /** No approval with that id is waiting. */
  | "unknown-approval"
  /** The session was disposed while the call was pending, or before it. */
  | "disposed";

export class SypiSdkError extends Error {
  override readonly name = "SypiSdkError";
  readonly code: SypiSdkErrorCode;
  constructor(code: SypiSdkErrorCode, message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.code = code;
  }
}

/** A tool call waiting for the host's answer. */
export type SypiApproval =
  | {
      readonly kind: "file";
      readonly id: string;
      readonly operation: "read" | "edit" | "create" | "replace" | undefined;
      readonly path: string;
    }
  | {
      readonly kind: "command";
      readonly id: string;
      /** The command the model asked to run, as the runtime described it (`executable`, `argv`, `cwd`, ...). */
      readonly action: Readonly<Record<string, unknown>>;
    };

export type SypiRunStatus = "completed" | "failed" | "stopped";

export interface SypiRunResult {
  readonly submissionId: string;
  readonly status: SypiRunStatus;
  /** The assistant's final text when the run produced one. */
  readonly text?: string;
}

export type SypiEvent =
  /** The reply so far; each event carries the whole text, not a delta. */
  | { readonly type: "text"; readonly text: string }
  /** A typed lifecycle event of this run (tool started/finished, approval resolved, ...). */
  | { readonly type: "lifecycle"; readonly event: LifecycleEvent }
  /** Answer it with {@link SypiSession.answerApproval}; the run waits until then. */
  | { readonly type: "approval.requested"; readonly approval: SypiApproval }
  /** Last event of the run; the iterator ends after it. */
  | { readonly type: "terminal"; readonly result: SypiRunResult };

export interface SypiPromptRun {
  readonly submissionId: string;
  /** Events of this run in order; ends after the `terminal` event. Iterate it once. */
  readonly events: AsyncIterable<SypiEvent>;
  /** Settles when the run ends; rejects with {@link SypiSdkError} if the session dies first. */
  readonly result: Promise<SypiRunResult>;
  /** Asks the runtime to stop this run. Safe to call repeatedly or after the run ended. */
  abort(): Promise<void>;
}

export interface SypiSession {
  /** Sends one prompt. Rejects with `run-in-progress` while the previous run is unfinished. */
  prompt(text: string): Promise<SypiPromptRun>;
  /** Answers a waiting approval: `allow` runs the call once, `deny` refuses it. */
  answerApproval(approvalId: string, decision: "allow" | "deny"): Promise<void>;
  /** Stops the current run, if any. Idempotent. */
  abort(): Promise<void>;
  /** Closes the connections and, for a session from {@link startSession}, stops the runtime. Idempotent. */
  dispose(): Promise<void>;
}

export interface SypiEndpoint {
  readonly socketPath: string;
  /** The runtime's `runtime-user.token`. */
  readonly credentialPath: string;
}

export interface StartSessionOptions {
  /** Owner-only state directory; created (mode 0700) if missing. One runtime serves one directory. */
  readonly stateDirectory: string;
  readonly workspaceDirectory: string;
  /** Extra runtime command-line arguments, e.g. `--allow-files src` or `--command-approval always-ask`. */
  readonly runtimeArgs?: readonly string[];
  /** The runtime entry (`main.js`). Defaults to the runtime built next to this package. */
  readonly runtimeEntry?: string | URL;
  /** How long to wait for the runtime to report ready before stopping it. Default 60 000 ms. */
  readonly startTimeoutMs?: number;
  /** How long a stopping runtime gets after SIGTERM before SIGKILL. Default 10 000 ms. */
  readonly stopTimeoutMs?: number;
}

const encoder = new TextEncoder();

function record(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

class Channel<T> implements AsyncIterable<T> {
  readonly #items: T[] = [];
  readonly #waiting: ((result: IteratorResult<T>) => void)[] = [];
  #ended = false;
  push(item: T): void {
    if (this.#ended) return;
    const waiter = this.#waiting.shift();
    if (waiter) waiter({ value: item, done: false });
    else this.#items.push(item);
  }
  end(): void {
    this.#ended = true;
    for (const waiter of this.#waiting.splice(0)) waiter({ value: undefined, done: true });
  }
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const item = this.#items.shift();
        if (item !== undefined) return Promise.resolve({ value: item, done: false });
        if (this.#ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise((accept) => this.#waiting.push(accept));
      },
    };
  }
}

function defaultRuntimeEntry(): URL {
  // dist/packages/plugin-sdk/src/embed.js -> dist/packages/runtime/src/main.js (or .ts in a checkout).
  return new URL(
    `../../runtime/src/main${extname(fileURLToPath(import.meta.url))}`,
    import.meta.url,
  );
}

interface OwnedRuntime {
  readonly endpoint: SypiEndpoint;
  readonly stop: () => Promise<void>;
}

async function launchRuntime(options: StartSessionOptions): Promise<OwnedRuntime> {
  const stateDirectory = resolve(options.stateDirectory);
  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  const entry = fileURLToPath(options.runtimeEntry ?? defaultRuntimeEntry());
  const handover = withholdCredentials(process.env);
  const child: ChildProcess = fork(
    entry,
    [
      "--state-directory",
      stateDirectory,
      "--workspace",
      resolve(options.workspaceDirectory),
      ...(options.runtimeArgs ?? []),
    ],
    {
      stdio: ["pipe", "ignore", "pipe", "ipc"],
      env: handover.env,
      execArgv: entry.endsWith(".ts")
        ? ["--experimental-strip-types", "--disable-warning=ExperimentalWarning"]
        : [],
    },
  );
  handover.send(child.stdin);
  let stderr = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-2048);
  });
  const exited = new Promise<void>((accept) => {
    if (child.exitCode !== null || child.signalCode !== null) accept();
    else child.once("close", () => accept());
  });
  const stop = async (): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), options.stopTimeoutMs ?? 10_000);
      await exited;
      clearTimeout(timer);
    }
    child.disconnect?.();
  };
  let startTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const endpoint = await new Promise<SypiEndpoint>((accept, reject) => {
      startTimer = setTimeout(
        () => reject(new Error("the runtime did not report ready in time")),
        options.startTimeoutMs ?? 60_000,
      );
      child.once("error", reject);
      void exited.then(() =>
        reject(new Error(`the runtime exited before it was ready${stderr ? `: ${stderr}` : ""}`)),
      );
      child.on("message", (message) => {
        const body = record(message);
        if (body?.["kind"] === "runtime-ready") {
          const { socketPath, userCredentialPath } = body;
          if (typeof socketPath === "string" && typeof userCredentialPath === "string")
            accept({ socketPath, credentialPath: userCredentialPath });
          else reject(new Error("the runtime reported an invalid endpoint"));
        } else if (body?.["kind"] === "runtime-failed") {
          reject(new Error(String(body["message"])));
        }
      });
    });
    clearTimeout(startTimer);
    return { endpoint, stop };
  } catch (cause) {
    clearTimeout(startTimer);
    await stop();
    throw new SypiSdkError("runtime-start-failed", "could not start the SyPi runtime", { cause });
  }
}

interface ActiveRun {
  readonly submissionId: string;
  readonly channel: Channel<SypiEvent>;
  readonly resolve: (result: SypiRunResult) => void;
  readonly reject: (error: SypiSdkError) => void;
  identity?: EventHistoryIdentity;
  execution?: ExecutionIdentity;
  stopWanted: boolean;
  stopped?: Promise<void>;
  done: boolean;
}

/**
 * Starts a SyPi runtime for `stateDirectory` as a child process this session owns, and connects to it
 * over the local-service protocol. `dispose()` stops the runtime.
 */
export async function startSession(options: StartSessionOptions): Promise<SypiSession> {
  const runtime = await launchRuntime(options);
  try {
    return await connect(runtime.endpoint, runtime.stop);
  } catch (error) {
    await runtime.stop();
    throw error;
  }
}

/** Connects to a runtime that is already serving; `dispose()` closes only this client. */
export function attachSession(endpoint: SypiEndpoint): Promise<SypiSession> {
  return connect(endpoint, async () => undefined);
}

async function connect(endpoint: SypiEndpoint, release: () => Promise<void>): Promise<SypiSession> {
  const connections: PrivateLocalConnection[] = [];
  const open = async (): Promise<PrivateLocalConnection> => {
    try {
      const connection = await connectPrivateLocalService({
        socketPath: endpoint.socketPath,
        credentialPath: endpoint.credentialPath,
        clientInstanceId: `sdk-${randomUUID()}`,
      });
      connections.push(connection);
      return connection;
    } catch (cause) {
      throw new SypiSdkError("connection-failed", "could not connect to the SyPi runtime", {
        cause,
      });
    }
  };
  const closeAll = () => Promise.allSettled(connections.map((connection) => connection.close()));
  let events: PrivateLocalConnection;
  let control: RemoteProfilePeer;
  try {
    // A submit and the notifications ride one connection; approvals and stops use another.
    events = await open();
    control = createRemoteProfilePeer(await open());
    await control.openWorkspace();
  } catch (cause) {
    await closeAll();
    throw cause instanceof SypiSdkError
      ? cause
      : new SypiSdkError("connection-failed", "could not open the SyPi workspace", { cause });
  }

  let run: ActiveRun | undefined;
  let disposal: Promise<void> | undefined;
  const approvalAnswers = new Map<string, (decision: "allow" | "deny") => Promise<void>>();
  const wire = <T>(work: Promise<T>): Promise<T> =>
    work.catch((cause: unknown) => {
      throw cause instanceof SypiSdkError
        ? cause
        : new SypiSdkError(
            disposal ? "disposed" : "protocol-error",
            cause instanceof Error ? cause.message : "the runtime request failed",
            { cause },
          );
    });

  const announce = (approval: SypiApproval, answer: (d: "allow" | "deny") => Promise<void>) => {
    approvalAnswers.set(approval.id, answer);
    run?.channel.push({ type: "approval.requested", approval });
  };

  const fail = (active: ActiveRun, error: SypiSdkError): void => {
    if (active.done) return;
    active.done = true;
    active.channel.end();
    if (run === active) run = undefined;
    approvalAnswers.clear();
    active.reject(error);
  };

  const finish = (active: ActiveRun, result: SypiRunResult): void => {
    if (active.done) return;
    active.done = true;
    active.channel.push({ type: "terminal", result });
    active.channel.end();
    active.resolve(result);
    if (run === active) run = undefined;
    approvalAnswers.clear();
  };

  const stopRun = (active: ActiveRun): Promise<void> => {
    if (active.done) return Promise.resolve();
    active.stopWanted = true;
    if (active.identity === undefined || active.execution === undefined) return Promise.resolve();
    // One stop request per run, however often abort is called.
    active.stopped ??= wire(
      control.stopSession(active.identity, active.submissionId, active.execution),
    ).catch((error: unknown) => {
      // A run that ended on its own meanwhile is not a failed stop.
      if (!active.done) throw error;
    });
    return active.stopped;
  };

  const stopListening = events.onFrame((frame) => {
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind !== "notification") return;
    const params = record(envelope.params);
    if (envelope.method === "runtime.session.event" && typeof params?.["frame"] === "string") {
      const decoded = decodeEventEnvelope(encoder.encode(params["frame"]));
      const active = run;
      if (!decoded || !active) return;
      const event = decoded.event;
      if (!("submissionId" in event) || event.submissionId !== active.submissionId) return;
      active.identity = decoded.identity;
      if ("execution" in event && event.execution) active.execution = event.execution;
      active.channel.push({ type: "lifecycle", event });
      if (active.stopWanted && active.execution) void stopRun(active).catch(() => undefined);
    } else if (envelope.method === "runtime.session.progress") {
      if (
        run &&
        params?.["submissionId"] === run.submissionId &&
        typeof params["text"] === "string"
      )
        run.channel.push({ type: "text", text: params["text"] });
    } else if (envelope.method === "runtime.session.terminal") {
      const active = run;
      if (!active || params?.["submissionId"] !== active.submissionId) return;
      const status = params["status"];
      finish(active, {
        submissionId: active.submissionId,
        status: status === "completed" || status === "stopped" ? status : "failed",
        ...(typeof params["text"] === "string" ? { text: params["text"] } : {}),
      });
    } else if (envelope.method === "runtime.approval.pending") {
      void control.openWorkspace().then(
        (snapshot) => {
          const pending = snapshot.pendingApproval;
          if (!pending) return undefined;
          return announce(
            {
              kind: "file",
              id: pending.approvalId,
              operation: pending.operation,
              path: pending.path,
            },
            (decision) =>
              control.decideApproval(pending, decision === "allow" ? "allow-once" : "deny"),
          );
        },
        () => undefined,
      );
    } else if (envelope.method === "runtime.command.approval.pending") {
      const pending = privateRuntimeCommandApproval(envelope.params);
      if (!pending) return;
      announce({ kind: "command", id: pending.approvalId, action: pending.action }, (decision) =>
        control.decideCommandApproval(
          {
            approvalId: pending.approvalId,
            callId: pending.callId,
            execution: pending.execution,
            binding: pending.bindings.decision,
          },
          decision === "allow" ? "allow-once" : "deny",
        ),
      );
    }
  });
  const stopOnDisconnect = events.onDisconnect?.(() => {
    if (run && !disposal)
      fail(run, new SypiSdkError("connection-failed", "the SyPi runtime connection was lost"));
  });

  const session: SypiSession = {
    async prompt(text) {
      if (disposal) throw new SypiSdkError("disposed", "the session is disposed");
      if (run) throw new SypiSdkError("run-in-progress", "a run is already in progress");
      const submissionId = randomUUID();
      let resolveRun!: ActiveRun["resolve"];
      let rejectRun!: ActiveRun["reject"];
      const result = new Promise<SypiRunResult>((accept, reject) => {
        resolveRun = accept;
        rejectRun = reject;
      });
      void result.catch(() => undefined);
      const active: ActiveRun = {
        submissionId,
        channel: new Channel(),
        resolve: resolveRun,
        reject: rejectRun,
        stopWanted: false,
        done: false,
      };
      run = active;
      const refuse = (code: SypiSdkErrorCode, message: string): never => {
        const error = new SypiSdkError(code, message);
        fail(active, error);
        throw error;
      };
      try {
        let admitted = false;
        for (let attempt = 0; attempt < 2 && !admitted; attempt++) {
          const snapshot = await wire(control.openWorkspace());
          const reply = parseRpcEnvelope(
            await wire(
              events.sendFrame(
                encodeRpcRequest("client.session.submit", `sdk-${randomUUID()}`, {
                  sequenceId: submissionId,
                  payload: { text },
                  selectionRevision: snapshot.runtime.selectionRevision,
                }),
              ),
            ),
          );
          if (reply.kind !== "response")
            return refuse("protocol-error", "no reply from the runtime");
          if ("error" in reply) return refuse("protocol-error", reply.error.message);
          const status = record(reply.result)?.["status"];
          if (status === "admitted") admitted = true;
          else if (status !== "conflict")
            return refuse(
              "not-admitted",
              `the runtime did not admit the prompt (${String(status)})`,
            );
        }
        if (!admitted) return refuse("not-admitted", "the runtime selection kept changing");
      } catch (error) {
        fail(
          active,
          error instanceof SypiSdkError
            ? error
            : new SypiSdkError("protocol-error", "the prompt failed", {
                cause: error,
              }),
        );
        throw error;
      }
      return {
        submissionId,
        events: active.channel,
        result,
        abort: () => stopRun(active),
      };
    },
    async answerApproval(approvalId, decision) {
      if (disposal) throw new SypiSdkError("disposed", "the session is disposed");
      const answer = approvalAnswers.get(approvalId);
      if (!answer)
        throw new SypiSdkError("unknown-approval", `no approval ${approvalId} is waiting`);
      approvalAnswers.delete(approvalId);
      await wire(answer(decision));
    },
    abort: () => (run ? stopRun(run) : Promise.resolve()),
    dispose() {
      disposal ??= (async () => {
        stopListening();
        stopOnDisconnect?.();
        if (run) fail(run, new SypiSdkError("disposed", "the session was disposed"));
        await closeAll();
        await release();
      })();
      return disposal;
    },
  };
  return session;
}

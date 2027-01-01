import { createHash, randomBytes, randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createConnection, type Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { isRecord } from "../../protocol/src/value-guards.ts";
import { MAX_CONTROL_FRAME_BYTES } from "../../protocol/src/session-contract.ts";
import { accessProblem, requireAccessChecks } from "../../protocol/src/private-access.ts";
import {
  CHALLENGE_METHOD,
  endpointAddress,
  isEndpointEntry,
  serverProof,
  usesNamedPipes,
} from "../../protocol/src/private-endpoint.ts";
import { encodeRpcRequest, parseRpcEnvelope, type RpcId } from "../../protocol/src/rpc-envelope.ts";
import { progressDecoder } from "../../protocol/src/progress-delta.ts";
import {
  CREDENTIAL_REFUSED,
  createPrivateStreamReader,
  NAMES_SESSION,
  PRIVATE_PROTOCOL_VERSION,
} from "../../protocol/src/private-stream.ts";
import { LastingFailure } from "./lasting-failure.ts";
import { readCredential } from "./private-credential.ts";
import { SignInRefused } from "./sign-in-refused.ts";

const AUTH_METHOD = "runtime.private.authenticate";
const AUTH_ID = "private-auth";
const CHALLENGE_ID = "private-challenge";
const MAX_WRITABLE_BYTES = MAX_CONTROL_FRAME_BYTES;
const MAX_PENDING_REQUESTS = 64;
/** A starting runtime listens a moment before it makes its socket owner-only. */
const OWNER_ONLY_WAIT_MS = 2_000;
const OWNER_ONLY_POLL_MS = 50;

function disconnected(reason?: string): Error {
  return new Error(`private runtime connection closed${reason ? ` (${reason})` : ""}`);
}

export interface PrivateLocalConnection {
  /** What the runtime said it does beyond the protocol; an older one says nothing. */
  readonly features?: readonly string[];
  sendFrame(frame: Uint8Array): Promise<Uint8Array>;
  onFrame(listener: (frame: Uint8Array) => void): () => void;
  onDisconnect?(this: void, listener: () => void): () => void;
  /** Terminal close, intentional or unexpected; onDisconnect remains unexpected-only. */
  onClose?(this: void, listener: () => void): () => void;
  close(): Promise<void>;
}

interface PendingResponse {
  resolve(frame: Uint8Array): void;
  reject(error: Error): void;
}

function writeBounded(socket: Socket, frame: Uint8Array): boolean {
  try {
    parseRpcEnvelope(frame);
  } catch {
    socket.destroy();
    return false;
  }
  if (
    frame.byteLength > MAX_WRITABLE_BYTES ||
    socket.writableLength + frame.byteLength > MAX_WRITABLE_BYTES
  ) {
    socket.destroy();
    return false;
  }
  if (socket.destroyed || !socket.writable) return false;
  socket.write(Buffer.from(frame), (error) => {
    if (error) socket.destroy();
  });
  return true;
}

function exactAuthResponse(frame: Uint8Array): boolean {
  const response = parseRpcEnvelope(frame);
  return (
    response.kind === "response" &&
    response.id === AUTH_ID &&
    "result" in response &&
    response.result !== null &&
    typeof response.result === "object" &&
    !Array.isArray(response.result) &&
    Reflect.get(response.result, "authenticated") === true
  );
}

/** Whether a pipe's listener proved it holds the credential this client is about to send. */
function provesCredential(frame: Uint8Array, expected: string): boolean {
  const response = parseRpcEnvelope(frame);
  if (response.kind !== "response" || response.id !== CHALLENGE_ID || !("result" in response))
    return false;
  const proofs = isRecord(response.result) ? response.result["proofs"] : undefined;
  return Array.isArray(proofs) && proofs.includes(expected);
}

const shown = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

function featuresOf(frame: Uint8Array): readonly string[] {
  const response = parseRpcEnvelope(frame);
  const result = "result" in response && isRecord(response.result) ? response.result : {};
  const { features } = result;
  return Array.isArray(features) ? features.filter((item) => typeof item === "string") : [];
}

/** A runtime from before versions were sent speaks the first one. */
function versionMismatch(frame: Uint8Array): Error | undefined {
  const response = parseRpcEnvelope(frame);
  if (response.kind !== "response" || !("result" in response)) return undefined;
  const result = isRecord(response.result) ? response.result : {};
  const theirs = result["protocol"] ?? 1;
  return theirs === PRIVATE_PROTOCOL_VERSION
    ? undefined
    : new LastingFailure(
        `the running SyPi runtime speaks protocol ${shown(theirs)} (build ${shown(result["build"])}) and this SyPi speaks protocol ${PRIVATE_PROTOCOL_VERSION}; quit every SyPi window and start it again`,
      );
}

function settlePending(
  pending: Map<RpcId, PendingResponse>,
  id: RpcId,
  frame: Uint8Array,
): boolean {
  const response = parseRpcEnvelope(frame);
  if (response.kind !== "response" || response.id !== id) return false;
  const pendingResponse = pending.get(id);
  if (!pendingResponse) return false;
  pending.delete(id);
  pendingResponse.resolve(frame);
  return true;
}

/** The endpoint and what is wrong with its access, once its runtime has had the time to make it owner-only. */
async function lookAtEndpoint(socketPath: string, signal?: AbortSignal) {
  const deadline = performance.now() + OWNER_ONLY_WAIT_MS;
  for (;;) {
    const endpoint = await lstat(socketPath).catch(() => undefined);
    const problem = endpoint && accessProblem(socketPath, endpoint);
    if (problem !== "open-to-others" || performance.now() >= deadline) return { endpoint, problem };
    await sleep(OWNER_ONLY_POLL_MS, undefined, { signal });
  }
}

export async function connectPrivateLocalService(input: {
  readonly socketPath: string;
  readonly credentialPath: string;
  /** Reuse this key when reconnecting an existing client instance. */
  readonly clientInstanceId?: string;
  /** Signs in as 0.1.0-alpha.1 does, which refuses any field it does not know. */
  readonly plainSignIn?: boolean;
  /** Gives the connection up, as `close` does, also once it stands. */
  readonly signal?: AbortSignal | undefined;
}): Promise<PrivateLocalConnection> {
  const { signal } = input;
  signal?.throwIfAborted();
  // Refuses at once where nothing can be checked, instead of waiting for a credential.
  requireAccessChecks();
  const credential = await readCredential(input.credentialPath, signal);
  if (resolve(dirname(input.socketPath)) !== resolve(dirname(input.credentialPath))) {
    throw new Error("private runtime socket and credential must share the trusted state directory");
  }
  const { endpoint, problem } = await lookAtEndpoint(input.socketPath, signal);
  if (problem === "another-user")
    throw new LastingFailure("private runtime endpoint belongs to another user");
  const address =
    endpoint && isEndpointEntry(endpoint) && problem === undefined
      ? await endpointAddress(input.socketPath)
      : undefined;
  if (address === undefined) {
    throw new Error("private runtime endpoint is unavailable or insecure");
  }
  const socket = createConnection({ path: address });
  await new Promise<void>((resolveConnect, rejectConnect) => {
    const onError = (error: Error) => rejectConnect(error);
    socket.once("error", onError);
    socket.once("connect", () => {
      socket.removeListener("error", onError);
      resolveConnect();
    });
  }).catch((cause: unknown) => {
    socket.destroy();
    throw new Error("could not connect to the private runtime endpoint", { cause });
  });

  const pending = new Map<RpcId, PendingResponse>();
  const listeners = new Set<(frame: Uint8Array) => void>();
  const disconnectListeners = new Set<() => void>();
  const closeListeners = new Set<() => void>();
  const progress = progressDecoder();
  let authenticated = false;
  let answered = false;
  /** Set until a pipe's listener has proved itself; the credential is sent only after. */
  let awaitedProof: string | undefined;
  const authenticate = () =>
    writeBounded(
      socket,
      encodeRpcRequest(AUTH_METHOD, AUTH_ID, {
        token: credential,
        clientInstanceId: input.clientInstanceId ?? randomUUID(),
        ...(input.plainSignIn === true ? {} : { progressDeltas: true, [NAMES_SESSION]: true }),
      }),
    );
  let closed = false;
  let disconnectError: Error | undefined;
  let mismatch: Error | undefined;
  let features: readonly string[] = [];
  /** Why the runtime said it was closing this connection. */
  let closingReason: string | undefined;
  let authResolve!: () => void;
  let authReject!: (error: Error) => void;
  const authReady = new Promise<void>((resolveAuth, rejectAuth) => {
    authResolve = resolveAuth;
    authReject = rejectAuth;
  });
  const terminate = (error: Error, notifyDisconnect: boolean) => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", giveUp);
    if (notifyDisconnect) disconnectError = error;
    authReject(error);
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    listeners.clear();
    const observers = [...closeListeners, ...(notifyDisconnect ? disconnectListeners : [])];
    closeListeners.clear();
    disconnectListeners.clear();
    socket.destroy();
    for (const listener of observers) {
      try {
        listener();
      } catch {
        // A lifecycle observer cannot change the transport's terminal state.
      }
    }
  };

  // Meant, so nobody is told that the connection was lost.
  const giveUp = (): void => terminate(disconnected("given up"), false);
  signal?.addEventListener("abort", giveUp);
  if (signal?.aborted === true) giveUp();

  const reader = createPrivateStreamReader((frame) => {
    const envelope = parseRpcEnvelope(frame);
    if (awaitedProof !== undefined) {
      if (!provesCredential(frame, awaitedProof)) throw disconnected();
      awaitedProof = undefined;
      if (!authenticate()) throw disconnected();
      return;
    }
    if (envelope.kind === "notification" && envelope.method === "runtime.connection.closing") {
      const reason = isRecord(envelope.params) ? envelope.params["reason"] : undefined;
      closingReason = typeof reason === "string" ? reason : undefined;
      return;
    }
    if (!authenticated) {
      answered = true;
      if (!exactAuthResponse(frame)) throw new Error("private runtime authentication failed");
      mismatch = versionMismatch(frame);
      if (mismatch) throw mismatch;
      features = featuresOf(frame);
      authenticated = true;
      authResolve();
      return;
    }
    if (envelope.kind === "response") {
      if (!settlePending(pending, envelope.id, frame)) {
        throw new Error("private runtime returned an unknown response");
      }
      return;
    }
    if (envelope.kind !== "notification")
      throw new Error("private runtime sent an unsupported RPC message");
    const whole = progress.decode(frame);
    if (whole === undefined) return;
    for (const listener of listeners) {
      try {
        listener(whole);
      } catch {
        throw new Error("private runtime notification listener failed");
      }
    }
  });

  socket.on("data", (chunk) => {
    socket.pause();
    void reader.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk).then(
      () => (!closed && !socket.destroyed ? socket.resume() : undefined),
      () => terminate(new Error("private runtime sent an invalid frame"), true),
    );
  });
  socket.once("end", () => {
    void reader.finish().then(
      () => terminate(disconnected(closingReason), true),
      () => terminate(new Error("private runtime ended with a partial frame"), true),
    );
  });
  socket.once("close", () => {
    void reader.finish().catch(() => undefined);
    terminate(disconnected(closingReason), true);
  });
  socket.on("error", () => terminate(disconnected(closingReason), true));

  let sent: boolean;
  if (usesNamedPipes()) {
    const nonce = randomBytes(32).toString("base64url");
    awaitedProof = serverProof(credential, address, nonce);
    sent = writeBounded(socket, encodeRpcRequest(CHALLENGE_METHOD, CHALLENGE_ID, { nonce }));
  } else sent = authenticate();
  if (!sent) terminate(disconnected(closingReason), true);
  try {
    await authReady;
  } catch {
    socket.destroy();
    signal?.throwIfAborted();
    if (mismatch) throw mismatch;
    if (awaitedProof !== undefined)
      throw new Error("private runtime endpoint did not prove it is your runtime");
    if (answered) throw new Error("private runtime authentication failed");
    throw new SignInRefused(
      closingReason === CREDENTIAL_REFUSED
        ? createHash("sha256").update(credential).digest("base64url")
        : undefined,
    );
  }
  if (closed) throw disconnected();

  let closePromise: Promise<void> | undefined;
  return {
    features,
    sendFrame(frame: Uint8Array): Promise<Uint8Array> {
      if (closed) return Promise.reject(disconnected());
      let id: RpcId;
      try {
        const call = parseRpcEnvelope(frame);
        if (call.kind !== "request") throw new Error("private local client accepts requests only");
        id = call.id;
      } catch {
        return Promise.reject(new Error("private local client accepts valid RPC requests only"));
      }
      if (pending.has(id))
        return Promise.reject(new Error("private RPC request ID is already pending"));
      if (pending.size >= MAX_PENDING_REQUESTS) {
        return Promise.reject(new Error("private RPC request limit reached"));
      }
      return new Promise<Uint8Array>((resolveResponse, rejectResponse) => {
        pending.set(id, { resolve: resolveResponse, reject: rejectResponse });
        if (!writeBounded(socket, frame)) terminate(disconnected(closingReason), true);
      });
    },
    onFrame(listener): () => void {
      if (closed) throw disconnected();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onDisconnect(listener): () => void {
      if (disconnectError) {
        try {
          listener();
        } catch {
          // A lifecycle observer cannot change the transport's terminal state.
        }
        return () => {};
      }
      if (closed) return () => {};
      disconnectListeners.add(listener);
      return () => disconnectListeners.delete(listener);
    },
    onClose(listener): () => void {
      if (closed) {
        try {
          listener();
        } catch {
          /* Terminal observers cannot reopen the transport. */
        }
        return () => {};
      }
      closeListeners.add(listener);
      return () => {
        closeListeners.delete(listener);
      };
    },
    close(): Promise<void> {
      closePromise ??= socket.closed
        ? Promise.resolve()
        : new Promise((resolveClose) => {
            socket.once("close", resolveClose);
            terminate(disconnected(), false);
          });
      return closePromise;
    },
  };
}

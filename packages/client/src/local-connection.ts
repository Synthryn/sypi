import { randomBytes, randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createConnection, type Socket } from "node:net";
import { isRecord } from "../../protocol/src/value-guards.ts";
import { MAX_CONTROL_FRAME_BYTES } from "../../protocol/src/session-contract.ts";
import {
  accessProblem,
  accessRule,
  requireAccessChecks,
} from "../../protocol/src/private-access.ts";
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
  createPrivateStreamReader,
  NAMES_SESSION,
  PRIVATE_PROTOCOL_VERSION,
} from "../../protocol/src/private-stream.ts";
import { SignInRefused } from "./sign-in-refused.ts";

const AUTH_METHOD = "runtime.private.authenticate";
const AUTH_ID = "private-auth";
const CHALLENGE_ID = "private-challenge";
const MAX_WRITABLE_BYTES = MAX_CONTROL_FRAME_BYTES;
const MAX_PENDING_REQUESTS = 64;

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

const CREDENTIAL_BYTES = 44;
/** A starting runtime may not have finished writing its credential. */
const CREDENTIAL_WAIT_MS = 2_000;
const CREDENTIAL_POLL_MS = 50;

const refused = (problem: string): Error => new Error(`private runtime credential ${problem}`);

/** The token, or why it is not there yet; anything that waiting cannot cure throws. */
async function readCredentialOnce(
  path: string,
): Promise<{ readonly token: string } | { readonly missing: string }> {
  try {
    const directory = await lstat(dirname(path));
    if (!directory.isDirectory()) throw refused("directory is not a directory");
    const folder = accessProblem(dirname(path), directory, 0o700);
    if (folder === "another-user") throw refused("directory belongs to another user");
    if (folder !== undefined) throw refused(`directory is not owner-only (${accessRule("0700")})`);
    const info = await lstat(path);
    if (!info.isFile()) throw refused("is not a regular file");
    const file = accessProblem(path, info, 0o400);
    if (file === "another-user") throw refused("belongs to another user");
    if (file === "open-to-others") throw refused("is open to other users");
    if (file === "owner-lacks-access") throw refused("is not readable by its owner");
    if (info.size < CREDENTIAL_BYTES) return { missing: "is incomplete" };
    const contents = await readFile(path, "utf8");
    if (!/^[A-Za-z0-9_-]{43}\n$/u.test(contents)) throw refused("is malformed");
    return { token: contents.slice(0, -1) };
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      if (error.code === "ENOENT") return { missing: "is missing" };
      throw refused(`could not be read (${String(error.code)})`);
    }
    throw error;
  }
}

async function readCredential(path: string): Promise<string> {
  const deadline = performance.now() + CREDENTIAL_WAIT_MS;
  for (;;) {
    const read = await readCredentialOnce(path);
    if ("token" in read) return read.token;
    if (performance.now() >= deadline) throw refused(read.missing);
    await sleep(CREDENTIAL_POLL_MS);
  }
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
    : new Error(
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

export async function connectPrivateLocalService(input: {
  readonly socketPath: string;
  readonly credentialPath: string;
  /** Reuse this key when reconnecting an existing client instance. */
  readonly clientInstanceId?: string;
  /** Signs in as 0.1.0-alpha.1 does, which refuses any field it does not know. */
  readonly plainSignIn?: boolean;
}): Promise<PrivateLocalConnection> {
  // Refuses at once where nothing can be checked, instead of waiting for a credential.
  requireAccessChecks();
  const credential = await readCredential(input.credentialPath);
  if (resolve(dirname(input.socketPath)) !== resolve(dirname(input.credentialPath))) {
    throw new Error("private runtime socket and credential must share the trusted state directory");
  }
  const endpoint = await lstat(input.socketPath).catch(() => undefined);
  const address =
    endpoint && isEndpointEntry(endpoint) && accessProblem(input.socketPath, endpoint) === undefined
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

  const reader = createPrivateStreamReader((frame) => {
    const envelope = parseRpcEnvelope(frame);
    if (awaitedProof !== undefined) {
      if (!provesCredential(frame, awaitedProof)) throw disconnected();
      awaitedProof = undefined;
      if (!authenticate()) throw disconnected();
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
    if (envelope.method === "runtime.connection.closing") {
      const reason = isRecord(envelope.params) ? envelope.params["reason"] : undefined;
      closingReason = typeof reason === "string" ? reason : undefined;
      return;
    }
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
    if (mismatch) throw mismatch;
    if (awaitedProof !== undefined)
      throw new Error("private runtime endpoint did not prove it is your runtime");
    throw answered ? new Error("private runtime authentication failed") : new SignInRefused();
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

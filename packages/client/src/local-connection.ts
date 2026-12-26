import { randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createConnection, type Socket } from "node:net";
import { isRecord } from "../../protocol/src/value-guards.ts";
import { MAX_CONTROL_FRAME_BYTES } from "../../protocol/src/session-contract.ts";
import { encodeRpcRequest, parseRpcEnvelope, type RpcId } from "../../protocol/src/rpc-envelope.ts";
import {
  createPrivateStreamReader,
  PRIVATE_PROTOCOL_VERSION,
} from "../../protocol/src/private-stream.ts";

const AUTH_METHOD = "runtime.private.authenticate";
const AUTH_ID = "private-auth";
const MAX_WRITABLE_BYTES = MAX_CONTROL_FRAME_BYTES;
const MAX_PENDING_REQUESTS = 64;

function disconnected(reason?: string): Error {
  return new Error(`private runtime connection closed${reason ? ` (${reason})` : ""}`);
}

export interface PrivateLocalConnection {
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

function userId(): number {
  if (process.platform === "win32" || process.getuid === undefined) {
    throw new Error("private local transport requires POSIX user ownership");
  }
  return process.getuid();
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
    if (directory.uid !== userId()) throw refused("directory belongs to another user");
    if ((directory.mode & 0o777) !== 0o700) throw refused("directory is not owner-only (0700)");
    const info = await lstat(path);
    if (!info.isFile()) throw refused("is not a regular file");
    if (info.uid !== userId()) throw refused("belongs to another user");
    if ((info.mode & 0o077) !== 0) throw refused("is open to other users");
    if ((info.mode & 0o400) === 0) throw refused("is not readable by its owner");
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

const shown = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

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
}): Promise<PrivateLocalConnection> {
  if (process.platform === "win32") {
    throw new Error("private local transport requires POSIX Unix sockets");
  }
  const credential = await readCredential(input.credentialPath);
  if (resolve(dirname(input.socketPath)) !== resolve(dirname(input.credentialPath))) {
    throw new Error("private runtime socket and credential must share the trusted state directory");
  }
  const endpoint = await lstat(input.socketPath).catch(() => undefined);
  if (!endpoint?.isSocket() || endpoint.uid !== userId() || (endpoint.mode & 0o077) !== 0) {
    throw new Error("private runtime endpoint is unavailable or insecure");
  }
  const socket = createConnection({ path: input.socketPath });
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
  let authenticated = false;
  let closed = false;
  let disconnectError: Error | undefined;
  let mismatch: Error | undefined;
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
    if (!authenticated) {
      if (!exactAuthResponse(frame)) throw new Error("private runtime authentication failed");
      mismatch = versionMismatch(frame);
      if (mismatch) throw mismatch;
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
    for (const listener of listeners) {
      try {
        listener(frame);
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

  const auth = encodeRpcRequest(AUTH_METHOD, AUTH_ID, {
    token: credential,
    clientInstanceId: input.clientInstanceId ?? randomUUID(),
  });
  if (!writeBounded(socket, auth)) terminate(disconnected(closingReason), true);
  try {
    await authReady;
  } catch {
    socket.destroy();
    throw mismatch ?? new Error("private runtime authentication failed");
  }
  if (closed) throw disconnected();

  let closePromise: Promise<void> | undefined;
  return {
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

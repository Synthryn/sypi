import { once } from "node:events";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { constants, lstatSync, unlinkSync } from "node:fs";
import { chmod, lstat, open, readFile, realpath, unlink } from "node:fs/promises";
import { createServer, type Server, type Socket, createConnection } from "node:net";
import { resolve } from "node:path";
import { promisify } from "node:util";
import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlObject,
} from "../../../protocol/src/session-contract.ts";
import {
  encodeRpcNotification,
  encodeRpcResponse,
  parseRpcEnvelope,
  type RpcCallEnvelope,
  type RpcId,
} from "../../../protocol/src/rpc-envelope.ts";
import { progressEncoder } from "../../../protocol/src/progress-delta.ts";
import { accessProblem, requireAccessChecks } from "../../../protocol/src/private-access.ts";
import {
  CHALLENGE_METHOD,
  isEndpointEntry,
  newPipeName,
  serverProof,
  usesNamedPipes,
} from "../../../protocol/src/private-endpoint.ts";
import {
  createPrivateStreamReader,
  NAMES_SESSION,
  PICKS_ORDINARY,
  PRIVATE_PROTOCOL_VERSION,
  CREDENTIAL_REFUSED,
} from "../../../protocol/src/private-stream.ts";
import {
  acquirePrivateFileLock,
  PrivateFileBusyError,
  type PrivateFileLease,
  stateInsideWorkspace,
  writePrivateJsonAtomic,
} from "../storage/private-files.ts";
import { buildStamp, clearRuntimeWorkspace, recordRuntimeWorkspace } from "./runtime-workspace.ts";

const AUTH_METHOD = "runtime.private.authenticate";
const SOCKET_NAME = "runtime.sock";
const TOKEN_NAMES = {
  user: "runtime-user.token",
  model: "runtime-model.token",
  plugin: "runtime-plugin.token",
} as const;
const MAX_WRITABLE_BYTES = MAX_CONTROL_FRAME_BYTES;
const RESPONSE_DRAIN_TIMEOUT_MS = 30_000;
const MAX_PENDING_INPUT_BYTES = MAX_CONTROL_FRAME_BYTES;
// Joins tiny reads early so a trickling peer holds one buffer, not one object per read.
const MAX_QUEUED_INPUT_CHUNKS = 64;
const AUTH_DEADLINE_MS = 5_000;
const MAX_UNAUTHENTICATED = 64;
/** Past this backlog only the newest progress frame of each submission is kept. */
const PROGRESS_HOLD_BYTES = 64 * 1024;
/** How long a closing peer may take to read the reason before it is cut off. */
const CLOSE_NOTICE_MS = 1_000;

const OWNER_CONFLICT =
  "private runtime credentials already exist; inspect the current owner before retrying";

export type PrivateLocalPrincipal = keyof typeof TOKEN_NAMES;

export type PrivateLocalDispatcher = (
  frame: Uint8Array,
  principal: PrivateLocalPrincipal,
  sendFrame: (frame: Uint8Array) => boolean,
  connectionId: string,
) => Promise<Uint8Array | undefined>;

export interface PrivateLocalService {
  readonly socketPath: string;
  /** Trusted host paths only; never send these to clients, models, or workspace data. */
  readonly credentialPaths: Readonly<Record<PrivateLocalPrincipal, string>>;
  waitForActiveDispatches(method?: string): Promise<void>;
  close(): Promise<void>;
}

interface OwnedCredential {
  readonly path: string;
  readonly token: string;
  readonly principal: PrivateLocalPrincipal;
  readonly device: number;
  readonly inode: number;
}

async function resolveDirectories(stateDirectory: string, workspaceDirectory: string) {
  requireAccessChecks(); // refuse an unsupported system before touching the disk
  const canonicalWorkspace = await realpath(resolve(workspaceDirectory));
  const workspaceInfo = await lstat(canonicalWorkspace);
  if (!workspaceInfo.isDirectory()) throw new Error("model workspace must be a directory");

  const statePath = await realpath(resolve(stateDirectory));
  const stateInfo = await lstat(statePath);
  if (!stateInfo.isDirectory() || accessProblem(statePath, stateInfo, 0o700) !== undefined) {
    throw new Error("private runtime state directory must be user-owned and owner-only");
  }
  const refusal = stateInsideWorkspace(statePath, canonicalWorkspace);
  if (refusal !== undefined) throw new Error(refusal);
  return { statePath, canonicalWorkspace };
}

async function createCredential(
  path: string,
  principal: PrivateLocalPrincipal,
): Promise<OwnedCredential> {
  const token = randomBytes(32).toString("base64url");
  let handle;
  try {
    handle = await open(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  } catch (error) {
    if (isNodeError(error) && error.code === "EEXIST") {
      throw new Error(OWNER_CONFLICT, { cause: error });
    }
    throw new Error("could not create private runtime credentials", { cause: error });
  }
  try {
    await handle.writeFile(`${token}\n`, "utf8");
    const info = await handle.stat();
    if (!info.isFile() || accessProblem(path, info, 0o600) !== undefined) {
      throw new Error("private runtime credential permissions are not owner-only");
    }
    return { path, token, principal, device: info.dev, inode: info.ino };
  } catch (error) {
    const info = await handle.stat().catch(() => undefined);
    if (info?.isFile()) await unlinkIfSameInode(path, info.dev, info.ino);
    throw error;
  } finally {
    await handle.close();
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

async function unlinkIfSameInode(path: string, device: number, inode: number): Promise<void> {
  try {
    const info = await lstat(path);
    if (info.dev === device && info.ino === inode) await unlink(path);
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") throw error;
  }
}

async function unlinkOwnedSocket(path: string, device: number, inode: number): Promise<void> {
  try {
    const info = await lstat(path);
    if (isEndpointEntry(info) && info.dev === device && info.ino === inode) await unlink(path);
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") throw error;
  }
}

function listening(socketPath: string): Promise<boolean> {
  return new Promise((accept) => {
    const probe = createConnection(socketPath)
      .once("connect", () => {
        probe.destroy();
        accept(true);
      })
      .once("error", () => accept(false));
  });
}

function reclaimCrashedEndpoint(
  socketPath: string,
  credentialPaths: Readonly<Record<PrivateLocalPrincipal, string>>,
): void {
  // Only the holder of the lifetime lease calls this, so no live runtime owns these files.
  const entries = [socketPath, ...Object.values(credentialPaths)].flatMap((path, index) => {
    try {
      const info = lstatSync(path);
      if (
        !(index === 0 ? isEndpointEntry(info) : info.isFile()) ||
        (info.isFile() && info.nlink !== 1) ||
        accessProblem(path, info, 0o600) !== undefined ||
        (info.mode & 0o100) !== 0
      )
        throw new Error(OWNER_CONFLICT);
      return [{ path, info }];
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return [];
      throw error;
    }
  });
  for (const { path, info } of entries) {
    const current = lstatSync(path);
    if (current.dev !== info.dev || current.ino !== info.ino) throw new Error(OWNER_CONFLICT);
  }
  for (const { path } of entries) unlinkSync(path);
}

async function removeCredential(credential: OwnedCredential): Promise<void> {
  try {
    const [info, contents] = await Promise.all([
      lstat(credential.path),
      readFile(credential.path, "utf8"),
    ]);
    if (
      info.isFile() &&
      info.dev === credential.device &&
      info.ino === credential.inode &&
      contents === `${credential.token}\n`
    ) {
      await unlink(credential.path);
    }
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") throw error;
  }
}

function challengeNonce(call: RpcCallEnvelope): string | undefined {
  if (call.kind !== "request" || call.method !== CHALLENGE_METHOD) return undefined;
  const nonce =
    call.params !== undefined && "nonce" in call.params ? call.params["nonce"] : undefined;
  return typeof nonce === "string" && /^[A-Za-z0-9_-]{43}$/u.test(nonce) ? nonce : undefined;
}

function exactTokenParameter(call: RpcCallEnvelope): string | undefined {
  if (call.kind !== "request" || call.method !== AUTH_METHOD) return undefined;
  const params = call.params;
  if (
    params === undefined ||
    Array.isArray(params) ||
    params === null ||
    typeof params !== "object"
  ) {
    return undefined;
  }
  // Other parameters are ignored, so a newer client can say more about itself.
  const clientInstanceId = Reflect.get(params, "clientInstanceId");
  if (
    typeof clientInstanceId !== "string" ||
    clientInstanceId.length === 0 ||
    clientInstanceId.length > 256 ||
    clientInstanceId.includes("\0")
  )
    return undefined;
  const token = Reflect.get(params, "token");
  return typeof token === "string" ? token : undefined;
}

function sameToken(offered: string, expected: string): boolean {
  if (offered.length !== expected.length) return false;
  const left = Buffer.from(offered, "utf8");
  const right = Buffer.from(expected, "utf8");
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}

function isMatchingResponse(frame: Uint8Array, id: RpcId): boolean {
  const response = parseRpcEnvelope(frame);
  return response.kind === "response" && response.id === id;
}

/** Say why, then close: a peer that does not read is still cut off. */
function closeWith(socket: Socket, frame: Uint8Array): void {
  if (socket.destroyed || !socket.writable) return;
  const timer = setTimeout(() => socket.destroy(), CLOSE_NOTICE_MS);
  timer.unref();
  socket.once("close", () => clearTimeout(timer));
  socket.end(Buffer.from(frame), () => socket.destroy());
}

function refuse(socket: Socket, code: -32700 | -32600, message: string): void {
  closeWith(socket, encodeRpcResponse(null, { error: { code, message } }));
}

function write(socket: Socket, frame: Uint8Array): void {
  socket.write(Buffer.from(frame), (error) => {
    if (error) socket.destroy();
  });
}

/** Bytes of progress still queued on each socket; results do not compete with them for room. */
const queuedProgress = new WeakMap<Socket, number>();

/** Whether a result may still join what a peer has not read, progress aside. */
const fits = (socket: Socket, frame: Uint8Array): boolean =>
  socket.writableLength - (queuedProgress.get(socket) ?? 0) + frame.byteLength <=
  MAX_WRITABLE_BYTES;

/** Writes a progress frame if it is within `room`, as a delta where the peer takes them. */
function writeProgress(socket: Socket, frame: Uint8Array, room: number): boolean {
  const envelope = parseRpcEnvelope(frame);
  const delta =
    envelope.kind === "notification" && envelope.params !== undefined
      ? deltaPeers.get(socket)?.encode(envelope.params as ControlObject)
      : undefined;
  const bytes = delta?.frame ?? frame;
  const size = bytes.byteLength;
  if (size > room) return false;
  queuedProgress.set(socket, (queuedProgress.get(socket) ?? 0) + size);
  socket.write(Buffer.from(bytes), (error) => {
    queuedProgress.set(socket, (queuedProgress.get(socket) ?? 0) - size);
    if (error) socket.destroy();
  });
  delta?.commit();
  return true;
}

/** The newest progress frame of each submission that a slow peer has not been sent yet. */
const heldProgress = new WeakMap<Socket, Map<string, Uint8Array>>();

/** Progress carries the whole text so far, so a held frame that no longer fits is simply dropped. */
function flushProgress(socket: Socket): void {
  const held = heldProgress.get(socket);
  if (held === undefined) return;
  heldProgress.delete(socket);
  for (const frame of held.values())
    if (!socket.destroyed && socket.writable)
      writeProgress(socket, frame, MAX_WRITABLE_BYTES - socket.writableLength);
}

/** Sockets whose peer asked for reply progress as deltas. */
const deltaPeers = new WeakMap<Socket, ReturnType<typeof progressEncoder>>();

function writeBounded(socket: Socket, frame: Uint8Array): boolean {
  let envelope: ReturnType<typeof parseRpcEnvelope>;
  try {
    envelope = parseRpcEnvelope(frame);
  } catch {
    socket.destroy();
    return false;
  }
  if (socket.destroyed || !socket.writable) return false;
  const params = envelope.kind === "notification" ? envelope.params : undefined;
  const submission =
    params !== undefined && "submissionId" in params ? params["submissionId"] : undefined;
  if (typeof submission === "string" && envelope.kind === "notification") {
    if (envelope.method === "runtime.session.progress") {
      let held = heldProgress.get(socket);
      if (held === undefined && socket.writableLength > PROGRESS_HOLD_BYTES) {
        held = new Map();
        heldProgress.set(socket, held);
        socket.once("drain", () => flushProgress(socket));
      }
      if (held !== undefined) {
        held.set(submission, frame);
        return true;
      }
      // At most one long reply is ever queued, so it never gets the peer dropped.
      if (writeProgress(socket, frame, MAX_WRITABLE_BYTES)) return true;
    } else if (envelope.method === "runtime.session.terminal") {
      heldProgress.get(socket)?.delete(submission);
      deltaPeers.get(socket)?.forget(submission);
    }
  }
  flushProgress(socket);
  if (!fits(socket, frame)) {
    const notice = encodeRpcNotification("runtime.connection.closing", { reason: "slow-client" });
    if (fits(socket, notice)) closeWith(socket, notice);
    else socket.destroy();
    return false;
  }
  write(socket, frame);
  return true;
}

/** A response waits for the peer to drain a full queue; a peer that never reads is dropped. */
async function writeResponse(socket: Socket, frame: Uint8Array): Promise<boolean> {
  const full = () => socket.writableLength + frame.byteLength > MAX_WRITABLE_BYTES;
  if (frame.byteLength <= MAX_WRITABLE_BYTES && full()) {
    const wait = new AbortController();
    const timer = setTimeout(() => wait.abort(), RESPONSE_DRAIN_TIMEOUT_MS);
    try {
      while (full()) {
        await Promise.race([
          once(socket, "drain", { signal: wait.signal }),
          once(socket, "close", { signal: wait.signal }).then(() => {
            throw new Error("private runtime connection closed before its response drained");
          }),
        ]);
      }
    } catch {
      socket.destroy();
      return false;
    } finally {
      clearTimeout(timer);
      wait.abort();
    }
  }
  return writeBounded(socket, frame);
}

function listen(server: Server, socketPath: string): Promise<void> {
  return new Promise((resolveListen, rejectListen) => {
    const onError = (error: Error) => {
      server.removeListener("listening", onListening);
      rejectListen(
        isNodeError(error) && error.code === "EADDRINUSE"
          ? new Error(
              "a private runtime endpoint already exists; inspect the current owner before retrying",
            )
          : new Error("could not bind the private runtime endpoint"),
      );
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolveListen();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ path: socketPath });
  });
}

async function closeServer(server: Server): Promise<void> {
  if (!server.listening) return;
  await promisify(server.close.bind(server))();
}

/** Bind one private runtime and dispatch only after server-derived principal authentication. */
export async function startPrivateLocalService(input: {
  readonly stateDirectory: string;
  readonly workspaceDirectory: string;
  readonly dispatch: PrivateLocalDispatcher;
  /** Initialize owner-only state before the endpoint can admit client work. */
  readonly onOwnershipAcquired?: () => Promise<void>;
  readonly onConnectionAuthenticated?: (
    connectionId: string,
    principal: PrivateLocalPrincipal,
    clientInstanceId: string,
    /** Whether the client said `NAMES_SESSION`. */
    namesSession: boolean,
  ) => void;
  readonly onConnectionClosed?: (
    connectionId: string,
    principal: PrivateLocalPrincipal | undefined,
  ) => void;
  readonly onConnectionSettled?: (connectionId: string) => void;
  readonly onUserNoticeChannel?: (
    connectionId: string,
    sendNotice: (frame: Uint8Array) => boolean,
  ) => void;
}): Promise<PrivateLocalService> {
  const { statePath } = await resolveDirectories(input.stateDirectory, input.workspaceDirectory);
  const socketPath = resolve(statePath, SOCKET_NAME);
  const maxSocketPathBytes =
    process.platform === "darwin" ? 103 : process.platform === "linux" ? 107 : undefined;
  if (
    maxSocketPathBytes !== undefined &&
    Buffer.byteLength(socketPath, "utf8") > maxSocketPathBytes
  ) {
    throw new Error(
      "private runtime socket path exceeds the platform limit; choose a shorter state directory",
    );
  }
  const credentialPaths = Object.freeze({
    user: resolve(statePath, TOKEN_NAMES.user),
    model: resolve(statePath, TOKEN_NAMES.model),
    plugin: resolve(statePath, TOKEN_NAMES.plugin),
  });
  let lease: PrivateFileLease;
  try {
    lease = acquirePrivateFileLock(socketPath, () =>
      reclaimCrashedEndpoint(socketPath, credentialPaths),
    );
  } catch (error) {
    if (error instanceof PrivateFileBusyError)
      throw new Error(
        error.ownerPid === undefined
          ? OWNER_CONFLICT
          : `a SyPi runtime (process ${error.ownerPid}) already owns this state directory; connect to it or quit it first. ${OWNER_CONFLICT}`,
        { cause: error },
      );
    throw error;
  }
  // With the lease held and nothing listening, leftover tokens are stale: a crash or a copied home.
  try {
    // A pipe name left behind may be anyone's by now, and a new runtime takes a new one.
    if (!usesNamedPipes() && (await listening(socketPath))) throw new Error(OWNER_CONFLICT);
    reclaimCrashedEndpoint(socketPath, credentialPaths);
  } catch (error) {
    lease.release();
    throw error;
  }
  const credentials: OwnedCredential[] = [];
  const activeDispatches = new Map<Promise<void>, string>();
  let server: Server | undefined;
  let stopping = false;
  let ownedSocket:
    | { readonly path: string; readonly device: number; readonly inode: number }
    | undefined;
  const sockets = new Set<Socket>();
  const address = usesNamedPipes() ? newPipeName() : socketPath;
  /** Oldest first: a flood of silent connections pushes out itself, not a client that speaks. */
  const unauthenticated = new Set<Socket>();

  const cleanupCredentials = async () => {
    const errors: unknown[] = [];
    try {
      clearRuntimeWorkspace(statePath);
    } catch (error) {
      errors.push(error);
    }
    for (const credential of credentials) {
      try {
        await removeCredential(credential);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0)
      throw new AggregateError(errors, "could not release owned runtime credentials");
  };

  try {
    await input.onOwnershipAcquired?.();
    for (const principal of ["user", "model", "plugin"] as const) {
      credentials.push(await createCredential(credentialPaths[principal], principal));
    }
    // Published under the lease before listening, so no client can reach this endpoint
    // through a crashed predecessor's record.
    recordRuntimeWorkspace(statePath);

    const activeServer = createServer((socket) => {
      if (stopping) {
        socket.destroy();
        return;
      }
      const connectionId = randomUUID();
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      if (unauthenticated.size >= MAX_UNAUTHENTICATED) {
        const [oldest] = unauthenticated;
        if (oldest) {
          unauthenticated.delete(oldest);
          oldest.destroy();
        }
      }
      unauthenticated.add(socket);
      const authDeadline = setTimeout(() => socket.destroy(), AUTH_DEADLINE_MS);
      authDeadline.unref();
      const identified = () => {
        clearTimeout(authDeadline);
        unauthenticated.delete(socket);
      };
      socket.once("close", identified);

      let principal: PrivateLocalPrincipal | undefined;
      let challenged = false;
      let closed = false;
      let pendingInputBytes = 0;
      // Input waiting for the reader is joined into one push, so a peer's read size never bounds a
      // frame and a trickling peer cannot grow the queue without bound: only the byte bound applies.
      let queuedInput: Buffer[] = [];
      let readingInput = false;
      const connectionDispatches = new Set<Promise<void>>();
      const reader = createPrivateStreamReader(async (frame) => {
        // A frame taken for dispatch no longer waits in the input bound.
        pendingInputBytes -= frame.byteLength;
        if (stopping) throw new Error("private runtime is stopping");
        if (closed || socket.destroyed) throw new Error("private runtime connection is closed");
        let call: ReturnType<typeof parseRpcEnvelope>;
        try {
          call = parseRpcEnvelope(frame);
        } catch (error) {
          try {
            JSON.parse(Buffer.from(frame).toString("utf8"));
          } catch {
            refuse(socket, -32700, "parse error");
            throw error;
          }
          refuse(socket, -32600, "invalid request");
          throw error;
        }
        if (call.kind !== "request" && call.kind !== "notification") {
          refuse(socket, -32600, "invalid request");
          throw new Error("private runtime accepts only RPC calls");
        }
        if (principal === undefined) {
          const nonce = usesNamedPipes() && !challenged ? challengeNonce(call) : undefined;
          if (nonce !== undefined && call.kind === "request") {
            challenged = true;
            const proofs = credentials.map(({ token }) => serverProof(token, address, nonce));
            if (!writeBounded(socket, encodeRpcResponse(call.id, { result: { proofs } })))
              throw new Error("private runtime challenge response could not be sent");
            return;
          }
          const offered = exactTokenParameter(call);
          if (offered === undefined || call.kind !== "request")
            throw new Error("private runtime authentication failed");
          const authenticated = credentials.find((credential) =>
            sameToken(offered, credential.token),
          );
          if (!authenticated) {
            // Told apart from a relay whose runtime is away, which closes without a word.
            closeWith(
              socket,
              encodeRpcNotification("runtime.connection.closing", { reason: CREDENTIAL_REFUSED }),
            );
            throw new Error("private runtime authentication failed");
          }
          principal = authenticated.principal;
          identified();
          if (Reflect.get(call.params as object, "progressDeltas") === true)
            deltaPeers.set(socket, progressEncoder());
          const hello = {
            authenticated: true,
            protocol: PRIVATE_PROTOCOL_VERSION,
            build: buildStamp(process.argv[1] ?? ""),
            features: [PICKS_ORDINARY],
          };
          if (!writeBounded(socket, encodeRpcResponse(call.id, { result: hello })))
            throw new Error("private runtime authentication response could not be sent");
          input.onConnectionAuthenticated?.(
            connectionId,
            principal,
            Reflect.get(call.params as object, "clientInstanceId") as string,
            Reflect.get(call.params as object, NAMES_SESSION) === true,
          );
          if (principal === "user") {
            const sendNotice = (outgoing: Uint8Array): boolean => {
              if (
                closed ||
                stopping ||
                principal !== "user" ||
                socket.destroyed ||
                !socket.writable
              )
                return false;
              try {
                if (parseRpcEnvelope(outgoing).kind !== "notification") return false;
                return writeBounded(socket, outgoing);
              } catch {
                return false;
              }
            };
            try {
              input.onUserNoticeChannel?.(connectionId, sendNotice);
            } catch {
              // Optional notification registration cannot undo authenticated requests.
            }
          }
          return;
        }
        if (call.kind === "request" && call.method === AUTH_METHOD) {
          throw new Error("private runtime authentication cannot be repeated");
        }
        const authenticatedPrincipal = principal;

        let dispatchActive = true;
        const sendFrame = (outgoing: Uint8Array) => {
          if (!dispatchActive || socket.destroyed || !socket.writable) return false;
          const envelope = parseRpcEnvelope(outgoing);
          if (envelope.kind !== "notification") {
            socket.destroy();
            return false;
          }
          return writeBounded(socket, outgoing);
        };
        // Run synchronous admission before the reader handles another frame.
        const operation = (async () =>
          input.dispatch(frame, authenticatedPrincipal, sendFrame, connectionId))();
        let dispatch: Promise<void>;
        dispatch = operation
          .then(async (response) => {
            if (call.kind === "request") {
              if (response === undefined || !isMatchingResponse(response, call.id)) {
                throw new Error("private runtime handler returned an invalid response");
              }
              await writeResponse(socket, response);
            } else if (response !== undefined) {
              throw new Error("private runtime notification handlers cannot return responses");
            }
            return undefined;
          })
          .finally(() => {
            dispatchActive = false;
            activeDispatches.delete(dispatch);
            connectionDispatches.delete(dispatch);
          });
        activeDispatches.set(dispatch, call.method);
        connectionDispatches.add(dispatch);
        if (
          call.kind === "request" &&
          (call.method === "client.session.submit" ||
            call.method === "client.view.action" ||
            // A side answer lasts a whole model reply; neither it nor its cancel may hold the reads behind it.
            call.method === "client.side.ask" ||
            call.method === "client.side.cancel" ||
            call.method === "client.handoff.summarize" ||
            call.method === "client.mcp.connection.connect" ||
            // Starting a session's stdio server asks for command consent on this connection.
            call.method === "client.acp.mcp.attach" ||
            call.method === "client.mcp.connection.refresh" ||
            call.method === "client.mcp.context.page" ||
            call.method === "client.mcp.context.invoke" ||
            call.method === "client.plugins.enabled.set" ||
            call.method === "client.plugins.restart" ||
            call.method === "client.plugins.permission" ||
            call.method === "client.plugins.approve" ||
            call.method === "client.plugins.update.settle" ||
            call.method === "client.plugins.remove")
        ) {
          void dispatch.catch(() => socket.destroy());
          // Long-running work may request consent on this same connection before it settles.
          return;
        }
        await dispatch;
      });

      const readQueuedInput = (): void => {
        if (readingInput || queuedInput.length === 0) return;
        const [only] = queuedInput;
        const bytes = queuedInput.length === 1 && only ? only : Buffer.concat(queuedInput);
        queuedInput = [];
        readingInput = true;
        void reader.push(bytes).then(
          () => {
            readingInput = false;
            if (stopping || closed || socket.destroyed) socket.destroy();
            else readQueuedInput();
            return undefined;
          },
          () => {
            readingInput = false;
            // A refusal already on its way closes the connection by itself.
            if (!socket.writableEnded) socket.destroy();
            return undefined;
          },
        );
      };
      socket.on("data", (chunk) => {
        if (closed || socket.destroyed || socket.writableEnded) return;
        const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        if (pendingInputBytes + bytes.byteLength > MAX_PENDING_INPUT_BYTES) {
          // Pausing at the bound can hide EOF behind a pending dispatch.
          refuse(socket, -32600, "request is too large");
          return;
        }
        pendingInputBytes += bytes.byteLength;
        queuedInput.push(bytes);
        if (queuedInput.length >= MAX_QUEUED_INPUT_CHUNKS)
          queuedInput = [Buffer.concat(queuedInput)];
        readQueuedInput();
      });
      const finish = () => {
        if (closed) return;
        closed = true;
        input.onConnectionClosed?.(connectionId, principal);
        void reader
          .finish()
          .catch(() => {
            socket.destroy();
          })
          .then(async () => {
            await Promise.allSettled(connectionDispatches);
            input.onConnectionSettled?.(connectionId);
            return undefined;
          })
          .catch(() => socket.destroy());
      };
      socket.once("end", finish);
      socket.once("close", finish);
      socket.once("error", () => socket.destroy());
    });
    server = activeServer;

    await listen(activeServer, address);
    // Named only once it listens, as a Unix socket appears only once it is bound.
    if (address !== socketPath) writePrivateJsonAtomic(socketPath, { pipe: address }, 512);
    const createdSocket = await lstat(socketPath);
    if (
      !isEndpointEntry(createdSocket) ||
      accessProblem(socketPath, createdSocket) === "another-user"
    ) {
      throw new Error("private runtime endpoint ownership could not be verified");
    }
    ownedSocket = { path: socketPath, device: createdSocket.dev, inode: createdSocket.ino };
    await chmod(socketPath, 0o600);
    const socketInfo = await lstat(socketPath);
    if (!isEndpointEntry(socketInfo) || accessProblem(socketPath, socketInfo) !== undefined) {
      throw new Error("private runtime socket permissions are not owner-only");
    }

    let closePromise: Promise<void> | undefined;
    return {
      socketPath,
      credentialPaths,
      async waitForActiveDispatches(method?: string): Promise<void> {
        while (true) {
          const pending = [...activeDispatches]
            .filter(([, activeMethod]) => method === undefined || activeMethod === method)
            .map(([operation]) => operation);
          if (pending.length === 0) return;
          await Promise.all(pending);
        }
      },
      close(): Promise<void> {
        stopping = true;
        if (activeDispatches.size > 0) {
          return Promise.reject(
            new Error(
              "private runtime shutdown is incomplete; active dispatches remain and ownership is retained; retry after they settle",
            ),
          );
        }
        closePromise ??= (async () => {
          for (const socket of sockets) socket.destroy();
          const errors: unknown[] = [];
          try {
            await closeServer(activeServer);
          } catch (error) {
            errors.push(error);
          }
          if (ownedSocket !== undefined) {
            try {
              await unlinkOwnedSocket(ownedSocket.path, ownedSocket.device, ownedSocket.inode);
            } catch (error) {
              errors.push(error);
            }
          }
          try {
            await cleanupCredentials();
          } catch (error) {
            errors.push(error);
          }
          if (errors.length > 0) {
            throw new AggregateError(errors, "could not cleanly stop the private runtime");
          }
          lease.release();
        })();
        return closePromise;
      },
    };
  } catch (error) {
    const cleanupErrors: unknown[] = [];
    for (const socket of sockets) socket.destroy();
    if (server !== undefined) {
      try {
        await closeServer(server);
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
    }
    if (ownedSocket !== undefined) {
      try {
        await unlinkOwnedSocket(ownedSocket.path, ownedSocket.device, ownedSocket.inode);
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
    }
    try {
      await cleanupCredentials();
    } catch (cleanupError) {
      cleanupErrors.push(cleanupError);
    }
    if (cleanupErrors.length > 0) {
      throw new Error(
        `private runtime startup failed; ${cleanupErrors.length} owned cleanup operation(s) failed`,
        { cause: error },
      );
    }
    lease.release();
    throw error;
  }
}

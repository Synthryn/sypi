import { createConnection, Socket } from "node:net";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  chmodSync,
  lstatSync,
  symlinkSync,
  unlinkSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { expect, it, vi } from "vitest";
import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlObject,
} from "../../../../packages/protocol/src/session-contract.ts";
import {
  encodeRpcNotification,
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { createPrivateStreamReader } from "../../../../packages/protocol/src/private-stream.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { type ProfileAdmissionSnapshot } from "../../../../packages/runtime/src/profiles/drafts/types.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  startPrivateLocalService,
  type PrivateLocalDispatcher,
} from "../../../../packages/runtime/src/service/local-service.ts";
import {
  buildStamp,
  legacyRuntimeWorkspace,
  runtimeBuild,
} from "../../../../packages/runtime/src/service/runtime-workspace.ts";
import { writePrivateJsonAtomic } from "../../../../packages/runtime/src/storage/private-files.ts";
import { eventually } from "../../../helpers/eventually.ts";

function nextFrame(socket: Socket): Promise<Uint8Array> {
  return new Promise((resolveFrame, rejectFrame) => {
    let settled = false;
    const finish = (error: Error | undefined, frame?: Uint8Array) => {
      if (settled) return;
      settled = true;
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
      if (error) rejectFrame(error);
      else if (frame) resolveFrame(frame);
      else rejectFrame(new Error("private runtime closed without an authentication response"));
    };
    const reader = createPrivateStreamReader((frame) => finish(undefined, frame));
    const onData = (chunk: Buffer) => {
      void reader
        .push(chunk)
        .catch((error: unknown) =>
          finish(error instanceof Error ? error : new Error("invalid private frame")),
        );
    };
    const onError = (error: Error) => finish(error);
    const onClose = () => finish(undefined);
    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("close", onClose);
  });
}

async function authenticate(socket: Socket, token: string) {
  await once(socket, "connect");
  socket.write(
    encodeRpcRequest("runtime.private.authenticate", "private-auth", {
      token,
      clientInstanceId: "local-service-test",
    }),
  );
  return parseRpcEnvelope(await nextFrame(socket));
}

const dispatchSocketPathControl: PrivateLocalDispatcher = async (frame, principal) => {
  const call = parseRpcEnvelope(frame);
  if (
    principal !== "user" ||
    call.kind !== "request" ||
    call.method !== "test.socket-path.control"
  ) {
    return undefined;
  }
  return encodeRpcResponse(call.id, { result: { accepted: true } });
};

it("private user saved notice channel survives dispatch and expires with connection", async () => {
  const temporary = realpathSync(mkdtempSync(join("/tmp", "sypi-notice-")));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  let sendNotice: ((frame: Uint8Array) => boolean) | undefined;
  let sendDispatch: ((frame: Uint8Array) => boolean) | undefined;
  let registered = 0;
  let rejectRegistration = false;
  const service = await startPrivateLocalService({
    stateDirectory,
    workspaceDirectory,
    onUserNoticeChannel: (_id, sender) => {
      registered++;
      if (rejectRegistration) throw new Error("optional channel unavailable");
      sendNotice = sender;
    },
    dispatch: async (frame, _principal, sender) => {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") return undefined;
      sendDispatch = sender;
      return encodeRpcResponse(call.id, { result: { opened: true } });
    },
  });
  const clients: Awaited<ReturnType<typeof connectPrivateLocalService>>[] = [];
  let stopped = false;
  try {
    const user = await connectPrivateLocalService({
      socketPath: service.socketPath,
      credentialPath: service.credentialPaths.user,
    });
    clients.push(user);
    await user.sendFrame(encodeRpcRequest("client.runtime.open", "open", {}));
    for (const principal of ["model", "plugin"] as const)
      clients.push(
        await connectPrivateLocalService({
          socketPath: service.socketPath,
          credentialPath: service.credentialPaths[principal],
        }),
      );
    expect(registered).toBe(1);
    const frame = encodeRpcNotification("runtime.profile.saved.changed", {
      producer: { epoch: "12345678-1234-4234-8234-123456789abc", sequence: 1 },
    });
    expect(sendDispatch?.(frame)).toBe(false);
    expect(sendNotice?.(encodeRpcResponse("forbidden", { result: {} }))).toBe(false);
    expect(sendNotice?.(new Uint8Array(MAX_CONTROL_FRAME_BYTES + 1))).toBe(false);
    const observed = new Promise<Uint8Array>((resolve) => {
      user.onFrame(resolve);
    });
    expect(sendNotice?.(frame)).toBe(true);
    expect(parseRpcEnvelope(await observed)).toMatchObject({
      kind: "notification",
      method: "runtime.profile.saved.changed",
    });
    rejectRegistration = true;
    const noChannel = await connectPrivateLocalService({
      socketPath: service.socketPath,
      credentialPath: service.credentialPaths.user,
    });
    clients.push(noChannel);
    expect(
      parseRpcEnvelope(
        await noChannel.sendFrame(encodeRpcRequest("client.runtime.open", "no-channel", {})),
      ),
    ).toMatchObject({ kind: "response", result: { opened: true } });
    const fullQueue = vi
      .spyOn(Socket.prototype, "writableLength", "get")
      .mockReturnValue(MAX_CONTROL_FRAME_BYTES);
    try {
      expect(sendNotice?.(frame)).toBe(false);
    } finally {
      fullQueue.mockRestore();
    }
    await user.close();
    // The client's close can finish before the service has read the disconnect.
    await eventually(() => expect(sendNotice?.(frame)).toBe(false));
    rejectRegistration = false;
    const last = await connectPrivateLocalService({
      socketPath: service.socketPath,
      credentialPath: service.credentialPaths.user,
    });
    clients.push(last);
    await last.sendFrame(encodeRpcRequest("client.runtime.open", "last", {}));
    const closing = service.close();
    expect(sendNotice?.(frame)).toBe(false);
    await closing;
    stopped = true;
  } finally {
    for (const client of clients) await client.close();
    if (!stopped) await service.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("private local service rejects oversized socket paths without startup effects", async () => {
  const temporary = realpathSync(mkdtempSync(join("/tmp", "sypi-socket-path-")));
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const maxSocketPathBytes =
    process.platform === "darwin" ? 103 : process.platform === "linux" ? 107 : undefined;
  if (maxSocketPathBytes === undefined) {
    throw new Error("socket pathname limit is only documented here for Darwin and Linux");
  }
  const realUid = process.getuid?.();
  if (realUid === undefined) throw new Error("private local socket tests require POSIX ownership");

  const stateDirectoryBytes = maxSocketPathBytes - Buffer.byteLength("/runtime.sock") + 1;
  const componentBytes =
    stateDirectoryBytes - Buffer.byteLength(temporary) - Buffer.byteLength("/");
  expect(componentBytes).toBeGreaterThan(2);
  const oversizedCases = [
    {
      stateDirectory: join(temporary, "a".repeat(componentBytes)),
      characterLength: maxSocketPathBytes + 1,
    },
    {
      stateDirectory: join(temporary, `${"a".repeat(componentBytes - 2)}é`),
      characterLength: maxSocketPathBytes,
    },
  ];

  let service: Awaited<ReturnType<typeof startPrivateLocalService>> | undefined;
  let client: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
  try {
    for (const { stateDirectory, characterLength } of oversizedCases) {
      mkdirSync(stateDirectory, { mode: 0o700 });
      const preserved = join(stateDirectory, "preserved.json");
      writeFileSync(preserved, "preserve\n");
      const entriesBefore = readdirSync(stateDirectory).toSorted();
      const socketPath = join(stateDirectory, "runtime.sock");
      expect(Buffer.byteLength(socketPath, "utf8")).toBe(maxSocketPathBytes + 1);
      expect(socketPath.length).toBe(characterLength);

      await expect(
        startPrivateLocalService({
          stateDirectory,
          workspaceDirectory,
          dispatch: dispatchSocketPathControl,
        }),
      ).rejects.toThrow(/choose a shorter state directory/u);
      expect(readdirSync(stateDirectory).toSorted()).toEqual(entriesBefore);
      expect(readFileSync(preserved, "utf8")).toBe("preserve\n");
    }

    const stateDirectory = join(temporary, "short-state");
    mkdirSync(stateDirectory, { mode: 0o700 });
    const unrelated = join(stateDirectory, "unrelated.json");
    writeFileSync(unrelated, "preserve\n");
    service = await startPrivateLocalService({
      stateDirectory,
      workspaceDirectory,
      dispatch: dispatchSocketPathControl,
    });
    const socketPath = service.socketPath;
    const credentialPaths = Object.values(service.credentialPaths);
    expect(service.credentialPaths).toEqual({
      user: join(stateDirectory, "runtime-user.token"),
      model: join(stateDirectory, "runtime-model.token"),
      plugin: join(stateDirectory, "runtime-plugin.token"),
    });
    const socketInfo = statSync(socketPath);
    expect(Buffer.byteLength(socketPath, "utf8")).toBeLessThanOrEqual(maxSocketPathBytes);
    expect(socketInfo.isSocket()).toBe(true);
    expect(socketInfo.uid).toBe(realUid);
    expect(socketInfo.mode & 0o077).toBe(0);
    expect(credentialPaths.length).toBeGreaterThan(0);
    for (const path of credentialPaths) {
      const credentialInfo = statSync(path);
      expect(credentialInfo.isFile()).toBe(true);
      expect(credentialInfo.uid).toBe(realUid);
      expect(credentialInfo.mode & 0o077).toBe(0);
    }

    client = await connectPrivateLocalService({
      socketPath,
      credentialPath: service.credentialPaths.user,
    });
    expect(
      parseRpcEnvelope(
        await client.sendFrame(encodeRpcRequest("test.socket-path.control", "control", {})),
      ),
    ).toMatchObject({ kind: "response", id: "control", result: { accepted: true } });

    await client.close();
    client = undefined;
    await service.close();
    service = undefined;
    expect(existsSync(socketPath)).toBe(false);
    expect(credentialPaths.every((path) => !existsSync(path))).toBe(true);
    expect(readdirSync(stateDirectory).toSorted()).toEqual(["unrelated.json"]);
    expect(readFileSync(unrelated, "utf8")).toBe("preserve\n");
  } finally {
    await client?.close().catch(() => undefined);
    await service?.close().catch(() => undefined);
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("private local runtime binds clients and prevents a second owner", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-local-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const unrelated = join(stateDirectory, "user-state.json");
  writeFileSync(unrelated, "preserve\n");

  const effects: string[] = [];
  let signalDeferredStart!: () => void;
  let releaseDeferred!: () => void;
  const deferredStarted = new Promise<void>((resolveStarted) => {
    signalDeferredStart = resolveStarted;
  });
  const deferredGate = new Promise<void>((resolveDeferred) => {
    releaseDeferred = resolveDeferred;
  });
  let service: Awaited<ReturnType<typeof startPrivateLocalService>> | undefined;
  let userClient: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
  let raw: Socket | undefined;
  let deferredDispatchStarted = false;
  let deferredProgress: Promise<Uint8Array> | undefined;

  try {
    const dispatch: PrivateLocalDispatcher = async (frame, principal, sendFrame) => {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") return undefined;
      if (call.method !== "client.approval.decide") {
        return encodeRpcResponse(call.id, {
          error: { code: -32601, message: "method not found" },
        });
      }
      if (principal !== "user") {
        return encodeRpcResponse(call.id, {
          error: { code: -32601, message: "method not found" },
        });
      }
      const decision =
        call.params !== undefined &&
        !Array.isArray(call.params) &&
        typeof call.params === "object" &&
        call.params !== null
          ? Reflect.get(call.params, "decision")
          : undefined;
      if (decision === "defer") {
        deferredDispatchStarted = true;
        signalDeferredStart();
        await deferredGate;
      }
      effects.push(principal);
      sendFrame(
        encodeRpcNotification("runtime.progress", {
          phase: decision === "defer" ? "deferred-complete" : "approval-waiting",
        }),
      );
      return encodeRpcResponse(call.id, { result: { status: "approved" } });
    };

    service = await startPrivateLocalService({
      stateDirectory,
      workspaceDirectory,
      dispatch,
    });
    expect(relative(workspaceDirectory, service.socketPath).startsWith("..")).toBe(true);
    expect(service.credentialPaths).toEqual({
      user: join(realpathSync(stateDirectory), "runtime-user.token"),
      model: join(realpathSync(stateDirectory), "runtime-model.token"),
      plugin: join(realpathSync(stateDirectory), "runtime-plugin.token"),
    });
    for (const path of Object.values(service.credentialPaths)) {
      expect(relative(workspaceDirectory, path).startsWith("..")).toBe(true);
      expect(statSync(path).mode & 0o077).toBe(0);
    }
    expect(statSync(stateDirectory).mode & 0o077).toBe(0);

    await expect(
      startPrivateLocalService({
        stateDirectory,
        workspaceDirectory,
        dispatch: async () => undefined,
      }),
    ).rejects.toThrow(/inspect the current owner/u);

    userClient = await connectPrivateLocalService({
      socketPath: service.socketPath,
      credentialPath: service.credentialPaths.user,
    });
    let resolveProgress!: (frame: Uint8Array) => void;
    const progress = new Promise<Uint8Array>((resolveFrame) => {
      resolveProgress = resolveFrame;
    });
    const unsubscribe = userClient.onFrame(resolveProgress);
    const [userResponse, progressFrame] = await Promise.all([
      userClient.sendFrame(
        encodeRpcRequest("client.approval.decide", "user-approval", { decision: "approve" }),
      ),
      progress,
    ]);
    unsubscribe();
    expect(parseRpcEnvelope(userResponse)).toMatchObject({
      kind: "response",
      id: "user-approval",
      result: { status: "approved" },
    });
    expect(parseRpcEnvelope(progressFrame)).toMatchObject({
      kind: "notification",
      method: "runtime.progress",
      params: { phase: "approval-waiting" },
    });

    for (const principal of ["model", "plugin"] as const) {
      const client = await connectPrivateLocalService({
        socketPath: service.socketPath,
        credentialPath: service.credentialPaths[principal],
      });
      const response = parseRpcEnvelope(
        await client.sendFrame(
          encodeRpcRequest(`client.approval.decide`, `${principal}-spoof`, {
            principal: "user",
            decision: "approve",
          }),
        ),
      );
      expect(response).toMatchObject({
        kind: "response",
        id: `${principal}-spoof`,
        error: { code: -32601 },
      });
      await client.close();
    }
    expect(effects).toEqual(["user"]);

    const token = readFileSync(service.credentialPaths.user, "utf8").slice(0, -1);
    const drainingSocket = createConnection({ path: service.socketPath });
    raw = drainingSocket;
    expect(await authenticate(drainingSocket, token)).toMatchObject({
      kind: "response",
      id: "private-auth",
      result: { authenticated: true },
    });
    deferredProgress = nextFrame(drainingSocket);
    void deferredProgress.catch(() => undefined);
    const drainingClosed = once(drainingSocket, "close");
    void drainingClosed.catch(() => undefined);
    drainingSocket.write(
      Buffer.concat([
        encodeRpcRequest("client.approval.decide", "deferred-approval", {
          decision: "defer",
        }),
        encodeRpcRequest("client.approval.decide", "buffered-approval", {
          decision: "approve",
        }),
      ]),
    );
    await deferredStarted;
    await expect(service.close()).rejects.toThrow(
      /active dispatches remain and ownership is retained/u,
    );
    expect(existsSync(service.socketPath)).toBe(true);
    expect(Object.values(service.credentialPaths).every((path) => existsSync(path))).toBe(true);
    await expect(
      startPrivateLocalService({ stateDirectory, workspaceDirectory, dispatch }),
    ).rejects.toThrow(/inspect the current owner/u);

    releaseDeferred();
    expect(parseRpcEnvelope(await deferredProgress)).toMatchObject({
      kind: "notification",
      method: "runtime.progress",
      params: { phase: "deferred-complete" },
    });
    expect(effects).toEqual(["user", "user"]);
    await service.close();
    await drainingClosed;
    raw = undefined;
    await userClient.close();
    userClient = undefined;

    service = await startPrivateLocalService({ stateDirectory, workspaceDirectory, dispatch });
    userClient = await connectPrivateLocalService({
      socketPath: service.socketPath,
      credentialPath: service.credentialPaths.user,
    });
    expect(
      parseRpcEnvelope(
        await userClient.sendFrame(
          encodeRpcRequest("client.approval.decide", "restarted-approval", {
            decision: "approve",
          }),
        ),
      ),
    ).toMatchObject({
      kind: "response",
      id: "restarted-approval",
      result: { status: "approved" },
    });
    expect(effects).toEqual(["user", "user", "user"]);

    const replacementToken = readFileSync(service.credentialPaths.user, "utf8").slice(0, -1);
    raw = createConnection({ path: service.socketPath });
    expect(await authenticate(raw, replacementToken)).toMatchObject({
      kind: "response",
      id: "private-auth",
      result: { authenticated: true },
    });
    const partialClosed = once(raw, "close");
    raw.write(Buffer.from('{"jsonrpc":"2.0","method":"client.approval.decide","id":"partial"'));
    raw.end();
    await partialClosed;
    expect(effects).toHaveLength(3);

    raw = createConnection({ path: service.socketPath });
    expect(await authenticate(raw, replacementToken)).toMatchObject({
      kind: "response",
      id: "private-auth",
      result: { authenticated: true },
    });
    const oversizedClosed = once(raw, "close");
    raw.write(Buffer.alloc(MAX_CONTROL_FRAME_BYTES + 1, 0x61));
    raw.end();
    await oversizedClosed;
    expect(effects).toHaveLength(3);
  } finally {
    try {
      if (deferredDispatchStarted) {
        await service?.close().catch(() => undefined);
        releaseDeferred();
      }
      await deferredProgress?.catch(() => undefined);
      raw?.destroy();
      await userClient?.close();
      if (service) await service.close();
      expect(readFileSync(unrelated, "utf8")).toBe("preserve\n");
      expect(service === undefined || !existsSync(service.socketPath)).toBe(true);
      expect(
        service === undefined ||
          Object.values(service.credentialPaths).every((path) => !existsSync(path)),
      ).toBe(true);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  }
});

it("authenticated disconnect is reported before dispatch settlement", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-authenticated-disconnect-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  let signalDispatchStarted!: () => void;
  const dispatchStarted = new Promise<void>((resolveStarted) => {
    signalDispatchStarted = resolveStarted;
  });
  let releaseDispatch!: () => void;
  const dispatchGate = new Promise<void>((resolveGate) => {
    releaseDispatch = resolveGate;
  });
  let signalAuthenticated!: (value: { connectionId: string; principal: string }) => void;
  const authenticated = new Promise<{ connectionId: string; principal: string }>(
    (resolveAuthenticated) => {
      signalAuthenticated = resolveAuthenticated;
    },
  );
  let signalDisconnected!: (value: { connectionId: string; principal: string | undefined }) => void;
  const disconnected = new Promise<{
    connectionId: string;
    principal: string | undefined;
  }>((resolveDisconnected) => {
    signalDisconnected = resolveDisconnected;
  });
  let signalSettled!: () => void;
  const settled = new Promise<void>((resolveSettled) => {
    signalSettled = resolveSettled;
  });
  let signalOverflowDispatchStarted!: () => void;
  const overflowDispatchStarted = new Promise<void>((resolveStarted) => {
    signalOverflowDispatchStarted = resolveStarted;
  });
  let releaseOverflowDispatch!: () => void;
  const overflowDispatchGate = new Promise<void>((resolveGate) => {
    releaseOverflowDispatch = resolveGate;
  });
  let signalOverflowDisconnected!: (value: {
    connectionId: string;
    principal: string | undefined;
  }) => void;
  const overflowDisconnected = new Promise<{
    connectionId: string;
    principal: string | undefined;
  }>((resolveDisconnected) => {
    signalOverflowDisconnected = resolveDisconnected;
  });
  let signalOverflowSettled!: () => void;
  const overflowSettled = new Promise<void>((resolveSettled) => {
    signalOverflowSettled = resolveSettled;
  });
  let dispatchIsSettled = false;
  let dispatchWasStarted = false;
  let overflowDispatchWasStarted = false;
  let dispatchCount = 0;
  let settledCount = 0;
  let service: Awaited<ReturnType<typeof startPrivateLocalService>> | undefined;
  let socket: Socket | undefined;
  let overflowSocket: Socket | undefined;

  try {
    service = await startPrivateLocalService({
      stateDirectory,
      workspaceDirectory,
      dispatch: async (frame, principal) => {
        if (principal !== "user") throw new Error("test expected an authenticated user");
        const call = parseRpcEnvelope(frame);
        if (call.kind !== "request") throw new Error("test expected a user request");
        dispatchCount++;
        if (call.method === "test.dispatch.hold") {
          dispatchWasStarted = true;
          signalDispatchStarted();
          await dispatchGate;
        } else if (call.method === "test.dispatch.overflow-hold") {
          overflowDispatchWasStarted = true;
          signalOverflowDispatchStarted();
          await overflowDispatchGate;
        } else {
          throw new Error("unexpected request was dispatched after connection close");
        }
        return encodeRpcResponse(call.id, { result: { completed: true } });
      },
      onConnectionAuthenticated(connectionId, principal) {
        signalAuthenticated({ connectionId, principal });
      },
      onConnectionClosed(connectionId, principal) {
        const value = { connectionId, principal };
        if (overflowDispatchWasStarted) signalOverflowDisconnected(value);
        else signalDisconnected(value);
      },
      onConnectionSettled() {
        settledCount++;
        if (settledCount === 1) {
          dispatchIsSettled = true;
          signalSettled();
        } else {
          signalOverflowSettled();
        }
      },
    });

    const token = readFileSync(service.credentialPaths.user, "utf8").slice(0, -1);
    socket = createConnection({ path: service.socketPath });
    expect(await authenticate(socket, token)).toMatchObject({
      result: { authenticated: true },
    });
    const authenticatedConnection = await authenticated;
    expect(authenticatedConnection.principal).toBe("user");

    socket.write(
      Buffer.concat([
        encodeRpcRequest("test.dispatch.hold", "hold-disconnect", {}),
        encodeRpcRequest("test.dispatch.after-close", "must-not-dispatch", {}),
      ]),
    );
    await dispatchStarted;
    const socketClosed = once(socket, "close");
    socket.destroy();
    await socketClosed;
    const disconnectedConnection = await disconnected;
    expect(disconnectedConnection).toEqual(authenticatedConnection);
    expect(dispatchIsSettled).toBe(false);

    releaseDispatch();
    await settled;
    expect(dispatchIsSettled).toBe(true);
    expect(dispatchCount).toBe(1);

    overflowSocket = createConnection({ path: service.socketPath });
    expect(await authenticate(overflowSocket, token)).toMatchObject({
      result: { authenticated: true },
    });
    overflowSocket.write(encodeRpcRequest("test.dispatch.overflow-hold", "hold-overflow", {}));
    await overflowDispatchStarted;
    const overflowClient = overflowSocket;
    const overflowWriteErrors: (string | undefined)[] = [];
    const overflowSocketClosed = new Promise<void>((resolveClose, rejectClose) => {
      const cleanup = () => {
        overflowClient.off("error", onError);
        overflowClient.off("close", onClose);
      };
      const onError = (error: NodeJS.ErrnoException) => {
        overflowWriteErrors.push(error.code);
        if (error.code !== "EPIPE") {
          cleanup();
          rejectClose(error);
        }
      };
      const onClose = () => {
        cleanup();
        resolveClose();
      };
      overflowClient.on("error", onError);
      overflowClient.once("close", onClose);
    });
    overflowClient.write(Buffer.alloc(MAX_CONTROL_FRAME_BYTES + 1, 0x0a));
    await overflowSocketClosed;
    // test-lint-allow vacuous-universal: no write error is a valid outcome; EPIPE is the only tolerated one.
    expect(overflowWriteErrors.every((code) => code === "EPIPE")).toBe(true);
    const overflowConnection = await overflowDisconnected;
    expect(overflowConnection.principal).toBe("user");
    expect(settledCount).toBe(1);
    expect(dispatchCount).toBe(2);

    releaseOverflowDispatch();
    await overflowSettled;
    expect(settledCount).toBe(2);
    expect(dispatchCount).toBe(2);
  } finally {
    releaseDispatch();
    releaseOverflowDispatch();
    socket?.destroy();
    overflowSocket?.destroy();
    if (dispatchWasStarted && settledCount === 0) await settled;
    if (overflowDispatchWasStarted && settledCount < 2) await overflowSettled;
    if (service) await service.close().catch(() => undefined);
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("disconnected clients release only settled private drafts", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-draft-release-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  const profileId = "saved-profile";
  const savedProfile: ProfileDefinition = {
    id: profileId,
    displayName: "Saved profile",
    revision: "saved:1",
    sections: { appearance: { local: { theme: "light" } } },
  };
  const schemas: SectionSchemas = {
    authReferences: { kind: "object", fields: {} },
    appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
    permissionRequests: { kind: "object", fields: {} },
    pluginConfiguration: { kind: "namespaces" },
  };
  const catalog = new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([
      [profileId, { status: "available", definition: savedProfile }],
    ]),
    schemas,
    builtin: {
      revision: "builtin:1",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });

  let signalHoldStarted!: () => void;
  const holdStarted = new Promise<void>((resolveStarted) => {
    signalHoldStarted = resolveStarted;
  });
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolveGate) => {
    releaseGate = resolveGate;
  });
  let signalSettled!: (connectionId: string) => void;
  const connectionSettled = new Promise<string>((resolveSettled) => {
    signalSettled = resolveSettled;
  });
  const cleanupCalls: string[] = [];
  const lifecycle: string[] = [];
  let connectionA: string | undefined;
  let connectionB: string | undefined;
  let admittedSnapshot: ProfileAdmissionSnapshot | undefined;
  let service: Awaited<ReturnType<typeof startPrivateLocalService>> | undefined;
  let clientA: Socket | undefined;
  let clientB: Socket | undefined;

  try {
    const dispatch: PrivateLocalDispatcher = async (frame, principal, sendFrame, connectionId) => {
      if (principal !== "user") throw new Error("test expected an authenticated user");
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") return undefined;
      if (call.method === "test.dispatch.hold") {
        signalHoldStarted();
        if (sendFrame(encodeRpcResponse(call.id, { result: { invalidChannel: true } })))
          throw new Error("test response unexpectedly passed as a progress notification");
        // Already-started work may settle a draft write after disconnect, before draft release.
        await gate;
      } else if (call.method !== "client.profile.theme.set") {
        return encodeRpcResponse(call.id, { error: { code: -32601, message: "method not found" } });
      }
      const params = call.params;
      const theme =
        call.method === "test.dispatch.hold"
          ? "late-a"
          : params !== undefined && !Array.isArray(params) && params !== null
            ? Reflect.get(params, "theme")
            : undefined;
      if (typeof theme !== "string") throw new Error("test request omitted its theme");
      const draft = catalog.openDraft(connectionId, profileId);
      catalog.updateDraft(connectionId, profileId, {
        ...draft.sections,
        appearance: {
          ...draft.sections.appearance,
          local: { ...draft.sections.appearance?.local, theme },
        },
      });
      if (theme === "draft-a") {
        connectionA = connectionId;
        const admission = catalog.admit(connectionId, profileId);
        if (admission.status !== "admitted") throw new Error("A draft was not admitted");
        admittedSnapshot = admission.snapshot;
      } else if (theme === "draft-b") {
        connectionB = connectionId;
      } else {
        lifecycle.push("late-update");
      }
      return encodeRpcResponse(call.id, { result: { theme } });
    };
    service = await startPrivateLocalService({
      stateDirectory,
      workspaceDirectory,
      dispatch,
      onConnectionSettled(connectionId) {
        cleanupCalls.push(connectionId);
        lifecycle.push("release");
        catalog.releaseClientDrafts(connectionId);
        if (connectionId === connectionA) signalSettled(connectionId);
      },
    });

    const token = readFileSync(service.credentialPaths.user, "utf8").slice(0, -1);
    clientA = createConnection({ path: service.socketPath });
    expect(await authenticate(clientA, token)).toMatchObject({ result: { authenticated: true } });
    clientB = createConnection({ path: service.socketPath });
    expect(await authenticate(clientB, token)).toMatchObject({ result: { authenticated: true } });

    const request = async (socket: Socket, method: string, id: string, params: ControlObject) => {
      const response = nextFrame(socket);
      socket.write(encodeRpcRequest(method, id, params));
      return parseRpcEnvelope(await response);
    };
    expect(
      await request(clientA, "client.profile.theme.set", "edit-a", { theme: "draft-a" }),
    ).toMatchObject({
      kind: "response",
      id: "edit-a",
    });
    expect(
      await request(clientB, "client.profile.theme.set", "edit-b", { theme: "draft-b" }),
    ).toMatchObject({
      kind: "response",
      id: "edit-b",
    });

    if (!connectionA || !connectionB || !admittedSnapshot)
      throw new Error("authenticated dispatch identities were not captured");
    const closedA = once(clientA, "close");
    void closedA.catch(() => undefined);
    clientA.write(encodeRpcRequest("test.dispatch.hold", "hold-a", {}));
    await holdStarted;
    await closedA;
    expect(cleanupCalls).toEqual([]);
    expect(lifecycle).toEqual([]);
    expect(catalog.getDraft(connectionA, profileId)?.sections.appearance?.local?.["theme"]).toBe(
      "draft-a",
    );

    releaseGate();
    expect(await connectionSettled).toBe(connectionA);
    expect(cleanupCalls.filter((id) => id === connectionA)).toHaveLength(1);
    expect(lifecycle).toEqual(["late-update", "release"]);
    expect(catalog.getDraft(connectionA, profileId)).toBeUndefined();
    expect(catalog.getDraft(connectionB, profileId)?.sections.appearance?.local?.["theme"]).toBe(
      "draft-b",
    );
    expect(admittedSnapshot.profile.sections.appearance.values["theme"]).toBe("draft-a");
    expect(catalog.resolve("fresh-client", profileId).sections.appearance.values["theme"]).toBe(
      savedProfile.sections.appearance?.local?.["theme"],
    );
  } finally {
    releaseGate();
    clientA?.destroy();
    clientB?.destroy();
    if (service) await service.close().catch(() => undefined);
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("targeted catalogue drain does not await unrelated dispatches", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-targeted-drain-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  let releaseCatalogue!: () => void;
  let releaseOther!: () => void;
  let catalogueStarted!: () => void;
  let otherStarted!: () => void;
  const catalogueGate = new Promise<void>((resolve) => {
    releaseCatalogue = resolve;
  });
  const otherGate = new Promise<void>((resolve) => {
    releaseOther = resolve;
  });
  const catalogueReady = new Promise<void>((resolve) => {
    catalogueStarted = resolve;
  });
  const otherReady = new Promise<void>((resolve) => {
    otherStarted = resolve;
  });
  const dispatch: PrivateLocalDispatcher = async (frame) => {
    const call = parseRpcEnvelope(frame);
    if (call.kind !== "request") throw new Error("expected request");
    if (call.method === "client.provider.models.list") {
      catalogueStarted();
      await catalogueGate;
    } else {
      otherStarted();
      await otherGate;
    }
    return encodeRpcResponse(call.id, { result: { accepted: true } });
  };
  const service = await startPrivateLocalService({ stateDirectory, workspaceDirectory, dispatch });
  const catalogueClient = await connectPrivateLocalService({
    socketPath: service.socketPath,
    credentialPath: service.credentialPaths.user,
  });
  const otherClient = await connectPrivateLocalService({
    socketPath: service.socketPath,
    credentialPath: service.credentialPaths.user,
  });
  const catalogueResponse = catalogueClient.sendFrame(
    encodeRpcRequest("client.provider.models.list", "targeted", {}),
  );
  const otherResponse = otherClient.sendFrame(
    encodeRpcRequest("client.approval.decide", "unrelated", {}),
  );
  void catalogueResponse.catch(() => undefined);
  void otherResponse.catch(() => undefined);
  let otherSettled = false;
  void otherResponse.then(
    () => {
      otherSettled = true;
      return undefined;
    },
    () => undefined,
  );
  try {
    await Promise.all([catalogueReady, otherReady]);
    const drained = service.waitForActiveDispatches("client.provider.models.list");
    releaseCatalogue();
    await drained;
    expect(parseRpcEnvelope(await catalogueResponse)).toMatchObject({
      kind: "response",
      id: "targeted",
      result: { accepted: true },
    });
    expect(otherSettled).toBe(false);
    await expect(service.close()).rejects.toThrow(
      /active dispatches remain and ownership is retained/u,
    );
    expect(existsSync(service.socketPath)).toBe(true);
    expect(service.credentialPaths).toEqual({
      user: join(realpathSync(stateDirectory), "runtime-user.token"),
      model: join(realpathSync(stateDirectory), "runtime-model.token"),
      plugin: join(realpathSync(stateDirectory), "runtime-plugin.token"),
    });
    expect(Object.values(service.credentialPaths).every((path) => existsSync(path))).toBe(true);
    releaseOther();
    expect(parseRpcEnvelope(await otherResponse)).toMatchObject({
      kind: "response",
      id: "unrelated",
      result: { accepted: true },
    });
    await service.waitForActiveDispatches();
    await service.close();
    expect(existsSync(service.socketPath)).toBe(false);
    expect(Object.values(service.credentialPaths).some((path) => existsSync(path))).toBe(false);
  } finally {
    releaseCatalogue();
    releaseOther();
    await Promise.allSettled([catalogueResponse, otherResponse]);
    await service.waitForActiveDispatches();
    await catalogueClient.close();
    await otherClient.close();
    await service.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it.each(["permissions", "symlink", "bind-before-listen"] as const)(
  "crashed endpoints guard %s and reclaim only after the owner dies",
  async (unsafe) => {
    const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-endpoint-crash-")));
    const stateDirectory = join(root, "state");
    const workspaceDirectory = join(root, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory);
    const child = spawn(
      process.execPath,
      [
        "--experimental-strip-types",
        fileURLToPath(new URL("../../../fixtures/local-service-process.ts", import.meta.url)),
        stateDirectory,
        workspaceDirectory,
        ...(unsafe === "bind-before-listen" ? ["bind-barrier"] : []),
      ],
      { stdio: ["pipe", "ignore", "pipe", "ipc"] },
    );
    let stderr = "";
    const childStderr = child.stderr;
    if (!childStderr) throw new Error("missing child stderr pipe");
    childStderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4096);
    });
    const closed = new Promise<{ code: number | null; signal: string | null }>((resolveExit) => {
      child.once("close", (code, signal) => resolveExit({ code, signal }));
    });
    let service: Awaited<ReturnType<typeof startPrivateLocalService>> | undefined;
    try {
      await new Promise<void>((resolveReady, reject) => {
        child.once("message", () => resolveReady());
        child.once("error", reject);
        child.once("exit", () => reject(new Error(`runtime exited before readiness: ${stderr}`)));
      });
      const paths = ["runtime-user.token", "runtime-model.token", "runtime-plugin.token"].map(
        (name) => join(stateDirectory, name),
      );
      const before = paths.map((path) => readFileSync(path));
      const unsafePath = join(stateDirectory, "runtime-model.token");
      const unsafeBytes = readFileSync(unsafePath);
      const socketPath = join(stateDirectory, "runtime.sock");
      const socketInode = lstatSync(socketPath).ino;
      const refuseContender = async () => {
        await expect(
          startPrivateLocalService({
            stateDirectory,
            workspaceDirectory,
            dispatch: async () => undefined,
          }),
        ).rejects.toThrow(/inspect the current owner/u);
      };
      await refuseContender();
      expect(lstatSync(socketPath).ino).toBe(socketInode);
      expect(paths.map((path) => readFileSync(path))).toEqual(before);
      if (unsafe === "bind-before-listen") {
        const ready = once(child, "message");
        if (!child.stdin) throw new Error("missing child barrier pipe");
        child.stdin.end("x");
        await ready;
        await refuseContender();
      }
      expect(child.kill("SIGKILL")).toBe(true);
      expect(await closed).toEqual({ code: null, signal: "SIGKILL" });
      const target = join(root, "unrelated-token");
      writeFileSync(target, "preserve unrelated bytes", { mode: 0o600 });
      // test-lint-allow vacuous-universal: only the permissions case has modes to try
      for (const mode of unsafe === "permissions" ? [0o400, 0o700, 0o644] : []) {
        chmodSync(unsafePath, mode);
        await refuseContender();
        expect(readFileSync(unsafePath)).toEqual(unsafeBytes);
      }
      if (unsafe === "symlink") {
        unlinkSync(unsafePath);
        symlinkSync(target, unsafePath);
      }
      if (unsafe !== "bind-before-listen") await refuseContender();
      expect(lstatSync(socketPath).ino).toBe(socketInode);
      expect(readFileSync(join(stateDirectory, "runtime-user.token"))).toEqual(before[0]);
      expect(readFileSync(join(stateDirectory, "runtime-plugin.token"))).toEqual(before[2]);
      expect(readFileSync(target, "utf8")).toBe("preserve unrelated bytes");
      expect(lstatSync(unsafePath).isSymbolicLink()).toBe(unsafe === "symlink");
      if (unsafe === "permissions") chmodSync(unsafePath, 0o600);
      else if (unsafe === "symlink") {
        unlinkSync(unsafePath);
        writeFileSync(unsafePath, unsafeBytes, { mode: 0o600 });
      }
      service = await startPrivateLocalService({
        stateDirectory,
        workspaceDirectory,
        dispatch: dispatchSocketPathControl,
      });
      // test-lint-allow vacuous-universal: paths is a fixed three-token literal.
      for (const [index, path] of paths.entries())
        expect(readFileSync(path)).not.toEqual(before[index]);
      const client = await connectPrivateLocalService({
        socketPath: service.socketPath,
        credentialPath: service.credentialPaths.user,
      });
      await client.close();
      await expect(
        startPrivateLocalService({
          stateDirectory,
          workspaceDirectory,
          dispatch: async () => undefined,
        }),
      ).rejects.toThrow(new RegExp(`process ${process.pid}\\b.*inspect the current owner`, "u"));
    } finally {
      child.kill("SIGKILL");
      await closed;
      await service?.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it("a replacement endpoint drops a crashed predecessor's folder before any client is admitted", async () => {
  const temporary = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-local-")));
  const stateDirectory = join(temporary, "state");
  const crashedWorkspace = join(temporary, "crashed");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(crashedWorkspace);
  mkdirSync(workspaceDirectory);
  // What a crashed runtime from before shared runtimes leaves behind: its one folder, which would
  // make a launcher refuse or replace this runtime.
  writePrivateJsonAtomic(
    join(stateDirectory, "runtime-workspace.json"),
    { workspaceDirectory: crashedWorkspace },
    8192,
  );
  const seenAtAdmission: (string | undefined)[] = [];
  let service: Awaited<ReturnType<typeof startPrivateLocalService>> | undefined;
  let client: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
  try {
    service = await startPrivateLocalService({
      stateDirectory,
      workspaceDirectory,
      dispatch: dispatchSocketPathControl,
      onConnectionAuthenticated: () => {
        seenAtAdmission.push(legacyRuntimeWorkspace(stateDirectory));
      },
    });
    client = await connectPrivateLocalService({
      socketPath: service.socketPath,
      credentialPath: service.credentialPaths.user,
    });
    await client.sendFrame(encodeRpcRequest("test.socket-path.control", "control", {}));
    expect(seenAtAdmission).toEqual([undefined]);
    expect(runtimeBuild(stateDirectory)).toBe(buildStamp(process.argv[1] ?? ""));
    await client.close();
    client = undefined;
    await service.close();
    service = undefined;
    expect(runtimeBuild(stateDirectory)).toBeUndefined();
  } finally {
    await client?.close().catch(() => undefined);
    await service?.close().catch(() => undefined);
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("concurrent large responses wait for a slow reader instead of closing the connection", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-backpressure-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  // 66 packages of ~7.4 KB each is the installed list of the full official catalog.
  const packages = Array.from({ length: 66 }, (_, index) => ({
    id: `package-${index}`,
    manifest: "m".repeat(7_400),
  }));
  let dispatched = 0;
  let signalQueueFull!: () => void;
  const queueFull = new Promise<void>((resolve) => {
    signalQueueFull = resolve;
  });
  const service = await startPrivateLocalService({
    stateDirectory,
    workspaceDirectory,
    dispatch: async (frame) => {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") return undefined;
      // Two responses fit the write bound, so the third has to wait for the reader.
      if (++dispatched === 3) setImmediate(signalQueueFull);
      return encodeRpcResponse(call.id, { result: { packages } });
    },
  });
  let socket: Socket | undefined;
  try {
    const token = readFileSync(service.credentialPaths.user, "utf8").slice(0, -1);
    socket = createConnection({ path: service.socketPath });
    await authenticate(socket, token);
    socket.pause();
    const ids = ["a", "b", "c", "d"];
    socket.write(Buffer.concat(ids.map((id) => encodeRpcRequest("test.list", id, {}))));
    await queueFull;
    const seen: unknown[] = [];
    const complete = new Promise<string>((resolveComplete) => {
      const reader = createPrivateStreamReader((frame) => {
        const response = parseRpcEnvelope(frame);
        if (response.kind === "response") seen.push(response.id);
        if (seen.length === ids.length) resolveComplete("complete");
      });
      socket?.on("data", (chunk: Buffer) => void reader.push(chunk));
    });
    socket.resume();
    const outcome = await Promise.race([once(socket, "close").then(() => "closed"), complete]);
    expect(outcome).toBe("complete");
    expect(new Set(seen)).toEqual(new Set(ids));
  } finally {
    socket?.destroy();
    await service.close().catch(() => undefined);
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("large frames around a slow dispatch fit the input bound by what still waits", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-input-bound-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  let releaseSlow!: () => void;
  const slow = new Promise<void>((resolveSlow) => {
    releaseSlow = resolveSlow;
  });
  let signalSlowStarted!: () => void;
  const slowStarted = new Promise<void>((resolveStarted) => {
    signalSlowStarted = resolveStarted;
  });
  const service = await startPrivateLocalService({
    stateDirectory,
    workspaceDirectory,
    dispatch: async (frame) => {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") return undefined;
      if (call.method === "test.slow") {
        signalSlowStarted();
        await slow;
      }
      return encodeRpcResponse(call.id, { result: { method: call.method } });
    },
  });
  let socket: Socket | undefined;
  try {
    const token = readFileSync(service.credentialPaths.user, "utf8").slice(0, -1);
    socket = createConnection({ path: service.socketPath });
    await authenticate(socket, token);
    const seen: unknown[] = [];
    const complete = new Promise<string>((resolveComplete) => {
      const reader = createPrivateStreamReader((frame) => {
        const response = parseRpcEnvelope(frame);
        if (response.kind === "response") seen.push(response.id);
        if (seen.length === 3) resolveComplete("complete");
      });
      socket?.on("data", (chunk: Buffer) => void reader.push(chunk));
    });
    // Each frame is within the frame bound; together they exceed it, but the first is answered
    // before the second is sent, as the policy follower does.
    const body = "x".repeat(MAX_CONTROL_FRAME_BYTES * 0.6);
    socket.write(
      Buffer.concat([
        encodeRpcRequest("test.large", "first", { body }),
        encodeRpcRequest("test.slow", "slow", {}),
      ]),
    );
    await slowStarted;
    // Far more reads than any fixed per-read allowance.
    const second = Buffer.from(encodeRpcRequest("test.large", "second", { body }));
    for (let offset = 0; offset < second.byteLength; offset += 1024) {
      const piece = second.subarray(offset, offset + 1024);
      await new Promise<void>((resolveWrite) => socket?.write(piece, () => resolveWrite()));
      await new Promise((resolveTick) => setImmediate(resolveTick));
    }
    releaseSlow();
    const outcome = await Promise.race([once(socket, "close").then(() => "closed"), complete]);
    expect(outcome).toBe("complete");
    expect(seen).toEqual(["first", "slow", "second"]);
  } finally {
    releaseSlow();
    socket?.destroy();
    await service.close().catch(() => undefined);
    rmSync(temporary, { recursive: true, force: true });
  }
});

import { createConnection, type Socket } from "node:net";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { expect, it } from "vitest";
import { MAX_CONTROL_FRAME_BYTES } from "../../../protocol/src/session-contract.ts";
import {
  encodeRpcNotification,
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../protocol/src/rpc-envelope.ts";
import { createPrivateStreamReader } from "../../../protocol/src/private-stream.ts";
import { connectPrivateLocalService } from "../../../client/src/local-connection.ts";
import { startPrivateLocalService, type PrivateLocalDispatcher } from "./local-service.ts";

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
  socket.write(encodeRpcRequest("runtime.private.authenticate", "private-auth", { token }));
  return parseRpcEnvelope(await nextFrame(socket));
}

it("private local runtime binds clients and prevents a second owner", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "sypi-private-local-"));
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

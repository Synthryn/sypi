import { expect, it } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../protocol/src/rpc-envelope.ts";
import { startPrivateLocalService } from "../../runtime/src/service/local-service.ts";
import { connectPrivateLocalService } from "./local-connection.ts";

function deferred<Value>() {
  let resolve!: (value: Value | PromiseLike<Value>) => void;
  const promise = new Promise<Value>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

it("private connection termination notifies without replay", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-client-disconnect-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });

  const pendingDispatch = deferred<void>();
  const pendingStarted = deferred<void>();
  let dispatches = 0;
  let service: Awaited<ReturnType<typeof startPrivateLocalService>> | undefined;
  let connection: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
  let intentionalClose: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
  let unsubscribe: (() => void) | undefined;
  let disconnects = 0;
  let pendingRequest: Promise<Uint8Array> | undefined;
  try {
    service = await startPrivateLocalService({
      stateDirectory,
      workspaceDirectory,
      dispatch: async (frame, principal) => {
        const call = parseRpcEnvelope(frame);
        if (principal !== "user" || call.kind !== "request")
          throw new Error("test client lost its user request boundary");
        dispatches++;
        if (call.method === "test.allowed") {
          return encodeRpcResponse(call.id, { result: { status: "allowed" } });
        }
        if (call.method === "test.pending") {
          pendingStarted.resolve();
          await pendingDispatch.promise;
          return undefined;
        }
        throw new Error("unexpected test request");
      },
    });
    connection = await connectPrivateLocalService({
      socketPath: service.socketPath,
      credentialPath: service.credentialPaths.user,
    });

    const allowed = parseRpcEnvelope(
      await connection.sendFrame(encodeRpcRequest("test.allowed", "allowed", {})),
    );
    expect(allowed).toMatchObject({
      kind: "response",
      id: "allowed",
      result: { status: "allowed" },
    });

    const onDisconnect = connection.onDisconnect;
    if (!onDisconnect) throw new Error("private connection omitted its disconnect signal");
    unsubscribe = onDisconnect(() => disconnects++);
    pendingRequest = connection.sendFrame(encodeRpcRequest("test.pending", "pending", {}));
    const rejected = assert.rejects(pendingRequest, /private runtime connection closed/u);
    await pendingStarted.promise;
    pendingDispatch.resolve();
    await rejected;

    expect(disconnects).toBe(1);
    let lateNotifications = 0;
    const onLateDisconnect = connection.onDisconnect;
    if (!onLateDisconnect) throw new Error("private connection omitted its disconnect signal");
    const unsubscribeLate = onLateDisconnect(() => lateNotifications++);
    expect(lateNotifications).toBe(1);
    await expect(
      connection.sendFrame(encodeRpcRequest("test.allowed", "after-loss", {})),
    ).rejects.toThrow("private runtime connection closed");
    await connection.close();
    unsubscribe?.();
    unsubscribeLate();

    expect(disconnects).toBe(1);
    expect(lateNotifications).toBe(1);
    expect(dispatches).toBe(2);

    intentionalClose = await connectPrivateLocalService({
      socketPath: service.socketPath,
      credentialPath: service.credentialPaths.user,
    });
    let intentionalNotifications = 0;
    const onIntentionalDisconnect = intentionalClose.onDisconnect;
    if (!onIntentionalDisconnect)
      throw new Error("private connection omitted its disconnect signal");
    const unsubscribeIntentional = onIntentionalDisconnect(() => intentionalNotifications++);
    await intentionalClose.close();
    unsubscribeIntentional?.();
    expect(intentionalNotifications).toBe(0);
  } finally {
    pendingDispatch.resolve();
    await pendingRequest?.catch(() => undefined);
    unsubscribe?.();
    await connection?.close().catch(() => undefined);
    await intentionalClose?.close().catch(() => undefined);
    await service?.close().catch(() => undefined);
    rmSync(temporary, { recursive: true, force: true });
  }
});

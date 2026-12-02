import { expect, it, vi } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  encodeRpcRequest,
  encodeRpcNotification,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../packages/protocol/src/rpc-envelope.ts";
import { startPrivateLocalService } from "../../../packages/runtime/src/service/local-service.ts";
import * as localService from "../../../packages/runtime/src/service/local-service.ts";
import { connectPrivateLocalService } from "../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import { startPrivateRuntimeApplication } from "../../../packages/runtime/src/service/application.ts";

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
    let explicitTerminations = 0;
    intentionalClose.onClose?.(() => {
      explicitTerminations++;
    });
    await intentionalClose.close();
    unsubscribeIntentional?.();
    expect(intentionalNotifications).toBe(0);
    expect(explicitTerminations).toBe(1);
    let lateClose = 0;
    intentionalClose.onClose?.(() => {
      lateClose++;
    });
    expect(lateClose).toBe(1);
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

it("saved sidebar actual connection close clears eligibility without unexpected disconnect", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-saved-close-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const releaseRead = deferred<void>();
  const readStarted = deferred<void>();
  const serverClosed = deferred<void>();
  let noticeConnectionId: string | undefined;
  let closeDeadline: ReturnType<typeof setTimeout> | undefined;
  let holdRead = false;
  let sendNotice: ((frame: Uint8Array) => boolean) | undefined;
  let runningService: Awaited<ReturnType<typeof startPrivateLocalService>> | undefined;
  const startService = localService.startPrivateLocalService;
  const heldResponse = vi
    .spyOn(localService, "startPrivateLocalService")
    .mockImplementation((input) =>
      startService({
        ...input,
        onUserNoticeChannel: (id, sender) => {
          noticeConnectionId ??= id;
          sendNotice = sender;
          input.onUserNoticeChannel?.(id, sender);
        },
        onConnectionClosed: (id, principal) => {
          input.onConnectionClosed?.(id, principal);
          if (id === noticeConnectionId && principal === "user") serverClosed.resolve();
        },
        dispatch: async (frame, ...args) => {
          const response = await input.dispatch(frame, ...args);
          const call = parseRpcEnvelope(frame);
          if (holdRead && call.kind === "request" && call.method === "client.runtime.open") {
            readStarted.resolve();
            await releaseRead.promise;
          }
          return response;
        },
      }).then((service) => {
        runningService = service;
        return service;
      }),
    );
  const application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
  let connection: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
  let unexpected: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
  try {
    connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(connection);
    const initial = await peer.openWorkspace();
    const profileId = initial.runtime.profile.id;
    expect(peer.getSavedSidebar?.(profileId)).toMatchObject({ state: { status: "ready" } });
    let changes = 0;
    peer.subscribeSavedSidebarChanges?.(() => {
      changes++;
    });
    let disconnects = 0;
    connection.onDisconnect?.(() => {
      disconnects++;
    });
    holdRead = true;
    const pendingRead = peer.openWorkspace();
    const readOutcome = pendingRead.then(
      () => ({ status: "fulfilled" as const }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    await readStarted.promise;
    await connection.close();
    expect(await readOutcome).toMatchObject({ status: "rejected", error: { status: "stale" } });
    expect(disconnects).toBe(0);
    expect(peer.getSavedSidebar?.(profileId)).toBeUndefined();
    try {
      await Promise.race([
        serverClosed.promise,
        new Promise<never>((_resolve, reject) => {
          closeDeadline = setTimeout(
            () => reject(new Error("matching host close was not observed")),
            2_000,
          );
        }),
      ]);
    } finally {
      if (closeDeadline !== undefined) clearTimeout(closeDeadline);
      closeDeadline = undefined;
    }
    if (!("producer" in initial.savedSidebar)) throw new Error("producer missing");
    expect(
      sendNotice?.(
        encodeRpcNotification("runtime.profile.saved.changed", {
          producer: {
            ...initial.savedSidebar.producer,
            sequence: initial.savedSidebar.producer.sequence + 1,
          },
        }),
      ),
    ).toBe(false);
    holdRead = false;
    releaseRead.resolve();
    await runningService?.waitForActiveDispatches();
    expect(disconnects).toBe(0);
    expect(peer.getSavedSidebar?.(profileId)).toBeUndefined();
    peer.subscribeSavedSidebarChanges?.(() => {
      changes++;
    });
    await expect(peer.openWorkspace()).rejects.toMatchObject({ status: "stale" });
    expect(changes).toBe(0);
    expect(peer.getSavedSidebar?.(profileId)).toBeUndefined();
    unexpected = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const next = createRemoteProfilePeer(unexpected);
    await next.openWorkspace();
    expect(next.getSavedSidebar?.(profileId)).toMatchObject({ state: { status: "ready" } });
    let lost!: () => void;
    const loss = new Promise<void>((resolve) => {
      lost = resolve;
    });
    unexpected.onDisconnect?.(lost);
    await application.close();
    await loss;
    expect(next.getSavedSidebar?.(profileId)).toBeUndefined();
    await expect(next.openWorkspace()).rejects.toMatchObject({ status: "stale" });
  } finally {
    if (closeDeadline !== undefined) clearTimeout(closeDeadline);
    releaseRead.resolve();
    heldResponse.mockRestore();
    await connection?.close();
    await unexpected?.close();
    await application.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

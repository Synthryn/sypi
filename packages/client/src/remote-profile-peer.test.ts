import { expect, it } from "vitest";
import {
  encodeRpcResponse,
  encodeRpcNotification,
  parseRpcEnvelope,
} from "../../protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../protocol/src/session-contract.ts";
import { createRemoteProfilePeer } from "./remote-profile-peer.ts";
import type { PrivateLocalConnection } from "./local-connection.ts";

const view = (profileId: string, name: string, revision: string): ControlObject => ({
  profile: {
    profileId,
    warnings: [],
    sections: Object.fromEntries(
      [
        "appearance",
        "authReferences",
        "permissionRequests",
        "pluginConfiguration",
        "instructions",
        "skills",
      ].map((section) => [
        section,
        { values: section === "appearance" ? { theme: "light" } : {}, provenance: {} },
      ]),
    ),
  },
  editorState: {
    profileId,
    savedRevision: "saved:1",
    guard: { profileId, lifetime: "lifetime:1", baseRevision: "saved:1", revision },
    changedSections: [],
    nameChanged: name !== "Original",
    sidebar: { status: "ready", value: null, localOverridePresent: false, provenance: {} },
  },
  draftName: name,
  hasUnsavedChanges: name !== "Original",
  nextDestination: null,
  authReferencesSourceKind: "none",
  authReferencesFollowSourceId: null,
  appearanceSourceKind: "none",
  appearanceFollowSourceId: null,
  pluginConfigurationSourceKind: "none",
  pluginConfigurationFollowSourceId: null,
  instructionsSourceKind: "none",
  instructionsFollowSourceId: null,
});

function workspaceView(profileId: string, model: string): ControlObject {
  return {
    frame: `${JSON.stringify({ kind: "snapshot", version: { major: 1, minor: 0 }, identity: { runtimeId: "runtime", historyId: "history", sessionId: profileId }, cursor: "0", state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "unknown" }, recent: [] })}\n`,
    profile: { id: profileId, label: profileId },
    providerLabel: "Synthetic",
    profiles: ["layout", "other"].map((id) => ({ id, label: id, revision: "saved:1" })),
    transcript: [],
    nextDestination: { profileId, status: "configured", family: "responses", model },
  };
}

const savedEpoch = "12345678-1234-4234-8234-123456789abc";
const savedField = (profileId: string, sequence: number, revision = "saved:1"): ControlObject => ({
  producer: { epoch: savedEpoch, sequence },
  state: {
    profileId,
    status: "ready",
    basis: {
      savedRevision: revision,
      builtinRevision: "builtin",
      configuredRevision: null,
      revisions: [{ profileId, status: "available", revision }],
    },
    value: null,
    localOverridePresent: false,
    provenance: {},
    warnings: [],
  },
});

it("saved sidebar replies cannot cross newer saves selections disconnects or editor guards", async () => {
  const pending: ((value: ControlObject) => void)[] = [];
  let notify: ((frame: Uint8Array) => void) | undefined;
  let terminalClose: (() => void) | undefined;
  const connection: PrivateLocalConnection = {
    sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      if (request.kind !== "request") throw new Error("request missing");
      return new Promise((resolve) =>
        pending.push((value) => resolve(encodeRpcResponse(request.id, { result: value }))),
      );
    },
    onFrame(listener) {
      notify = listener;
      return () => {
        notify = undefined;
      };
    },
    onClose(listener) {
      terminalClose = listener;
      return () => {};
    },
    async close() {
      terminalClose?.();
    },
  };
  const peer = createRemoteProfilePeer(connection);
  const settle = (index: number, value: ControlObject) => {
    const resolve = pending[index];
    if (!resolve) throw new Error("pending request missing");
    resolve(value);
  };
  const initial = peer.openWorkspace();
  settle(0, { ...workspaceView("layout", "initial"), savedSidebar: savedField("layout", 1) });
  await initial;
  const editor = peer.openProfileEditor("layout");
  const read = peer.openWorkspace();
  settle(2, { ...workspaceView("layout", "same"), savedSidebar: savedField("layout", 1) });
  await read;
  settle(1, view("layout", "Original", "draft:1"));
  await editor;
  const guard = peer.getProfileEditorState("layout")?.guard;
  if (!guard) throw new Error("guard missing");
  const old = peer.openWorkspace();
  const save = peer.saveProfileEditor("layout", guard);
  settle(4, {
    ...view("layout", "Original", "draft:2"),
    result: {
      status: "saved",
      editorState: {
        ...(view("layout", "Original", "draft:2")["editorState"] as ControlObject),
        guard: null,
      },
    },
  });
  await save;
  settle(3, { ...workspaceView("layout", "old"), savedSidebar: savedField("layout", 1) });
  await expect(old).rejects.toMatchObject({ status: "stale" });
  expect(peer.getSavedSidebar?.("layout")).toBeUndefined();
  const first = peer.openWorkspace();
  const selected = peer.selectProfile("other");
  settle(6, { ...workspaceView("other", "other"), savedSidebar: savedField("other", 2) });
  expect((await selected).runtime.profile.id).toBe("other");
  settle(5, { ...workspaceView("layout", "old"), savedSidebar: savedField("layout", 2) });
  await expect(first).rejects.toMatchObject({ status: "stale" });
  const calls: string[] = [];
  peer.subscribeSavedSidebarChanges?.(() => {
    throw new Error("listener failure");
  });
  peer.subscribeSavedSidebarChanges?.(() => {
    calls.push("later");
  });
  notify?.(
    encodeRpcNotification("runtime.profile.saved.changed", {
      producer: { epoch: savedEpoch, sequence: 3 },
    }),
  );
  expect(calls).toEqual(["later"]);
  expect(peer.getSavedSidebar?.("other")).toBeUndefined();
  const late = peer.openWorkspace();
  const oldNotice = notify;
  await connection.close();
  oldNotice?.(
    encodeRpcNotification("runtime.profile.saved.changed", {
      producer: { epoch: savedEpoch, sequence: 99 },
    }),
  );
  settle(7, { ...workspaceView("other", "late"), savedSidebar: savedField("other", 3) });
  await expect(late).rejects.toMatchObject({ status: "stale" });
  expect(peer.getSavedSidebar?.("other")).toBeUndefined();
  const newEpoch = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const replacement = createRemoteProfilePeer({
    async sendFrame(frame) {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") throw new Error("request missing");
      return encodeRpcResponse(call.id, {
        result: {
          ...workspaceView("layout", "new connection"),
          savedSidebar: { ...savedField("layout", 0), producer: { epoch: newEpoch, sequence: 0 } },
        },
      });
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  await replacement.openWorkspace();
  oldNotice?.(
    encodeRpcNotification("runtime.profile.saved.changed", {
      producer: { epoch: savedEpoch, sequence: 100 },
    }),
  );
  expect(replacement.getSavedSidebar?.("layout")).toMatchObject({
    producer: { epoch: newEpoch, sequence: 0 },
  });
});

it("saved sidebar producer compatibility does not invent absent layout or expose errors", async () => {
  let current = workspaceView("layout", "model");
  let returnError = false;
  const peer = createRemoteProfilePeer({
    async sendFrame(frame) {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") throw new Error("request missing");
      return returnError
        ? encodeRpcResponse(call.id, { error: { code: -32010, message: "/private/secret" } })
        : encodeRpcResponse(call.id, { result: current });
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  expect((await peer.openWorkspace()).savedSidebar).toEqual({
    status: "unavailable",
    reason: "producer-unavailable",
  });
  current = { ...current, savedSidebar: savedField("layout", 0) };
  expect((await peer.openWorkspace()).savedSidebar).toMatchObject({
    state: { status: "ready", value: null },
  });
  const validProvenance = Object.fromEntries(
    ["/sidebar", "/sidebar/version", "/sidebar/modules"].map((pointer) => [
      pointer,
      { kind: "saved", profileId: "layout", revision: "saved:1", state: "value" },
    ]),
  );
  current = {
    ...current,
    savedSidebar: {
      ...savedField("layout", 0),
      state: {
        ...(savedField("layout", 0)["state"] as ControlObject),
        value: { version: 1, modules: [] },
        localOverridePresent: true,
        provenance: validProvenance,
      },
    },
  };
  expect((await peer.openWorkspace()).savedSidebar).toMatchObject({
    state: { status: "ready", value: { version: 1, modules: [] }, localOverridePresent: true },
  });
  const malformed = [
    savedField("other", 0),
    { ...savedField("layout", 0), secret: "/private/secret" },
    {
      ...savedField("layout", 0),
      state: {
        ...(savedField("layout", 0)["state"] as ControlObject),
        provenance: {
          "/sidebar": { kind: "draft", profileId: "layout", revision: "draft", state: "value" },
        },
      },
    },
  ];
  for (const field of malformed) {
    current = { ...current, savedSidebar: field };
    const result = await peer.openWorkspace();
    expect(result.savedSidebar).toEqual({
      status: "unavailable",
      reason: "invalid-producer-response",
    });
    expect(JSON.stringify(result.savedSidebar)).not.toContain("secret");
    expect(peer.getSavedSidebar?.("layout")).toBeUndefined();
  }
  returnError = true;
  await expect(peer.openWorkspace()).rejects.toThrow("private runtime workspace unavailable");
});

it("saved sidebar explicit same sequence refresh and connection epoch transitions remain truthful", async () => {
  let notify: ((frame: Uint8Array) => void) | undefined;
  const pending: ((value: ControlObject) => void)[] = [];
  const peer = createRemoteProfilePeer({
    sendFrame(frame) {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") throw new Error("request missing");
      return new Promise((resolve) =>
        pending.push((value) => resolve(encodeRpcResponse(call.id, { result: value }))),
      );
    },
    onFrame(listener) {
      notify = listener;
      return () => {};
    },
    close: async () => {},
  });
  const settle = (index: number, sequence: number, revision: string, epoch = savedEpoch) => {
    const resolve = pending[index];
    if (!resolve) throw new Error("request missing");
    resolve({
      ...workspaceView("layout", "model"),
      savedSidebar: { ...savedField("layout", sequence, revision), producer: { epoch, sequence } },
    });
  };
  let changed = 0;
  peer.subscribeSavedSidebarChanges?.(() => {
    changed++;
  });
  const initial = peer.openWorkspace();
  notify?.(
    encodeRpcNotification("runtime.profile.saved.changed", {
      producer: { epoch: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", sequence: 99 },
    }),
  );
  notify?.(
    encodeRpcNotification("runtime.profile.saved.changed", {
      producer: { epoch: savedEpoch, sequence: 2 },
    }),
  );
  settle(0, 1, "old");
  expect((await initial).savedSidebar).toMatchObject({ status: "unavailable" });
  expect(peer.getSavedSidebar?.("layout")).toBeUndefined();
  const fresh = peer.openWorkspace();
  settle(1, 2, "fresh");
  await fresh;
  const external = peer.openWorkspace();
  settle(2, 2, "external-file-revision");
  await external;
  expect(peer.getSavedSidebar?.("layout")).toMatchObject({
    state: { basis: { savedRevision: "external-file-revision" } },
  });
  const beforeIgnored = changed;
  for (const sequence of [0, 1, 2])
    notify?.(
      encodeRpcNotification("runtime.profile.saved.changed", {
        producer: { epoch: savedEpoch, sequence },
      }),
    );
  const wrong = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  notify?.(
    encodeRpcNotification("runtime.profile.saved.changed", {
      producer: { epoch: wrong, sequence: 99 },
    }),
  );
  expect(changed).toBe(beforeIgnored);
  const mismatch = peer.openWorkspace();
  settle(3, 3, "wrong", wrong);
  expect((await mismatch).savedSidebar).toEqual({
    status: "unavailable",
    reason: "invalid-producer-response",
  });
  expect(peer.getSavedSidebar?.("layout")).toBeUndefined();
  const older = peer.openWorkspace();
  const latest = peer.openWorkspace();
  settle(5, 2, "latest");
  await latest;
  settle(4, 2, "older");
  await expect(older).rejects.toMatchObject({ status: "stale" });
  expect(peer.getSavedSidebar?.("layout")).toMatchObject({
    state: { basis: { savedRevision: "latest" } },
  });
});

it("saved sidebar stale failures preserve newer cache while current failures invalidate", async () => {
  const transportSecret = new Error("/private/transport-message", {
    cause: new Error("/private/nested-cause"),
  });
  transportSecret.name = "/private/transport-name";
  transportSecret.stack = "/private/transport-stack";
  const pending: {
    reply: (value: ControlObject) => void;
    rpcError: () => void;
    reject: (reason?: unknown) => void;
  }[] = [];
  const peer = createRemoteProfilePeer({
    sendFrame(frame) {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") throw new Error("request missing");
      return new Promise((resolve, reject) =>
        pending.push({
          reply: (value) => resolve(encodeRpcResponse(call.id, { result: value })),
          rpcError: () =>
            resolve(
              encodeRpcResponse(call.id, {
                error: { code: -32010, message: "/private/failed-read" },
              }),
            ),
          reject: (reason = transportSecret) => reject(reason),
        }),
      );
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  let index = 0;
  for (const failure of ["rpcError", "reject"] as const) {
    const old = peer.openWorkspace();
    const oldOutcome = old.then(
      () => ({ status: "fulfilled" as const }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    const latest = peer.openWorkspace();
    const oldRequest = pending[index++];
    const newRequest = pending[index++];
    if (!oldRequest || !newRequest) throw new Error("held requests missing");
    newRequest.reply({
      ...workspaceView("layout", "newer"),
      savedSidebar: savedField("layout", 3, `accepted:${failure}`),
    });
    await latest;
    const accepted = peer.getSavedSidebar?.("layout");
    oldRequest[failure]();
    expect(await oldOutcome).toMatchObject({ status: "rejected", error: { status: "stale" } });
    expect(peer.getSavedSidebar?.("layout")).toBe(accepted);
    expect(accepted).toMatchObject({
      state: { status: "ready", basis: { savedRevision: `accepted:${failure}` } },
    });
    const current = peer.openWorkspace();
    const currentOutcome = current.then(
      () => ({ status: "fulfilled" as const }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    const currentRequest = pending[index++];
    if (!currentRequest) throw new Error("current request missing");
    currentRequest[failure]();
    const settled = await currentOutcome;
    expect(settled).toMatchObject({
      status: "rejected",
      error: { message: "private runtime workspace unavailable" },
    });
    if (settled.status !== "rejected" || !(settled.error instanceof Error))
      throw new Error("current workspace rejection missing");
    expect(Object.hasOwn(settled.error, "cause")).toBe(false);
    expect(settled.error).not.toBe(transportSecret);
    expect(settled.error.message).not.toContain("/private/");
    expect(settled.error.name).not.toContain("/private/");
    expect(settled.error.stack ?? "").not.toContain("/private/");
    expect(peer.getSavedSidebar?.("layout")).toBeUndefined();
  }
  const nonErrorRead = peer.openWorkspace();
  const nonErrorOutcome = nonErrorRead.then(
    () => ({ status: "fulfilled" as const }),
    (error: unknown) => ({ status: "rejected" as const, error }),
  );
  const nonErrorRequest = pending[index];
  if (!nonErrorRequest) throw new Error("non-error rejection request missing");
  nonErrorRequest.reject("/private/non-error-rejection");
  const nonErrorSettled = await nonErrorOutcome;
  expect(nonErrorSettled).toMatchObject({
    status: "rejected",
    error: {
      message: "private runtime workspace unavailable",
    },
  });
  if (nonErrorSettled.status !== "rejected" || !(nonErrorSettled.error instanceof Error))
    throw new Error("non-error workspace rejection missing");
  expect(Object.hasOwn(nonErrorSettled.error, "cause")).toBe(false);
  expect(nonErrorSettled.error.name).not.toContain("/private/");
  expect(nonErrorSettled.error.stack ?? "").not.toContain("/private/");
  const synchronous = createRemoteProfilePeer({
    sendFrame() {
      throw transportSecret;
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  const synchronousOutcome = await synchronous.openWorkspace().then(
    () => ({ status: "fulfilled" as const }),
    (error: unknown) => ({ status: "rejected" as const, error }),
  );
  expect(synchronousOutcome).toMatchObject({
    status: "rejected",
    error: { message: "private runtime workspace unavailable" },
  });
  if (synchronousOutcome.status !== "rejected" || !(synchronousOutcome.error instanceof Error))
    throw new Error("synchronous workspace rejection missing");
  expect(synchronousOutcome.error).not.toBe(transportSecret);
  expect(Object.hasOwn(synchronousOutcome.error, "cause")).toBe(false);
  if (!synchronous.getAdmissionMetadata) throw new Error("metadata reader missing");
  await expect(synchronous.getAdmissionMetadata("submission")).rejects.toBe(transportSecret);
});

it("sidebar late read cannot overwrite newer accepted profile cache", async () => {
  const pending: ((value: ControlObject) => void)[] = [];
  const settle = (index: number, value: ControlObject): void => {
    const reply = pending[index];
    if (!reply) throw new Error(`expected issued request ${index}`);
    reply(value);
  };
  let disconnected: (() => void) | undefined;
  const connection: PrivateLocalConnection = {
    sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      if (request.kind !== "request") throw new Error("expected request");
      return new Promise((resolve) =>
        pending.push((value) => resolve(encodeRpcResponse(request.id, { result: value }))),
      );
    },
    onFrame: () => () => {},
    onDisconnect(listener) {
      disconnected = listener;
      return () => {};
    },
    close: async () => {
      disconnected?.();
    },
  };
  const peer = createRemoteProfilePeer(connection);
  const lateRead = peer.openProfileEditor("layout");
  const rename = peer.updateDraftName("layout", "Newer");
  settle(1, { ...view("layout", "Newer", "draft:2"), result: { status: "updated" } });
  expect(await rename).toEqual({ status: "updated" });
  settle(0, view("layout", "Original", "draft:1"));
  expect(await lateRead).toEqual({ status: "stale" });
  expect(peer.getDraftName("layout")).toBe("Newer");
  expect(peer.getProfileEditorState("layout")?.guard?.revision).toBe("draft:2");
  const first = peer.openProfileEditor("layout");
  const other = peer.openProfileEditor("other");
  settle(3, view("other", "Other", "other:1"));
  settle(2, view("layout", "Newer", "draft:2"));
  expect(await other).toMatchObject({ result: { status: "opened" } });
  expect(await first).toMatchObject({ result: { status: "opened" } });
  const lateWorkspace = peer.openWorkspace();
  const lateWorkspaceRejected = lateWorkspace.catch((error: unknown) => error);
  const destinationEdit = peer.updateDraftName("layout", "Newest");
  const currentDestination = {
    profileId: "layout",
    status: "configured",
    family: "responses",
    model: "new-model",
  };
  settle(5, {
    ...view("layout", "Newest", "draft:3"),
    nextDestination: currentDestination,
    result: { status: "updated" },
  });
  await destinationEdit;
  settle(4, workspaceView("layout", "old-model"));
  expect(await lateWorkspaceRejected).toMatchObject({ status: "stale" });
  expect(peer.getNextDestination("layout")).toEqual(currentDestination);
  const currentWorkspace = peer.openWorkspace();
  settle(6, workspaceView("layout", "new-model"));
  expect((await currentWorkspace).runtime.profile.id).toBe("layout");
  const olderSelection = peer.selectProfile("layout");
  const olderSelectionRejected = olderSelection.catch((error: unknown) => error);
  const newerSelection = peer.selectProfile("other");
  settle(8, workspaceView("other", "other-model"));
  expect((await newerSelection).runtime.profile.id).toBe("other");
  if (!peer.getAdmissionMetadata) throw new Error("admission readback unavailable");
  const selectedReadback = peer.getAdmissionMetadata("submission");
  settle(7, workspaceView("layout", "old-model"));
  expect(await olderSelectionRejected).toMatchObject({ status: "stale" });
  settle(9, {
    status: "available",
    timing: "current-record",
    submissionId: "submission",
    admissionSequence: "1",
    completion: "completed",
    profileId: "other",
  });
  expect(await selectedReadback).toMatchObject({ profileId: "other" });
  expect(peer.getNextDestination("layout")).toEqual(currentDestination);
  expect(peer.getNextDestination("other")).toMatchObject({ model: "other-model" });
  const beforeDisconnect = peer.openProfileEditor("layout");
  await connection.close();
  settle(10, view("layout", "Old connection", "draft:4"));
  expect(await beforeDisconnect).toEqual({ status: "stale" });
  expect(peer.getProfileEditorState("layout")).toBeUndefined();
});

import { expect, it } from "vitest";
import { encodeRpcResponse, parseRpcEnvelope } from "../../protocol/src/rpc-envelope.ts";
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

import { mkdirSync, mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

// Starts a real runtime and fills the catalog past 128 summaries; slow under a parallel run.
it("private profile catalog remains usable above128 summaries", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-catalog-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  let application: Awaited<ReturnType<typeof startPrivateRuntimeApplication>> | undefined;
  const connections: PrivateLocalConnection[] = [];

  async function connectUser() {
    if (!application) throw new Error("private runtime is unavailable");
    const connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    connections.push(connection);
    return connection;
  }

  try {
    application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    let connection = await connectUser();
    let peer = createRemoteProfilePeer(connection);
    const initial = await peer.openWorkspace();
    expect(initial.profiles).toHaveLength(1);
    const defaultProfile = initial.profiles[0];
    if (!defaultProfile || defaultProfile.label !== "Default")
      throw new Error("private runtime did not create its default profile");
    const defaultProfileId = defaultProfile.id;

    await peer.openDraft(defaultProfileId);
    await peer.setInstructionsText(defaultProfileId, "Unsaved profile catalog draft.");
    expect(peer.hasUnsavedChanges(defaultProfileId)).toBe(true);

    const createdIds: string[] = [];
    for (let index = 0; index < 129; index++) {
      const created = await peer.createProfile(`Catalog ${index}`);
      if (created.status !== "created") throw new Error("profile creation was not acknowledged");
      createdIds.push(created.profile.id);
    }
    const expectedIds = [defaultProfileId, ...createdIds].toSorted();
    const catalog = peer.listProfiles();
    expect(Object.isFrozen(catalog)).toBe(true);
    expect(catalog.map((profile) => profile.id).toSorted()).toEqual(expectedIds);
    expect(new Set(expectedIds).size).toBe(130);
    const draftAfterCreate = await peer.loadDraft(defaultProfileId);
    expect(draftAfterCreate.profileId).toBe(defaultProfileId);
    expect(draftAfterCreate.sections.instructions.values["text"]).toBe(
      "Unsaved profile catalog draft.",
    );
    expect(peer.hasUnsavedChanges(defaultProfileId)).toBe(true);

    const earlyId = createdIds[0];
    const lateId = createdIds.at(-1);
    if (!earlyId || !lateId) throw new Error("created profile identities are unavailable");
    const reopened = await peer.openWorkspace();
    expect(reopened.profiles.map((profile) => profile.id).toSorted()).toEqual(expectedIds);
    expect((await peer.selectProfile(earlyId)).runtime.profile.id).toBe(earlyId);
    expect((await peer.selectProfile(lateId)).runtime.profile.id).toBe(lateId);
    const draftAfterSelection = await peer.loadDraft(defaultProfileId);
    expect(draftAfterSelection.sections.instructions.values["text"]).toBe(
      "Unsaved profile catalog draft.",
    );
    expect(peer.hasUnsavedChanges(defaultProfileId)).toBe(true);

    const beforeOversizedRequest = peer
      .listProfiles()
      .map((profile) => profile.id)
      .toSorted();
    await expect(peer.createProfile("x".repeat(MAX_CONTROL_FRAME_BYTES))).rejects.toThrow(
      "invalid control frame",
    );
    expect(
      peer
        .listProfiles()
        .map((profile) => profile.id)
        .toSorted(),
    ).toEqual(beforeOversizedRequest);

    const oversizedResponse = new TextEncoder().encode(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: "profile-1",
        result: {
          profiles: [
            {
              id: "profile",
              label: "x".repeat(MAX_CONTROL_FRAME_BYTES),
              revision: "revision",
            },
          ],
          result: { status: "created" },
        },
      })}\n`,
    );
    expect(oversizedResponse.byteLength).toBeGreaterThan(MAX_CONTROL_FRAME_BYTES);
    const oversizedPeer = createRemoteProfilePeer({
      async sendFrame(frame) {
        const request = parseRpcEnvelope(frame);
        if (request.kind !== "request" || request.id !== "profile-1")
          throw new Error("expected profile request");
        return oversizedResponse;
      },
      onFrame: () => () => {},
      close: async () => {},
    });
    await expect(oversizedPeer.createProfile("Rejected")).rejects.toThrow("invalid control frame");

    const malformedCatalogs: readonly { profiles: ControlValue; message: string }[] = [
      { profiles: null, message: "invalid profile list" },
      {
        profiles: [{ id: "", label: "Broken", revision: "revision" }],
        message: "invalid profile summary",
      },
      {
        profiles: [{ id: "profile", label: "", revision: "revision" }],
        message: "invalid profile summary",
      },
      {
        profiles: [{ id: "profile", label: "Broken", revision: "" }],
        message: "invalid profile summary",
      },
    ];
    for (const malformed of malformedCatalogs) {
      const malformedPeer = createRemoteProfilePeer({
        async sendFrame(frame) {
          const request = parseRpcEnvelope(frame);
          if (request.kind !== "request") throw new Error("expected profile request");
          const result: ControlValue = {
            profiles: malformed.profiles,
            result: { status: "created" },
          };
          return encodeRpcResponse(request.id, { result });
        },
        onFrame: () => () => {},
        close: async () => {},
      });
      await expect(malformedPeer.createProfile("Rejected")).rejects.toThrow(malformed.message);
    }

    for (const current of connections.splice(0)) await current.close();
    await application.close();
    application = undefined;

    application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    connection = await connectUser();
    peer = createRemoteProfilePeer(connection);
    const restored = await peer.openWorkspace();
    expect(restored.profiles.map((profile) => profile.id).toSorted()).toEqual(expectedIds);
    expect(restored.profiles.find((profile) => profile.id === defaultProfileId)?.label).toBe(
      "Default",
    );
    expect((await peer.selectProfile(earlyId)).runtime.profile.id).toBe(earlyId);
    expect((await peer.selectProfile(lateId)).runtime.profile.id).toBe(lateId);
  } finally {
    for (const current of connections) await current.close().catch(() => undefined);
    await application?.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 15000);

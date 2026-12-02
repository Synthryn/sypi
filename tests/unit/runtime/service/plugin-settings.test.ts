import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";

it("trusted package settings preserve guarded drafts profile isolation and saved reopen", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-plugin-settings-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  let effects = 0;
  const provider = {
    label: "Synthetic",
    credentialReference: "settings-account",
    modelReference: "settings-model",
    selection: {
      accountId: "settings-account",
      apiKey: "synthetic-settings-key",
      model: "settings-model",
    },
    fetcher: async () => {
      effects++;
      throw new Error("unexpected provider effect");
    },
  };
  let application: PrivateRuntimeApplication | undefined;
  const connections: PrivateLocalConnection[] = [];
  const settings = [
    {
      origin: "local:sypi-search-fetch",
      packageId: "search-fetch",
      value: {
        fetch: { destinationId: "documentation", destinationRevision: "reviewed-destination" },
      },
    },
  ];
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    const user = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    connections.push(user);
    const peer = createRemoteProfilePeer(user);
    if (!peer.getPluginSettings || !peer.setPluginSettings)
      throw new Error("settings API unavailable");
    const source = (await peer.openWorkspace()).runtime.profile.id;
    expect(await peer.getPluginSettings(source)).toEqual([]);
    const original = peer.getProfileEditorState(source)?.guard;
    if (!original) throw new Error("settings draft guard missing");
    for (const principal of ["model", "plugin"] as const) {
      const connection = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths[principal],
      });
      connections.push(connection);
      // test-lint-allow vacuous-universal: iterates a fixed literal list of two methods.
      for (const [index, method] of [
        "client.profile.pluginSettings.get",
        "client.profile.pluginSettings.set",
      ].entries()) {
        const reply = parseRpcEnvelope(
          await connection.sendFrame(
            encodeRpcRequest(method, `${principal}-${index}`, {
              profileId: source,
              settings,
              expectedGuard: { ...original },
            }),
          ),
        );
        expect(reply).toMatchObject({
          error: { code: -32001, message: "user principal required" },
        });
      }
    }
    await peer.setPluginSettings(source, settings, original);
    expect(await peer.getPluginSettings(source)).toEqual(settings);
    await expect(peer.setPluginSettings(source, [], original)).rejects.toThrow("draft changed");
    expect(await peer.getPluginSettings(source)).toEqual(settings);
    const otherConnection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    connections.push(otherConnection);
    const other = createRemoteProfilePeer(otherConnection);
    if (!other.getPluginSettings || !other.setPluginSettings)
      throw new Error("settings API unavailable");
    await other.openWorkspace();
    expect(await other.getPluginSettings(source)).toEqual([]);
    const updated = peer.getProfileEditorState(source)?.guard;
    if (!updated) throw new Error("updated settings guard missing");
    expect(await peer.saveProfileEditor(source, updated)).toMatchObject({
      result: { status: "saved" },
    });
    await other.discardDraft(source);
    expect(await other.getPluginSettings(source)).toEqual(settings);
    const created = await peer.createProfile("Independent settings");
    if (created.status !== "created") throw new Error("profile creation failed");
    expect(await peer.getPluginSettings(created.profile.id)).toEqual([]);
    await peer.setPluginConfigurationFollowSource(created.profile.id, source);
    expect(await peer.getPluginSettings(created.profile.id)).toEqual(settings);
    const followed = peer.getProfileEditorState(created.profile.id)?.guard;
    if (!followed) throw new Error("followed settings guard missing");
    expect(await peer.saveProfileEditor(created.profile.id, followed)).toMatchObject({
      result: { status: "saved" },
    });
    for (const connection of connections.splice(0)) await connection.close();
    await application.close();
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
    });
    const reopened = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    connections.push(reopened);
    const restarted = createRemoteProfilePeer(reopened);
    if (!restarted.getPluginSettings || !restarted.setPluginSettings)
      throw new Error("settings API unavailable");
    await restarted.openWorkspace();
    expect(await restarted.getPluginSettings(source)).toEqual(settings);
    expect(await restarted.getPluginSettings(created.profile.id)).toEqual(settings);
    expect(effects).toBe(0);
  } finally {
    for (const connection of connections) await connection.close();
    await application?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);

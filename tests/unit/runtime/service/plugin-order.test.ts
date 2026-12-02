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
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";

it("profile-owned plugin order remains a draft until Save and survives runtime restart", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-order-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  let app: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  try {
    app = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    let peer = createRemoteProfilePeer(connection);
    const workspace = await peer.openWorkspace();
    const id = workspace.runtime.profile.id;
    await peer.loadDraft(id);
    const order = [
      { origin: "fixture", packageId: "second" },
      { origin: "fixture", packageId: "first" },
    ];
    if (!peer.setPluginExecutionOrder || !peer.getPluginExecutionOrder)
      throw new Error("order API missing");
    await peer.setPluginExecutionOrder(id, order);
    expect(peer.hasUnsavedChanges(id)).toBe(true);
    expect(peer.resolveDraft(id).sections.pluginConfiguration.values["hostExecutionOrder"]).toEqual(
      order,
    );
    expect((await peer.getPluginExecutionOrder(id)).conflicts).toEqual([
      "Unavailable plugin: fixture/second",
      "Unavailable plugin: fixture/first",
    ]);
    expect((await peer.saveDraft(id)).status).toBe("saved");
    await connection.close();
    connection = undefined;
    await app.close();
    app = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    peer = createRemoteProfilePeer(connection);
    await peer.openWorkspace();
    expect(
      (await peer.loadDraft(id)).sections.pluginConfiguration.values["hostExecutionOrder"],
    ).toEqual(order);
    if (!peer.setPluginExecutionOrder) throw new Error("order API missing");
    await peer.setPluginExecutionOrder(id, order.toReversed());
    await peer.discardDraft(id);
    expect(
      (await peer.loadDraft(id)).sections.pluginConfiguration.values["hostExecutionOrder"],
    ).toEqual(order);
  } finally {
    await connection?.close();
    await app?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

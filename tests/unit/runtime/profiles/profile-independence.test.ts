import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

it("fresh blank and starter profiles remain unbound until explicit saved inheritance", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-independent-"));
  const stateDirectory = join(root, "state"),
    workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: {
      label: "Fixture",
      credentialReference: "selected-account",
      modelReference: "selected-model",
      selection: {
        accountId: "fixture",
        apiKey: "synthetic-independent-secret",
        model: "fixture-model",
      },
      fetcher: async () => {
        throw new Error("No transport expected");
      },
    },
  });
  const connection = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  try {
    const peer = createRemoteProfilePeer(connection);
    const source = (await peer.openWorkspace()).runtime.profile.id;
    expect((await peer.loadDraft(source)).sections.authReferences.values).toMatchObject({
      credentialReference: "selected-account",
      modelReference: "selected-model",
    });
    for (const starter of [undefined, "General", "Review", "Planning"] as const) {
      const created = await peer.createProfile(starter ?? "Blank", starter);
      expect(created.status).toBe("created");
      if (created.status !== "created") throw new Error("creation refused");
      const id = created.profile.id;
      const blank = await peer.loadDraft(id);
      expect(blank.sections.authReferences.values).toEqual({});
      expect(blank.sections.pluginConfiguration.values).toEqual({});
      expect((await peer.listProfileGrants(id)).grants).toEqual([]);
      await peer.setAuthReferencesFollowSource(id, source);
      expect((await peer.loadDraft(id)).sections.authReferences.values).toMatchObject({
        credentialReference: "selected-account",
        modelReference: "selected-model",
      });
      expect((await peer.saveDraft(id)).status).toBe("saved");
      expect((await peer.selectProfile(id)).runtime.profile.id).toBe(id);
      await peer.detachAuthReferencesSource(id);
      expect((await peer.loadDraft(id)).sections.authReferences.values).toEqual({});
      expect((await peer.saveDraft(id)).status).toBe("saved");
    }
  } finally {
    await connection.close();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  }
});

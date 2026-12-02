import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteProfilePeer,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

const setting = (peer: RemoteProfilePeer, id: string) =>
  peer.resolveDraft(id).sections.pluginConfiguration.values["hostUnattended"];

it("saving the unattended setting saves it alone and leaves other draft edits unsaved", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-unattended-setting-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const lifetime = async (body: (peer: RemoteProfilePeer) => Promise<void>) => {
    const application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
    });
    const user = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    try {
      const peer = createRemoteProfilePeer(user);
      await peer.openWorkspace();
      await body(peer);
    } finally {
      await user.close();
      await application.close();
    }
  };
  const SAVED = { mode: "pre-approved" as const, grantIds: ["g1"], packages: ["local:p/p"] };
  try {
    let id = "";
    await lifetime(async (peer) => {
      const created = await peer.createProfile("Unattended owner");
      if (created.status !== "created") throw new Error("profile creation failed");
      id = created.profile.id;
      await peer.openDraft(id);
      await peer.updateDraftName(id, "Unsaved name");
      if (!peer.setUnattendedRuns) throw new Error("unattended setting unavailable");
      await peer.setUnattendedRuns(id, SAVED);
      expect(setting(peer, id)).toEqual(SAVED);
      expect(peer.hasUnsavedChanges(id)).toBe(true);
    });
    // After a restart the setting is saved and the draft's rename is gone.
    await lifetime(async (peer) => {
      await peer.openDraft(id);
      expect(setting(peer, id)).toEqual(SAVED);
      expect(peer.hasUnsavedChanges(id)).toBe(false);
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);

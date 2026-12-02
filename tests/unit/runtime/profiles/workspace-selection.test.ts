import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteProfilePeerWithProviderBindings,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";
import { openPrivateProfileStore } from "../../../../packages/runtime/src/profiles/private-store.ts";

it("reopens the last valid profile per workspace and visibly falls back without borrowing credentials", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-workspace-selection-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  const otherWorkspace = join(root, "other");
  for (const directory of [stateDirectory, workspaceDirectory, otherWorkspace])
    mkdirSync(directory, { mode: 0o700 });
  const provider: PrivateRuntimeProvider = {
    kind: "responses",
    label: "Synthetic account",
    credentialReference: "account-a",
    modelReference: "model-a",
    selection: { accountId: "account-a", apiKey: "synthetic-test-key", model: "model-a" },
    fetcher: async () => {
      throw new Error("No network expected");
    },
  };
  let selected = "";
  let defaultId = "";
  async function launch(
    workspace: string,
    action: (peer: RemoteProfilePeerWithProviderBindings) => Promise<void>,
  ) {
    const runtime = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory: workspace,
      provider,
    });
    const connection = await connectPrivateLocalService({
      socketPath: runtime.socketPath,
      credentialPath: runtime.credentialPaths.user,
    });
    try {
      await action(createRemoteProfilePeer(connection));
    } finally {
      await connection.close();
      await runtime.close();
    }
  }
  try {
    await launch(workspaceDirectory, async (peer) => {
      const initial = await peer.openWorkspace();
      expect(initial.onboarding).toBe("first-run");
      defaultId = initial.runtime.profile.id;
      const created = await peer.createProfile("Review", "Review");
      if (created.status !== "created") throw new Error("profile creation failed");
      selected = created.profile.id;
      await peer.selectProfile(selected);
      if (!peer.selectProviderBinding) throw new Error("provider selection unavailable");
      await peer.selectProviderBinding(selected, "account-a", "model-a");
      expect((await peer.saveDraft(selected)).status).toBe("saved");
      expect((await peer.openWorkspace()).onboarding).toBeUndefined();
    });
    await launch(otherWorkspace, async (peer) => {
      expect((await peer.openWorkspace()).onboarding).toBeUndefined();
      await peer.selectProfile(defaultId);
    });
    await launch(workspaceDirectory, async (peer) => {
      const reopened = await peer.openWorkspace();
      expect(reopened.runtime.profile.id).toBe(selected);
      expect(reopened.onboarding).toBeUndefined();
      expect(reopened.nextDestination?.status).toBe("configured");
    });
    const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
    expect(store.delete(selected)).toBe(true);
    await launch(workspaceDirectory, async (peer) => {
      const fallback = await peer.openWorkspace();
      expect(fallback.onboarding).toBe("profile-deleted");
      expect(fallback.runtime.profile.id).not.toBe(defaultId);
      expect(fallback.nextDestination?.status).toBe("unavailable");
      expect(
        (await peer.loadDraft(fallback.runtime.profile.id)).sections.authReferences.values,
      ).toEqual({});
      expect(peer.listProfiles().some((profile) => profile.id === defaultId)).toBe(true);
      await peer.selectProfile(defaultId);
      expect((await peer.openWorkspace()).nextDestination?.status).toBe("configured");
    });
    await launch(workspaceDirectory, async (peer) => {
      expect((await peer.openWorkspace()).runtime.profile.id).toBe(defaultId);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

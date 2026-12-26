import { renameSync } from "node:fs";
import { expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { withShortStateDirectory } from "../../../helpers/plugin-activation.ts";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";

async function withPeer<T>(
  stateDirectory: string,
  workspaceDirectory: string,
  use: (peer: ReturnType<typeof createRemoteProfilePeer>) => Promise<T>,
): Promise<T> {
  const app = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
  const connection = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  try {
    return await use(createRemoteProfilePeer(connection));
  } finally {
    await connection.close();
    await app.close();
  }
}

/** The installed packages without `update`, the state of a background check. */
async function installedPackages(peer: ReturnType<typeof createRemoteProfilePeer>) {
  if (!peer.listPlugins) throw new Error("no plugin management");
  return (await peer.listPlugins()).packages.map((item) => ({ ...item, update: undefined }));
}

it("a home with an installed plugin starts at its new path with the plugin", async () => {
  await managedFixture(async ({ artifactPath, sha256, workspace }) => {
    await withShortStateDirectory("sypi-moved-", async (home) => {
      const installed = await withPeer(home, workspace, async (peer) => {
        await peer.openWorkspace();
        if (!peer.reviewPlugin || !peer.approvePlugin) throw new Error("no plugin management");
        const review = await peer.reviewPlugin(artifactPath, sha256);
        await peer.approvePlugin(review.reviewId);
        return installedPackages(peer);
      });
      const moved = `${home}-moved`;
      renameSync(home, moved);
      try {
        const after = await withPeer(moved, workspace, async (peer) => {
          await peer.openWorkspace();
          return installedPackages(peer);
        });
        expect(installed).toHaveLength(1);
        expect(after).toEqual(installed);
      } finally {
        renameSync(moved, home);
      }
    });
  });
});

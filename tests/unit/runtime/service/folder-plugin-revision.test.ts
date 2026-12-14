import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-projection.ts";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { withShortStateDirectory } from "../../../helpers/plugin-activation.ts";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";

/**
 * Plugin commands are admitted against the configuration of the folder their window works in, the
 * same revision its runs freeze: a window in /B sees /B's revision, and a command sent from /B with
 * that revision is admitted.
 */
it("a window's plugin configuration revision is its folder's", async () => {
  await managedFixture(async ({ artifactPath, sha256 }) => {
    await withShortStateDirectory("sypi-folder-revision-", async (state) => {
      const root = realpathSync(state);
      const folders = { a: join(root, "a"), b: join(root, "b") };
      for (const folder of Object.values(folders)) mkdirSync(folder);
      mkdirSync(join(root, "state"), { mode: 0o700 });
      const app = await startPrivateRuntimeApplication({
        stateDirectory: join(root, "state"),
        workspaceDirectory: folders.a,
      });
      const closers: (() => Promise<void>)[] = [];
      const window = async (name: string, folder: string) => {
        const connection = await connectPrivateLocalService({
          socketPath: app.socketPath,
          credentialPath: app.credentialPaths.user,
          clientInstanceId: name,
        });
        closers.push(() => connection.close());
        const peer = createRemoteProfilePeer(connection);
        const plugins = createPluginClient(connection, portableContributionMode);
        const opened = await peer.openWorkspace(folder);
        const replay = replayEventProjection(opened.snapshotFrame, []);
        if (replay.status !== "applied") throw new Error("snapshot invalid");
        const detach = await plugins.subscribeContributions(
          { attachmentId: name, identity: replay.projection.identity, afterCursor: "0" },
          () => {},
          (error) => {
            throw error;
          },
        );
        closers.unshift(detach);
        const revision = async () =>
          (await plugins.contributionSnapshot(name)).snapshot.configRevision;
        return { plugins, name, revision, profileId: opened.runtime.profile.id };
      };
      try {
        const a = await window("window-a", folders.a);
        const b = await window("window-b", folders.b);
        expect(await b.revision()).not.toBe(await a.revision());
        await a.plugins.approvePlugin(
          (await a.plugins.reviewPlugin(artifactPath, sha256)).reviewId,
        );
        const { snapshot } = await vi.waitFor(
          async () => {
            const current = await b.plugins.contributionSnapshot(b.name);
            if (!current.snapshot.records.some((r) => r.descriptor.kind === "command"))
              throw new Error("the command is not offered in /B yet");
            return current;
          },
          { timeout: 10_000 },
        );
        const command = snapshot.records.find((r) => r.descriptor.kind === "command");
        if (!command) throw new Error("command missing");
        expect(
          await b.plugins.invokePluginCommand({
            attachmentId: b.name,
            command: { registrationId: command.registrationId, expectedRevision: command.revision },
            profileId: b.profileId,
            expectedConfigRevision: snapshot.configRevision,
            submissionId: "command-in-b",
            arguments: null,
          }),
        ).toMatchObject({ status: "admitted" });
      } finally {
        for (const close of closers) await close();
        await app.close();
      }
    });
  });
}, 30_000);

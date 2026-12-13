import { expect, it, vi } from "vitest";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { withShortStateDirectory } from "../../../helpers/plugin-activation.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-projection.ts";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import type { PublicResult } from "../../../../packages/protocol/src/public-session-methods.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

/**
 * A package settings change saved while the connection holds an edited profile draft must not
 * leave the client without its commands: the client's next replacement and command are admitted.
 */
it("a package settings change with an edited draft open keeps slash commands working", async () => {
  await managedFixture(async ({ artifactPath, sha256, workspace }) => {
    await withShortStateDirectory("sypi-settings-", async (state) => {
      const app = await startPrivateRuntimeApplication({
        stateDirectory: state,
        workspaceDirectory: workspace,
      });
      const connection = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
      });
      const peer = createRemoteProfilePeer(connection);
      const plugins = createPluginClient(connection, portableContributionMode);
      const replacements: PublicResult<"client.contributions.snapshot">[] = [];
      const repairs: unknown[] = [];
      let detach: (() => Promise<void>) | undefined;
      try {
        const opened = await peer.openWorkspace();
        const profileId = opened.runtime.profile.id;
        const replay = replayEventProjection(opened.snapshotFrame, []);
        if (replay.status !== "applied") throw new Error("snapshot invalid");
        detach = await plugins.subscribeContributions(
          { attachmentId: "attachment", identity: replay.projection.identity, afterCursor: "0" },
          (replacement) => replacements.push(replacement),
          (error) => repairs.push(error),
        );
        const review = await plugins.reviewPlugin(artifactPath, sha256);
        await plugins.approvePlugin(review.reviewId);
        await vi.waitFor(() =>
          expect(
            replacements.at(-1)?.snapshot.records.some((r) => r.descriptor.kind === "command"),
          ).toBe(true),
        );
        // The person has an unsaved edit open (a settings page) when a package setting is saved.
        await peer.loadDraft(profileId);
        await peer.setAppearanceTheme(profileId, "light");
        if (!peer.setPluginEnabled) throw new Error("plugin management unavailable");
        await peer.setPluginEnabled("fixture", "managed", "profile", false);
        await peer.setPluginEnabled("fixture", "managed", "profile", true);
        await vi.waitFor(() =>
          expect(
            replacements.at(-1)?.snapshot.records.some((r) => r.descriptor.kind === "command"),
          ).toBe(true),
        );
        expect(repairs).toEqual([]);
        const latest = replacements.at(-1);
        const record = latest?.snapshot.records.find((r) => r.descriptor.kind === "command");
        if (!latest || !record) throw new Error("command missing");
        expect(
          await plugins.invokePluginCommand({
            attachmentId: "attachment",
            command: { registrationId: record.registrationId, expectedRevision: record.revision },
            profileId,
            expectedConfigRevision: latest.snapshot.configRevision,
            submissionId: "after-settings-change",
            arguments: null,
          }),
        ).toMatchObject({ status: "admitted" });
      } finally {
        await detach?.();
        await connection.close();
        await app.close();
      }
    });
  });
});

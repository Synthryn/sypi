import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderNode } from "../../../../tests/helpers/react-view.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { createPluginClient } from "../../../../packages/client/src/plugin-client.ts";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { withDeadline } from "../../../../tests/helpers/deadline.ts";
import { makePluginFixtureWritable } from "../../../../tests/helpers/plugin-activation.ts";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";

await prepareFullPresentation();
await prepareMinimalPresentation();

for (const presentationMode of ["full", "minimal"] as const) {
  void test(
    `${presentationMode} installed goal and plan slash arguments publish durable workflows`,
    { timeout: 80000 },
    async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-package-ui-")));
      const workspaceDirectory = join(root, "workspace");
      const stateDirectory = join(root, "state");
      mkdirSync(workspaceDirectory);
      mkdirSync(stateDirectory, { mode: 0o700 });
      const app = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
      const connection = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
      });
      const remote = createRemoteProfilePeer(connection);
      const plugins = createPluginClient(connection, portableContributionMode);
      let dispose: (() => void) | undefined;
      try {
        for (const name of ["goal", "plan"]) {
          const artifact = resolve("plugins", name, `sypi-${name}-0.1.0.tgz`);
          const digest = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
          const review = await plugins.reviewPlugin(artifact, digest);
          await plugins.approvePlugin(review.reviewId);
        }
        const initial = await remote.openWorkspace();
        await remote.selectProfile(initial.runtime.profile.id);
        const opened = await remote.openWorkspace();
        let ready!: () => void;
        const subscribed = new Promise<void>((settle) => {
          ready = settle;
        });
        let expectedText = "";
        let delivered: (() => void) | undefined;
        let modelSubmissions = 0;
        const workspace = createClientWorkspace({
          presentationMode,
          initialSnapshotFrame: opened.snapshotFrame,
          initialSnapshot: opened.runtime,
          profilePeer: remote,
          pluginClient: {
            ...plugins,
            subscribeContributions: (params, listener, onError) =>
              plugins.subscribeContributions(
                params,
                (replacement) => {
                  listener(replacement);
                  ready();
                  if (
                    expectedText &&
                    replacement.snapshot.deliveries.some(({ delivery }) =>
                      JSON.stringify(delivery).includes(expectedText),
                    )
                  )
                    delivered?.();
                },
                onError,
              ),
          },
          requestResync: (reason) => {
            // Publishing a workflow changes the retained plugin history; the host asks for a
            // session refresh, which the test does not serve.
            if (reason !== "plugin-history-changed") throw new Error(reason);
          },
          sendFrame: async () => {
            modelSubmissions++;
            throw new Error("Slash commands must not submit to the model");
          },
        });
        const renderer = renderNode(createElement(workspace.Frame), {
          viewport: { columns: 120, rows: 48 },
          actions: workspace.actions,
          keymap: workspace.keymap,
        });
        dispose = () => {
          assert.equal(renderer.dispose().ok, true);
          workspace.dispose();
        };
        await withDeadline(subscribed, 10000, "contribution subscription");
        await renderer.user.idle();
        for (const name of ["goal", "plan"]) {
          expectedText = `${name} from composer`;
          const publication = new Promise<void>((settle) => {
            delivered = settle;
          });
          assert.equal(
            (
              await renderer.user.clickTarget(
                renderer.screen.getByRole("textbox", { name: "Message input" }),
              )
            ).ok,
            true,
          );
          assert.equal((await renderer.user.fill(`/${name} ${expectedText}`)).ok, true);
          assert.equal(
            (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "send" })))
              .ok,
            true,
          );
          await withDeadline(publication, 10000, `${name} publication`);
          await renderer.user.idle();
          assert.ok(
            renderer.screen.captureText().includes(expectedText),
            renderer.screen.captureText(),
          );
        }
        assert.equal(modelSubmissions, 0);
      } finally {
        dispose?.();
        await connection.close();
        await app.close();
        makePluginFixtureWritable(root);
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
}

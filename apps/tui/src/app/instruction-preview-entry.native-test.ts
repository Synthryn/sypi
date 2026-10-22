import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { testRender } from "@sytui/testing";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

void test(
  "workspace instruction preview is user initiated and fences disconnection",
  { timeout: 20_000 },
  async () => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "se-"));
    const stateDirectory = join(temporary, "s");
    const workspaceDirectory = join(temporary, "w");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    let providerCalls = 0;
    const application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: {
        kind: "responses",
        label: "Preview control",
        credentialReference: "credential",
        modelReference: "model-reference",
        selection: { accountId: "account", apiKey: "synthetic-entry-key", model: "model" },
        fetcher: async () => {
          providerCalls++;
          throw new Error("unexpected provider call");
        },
      },
    });
    const connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(connection);
    try {
      const opened = await peer.openWorkspace();
      const profileId = opened.runtime.profile.id;
      await peer.loadDraft(profileId);
      await peer.setInstructionsText(profileId, "Unsaved entry instructions");
      let previews = 0;
      let transportWrites = 0;
      let hold = false;
      let markEntered!: () => void;
      let releaseDelivery!: () => void;
      let markReplied!: () => void;
      const entered = new Promise<void>((resolve) => {
        markEntered = resolve;
      });
      const delivery = new Promise<void>((resolve) => {
        releaseDelivery = resolve;
      });
      const replied = new Promise<void>((resolve) => {
        markReplied = resolve;
      });
      const workspace = createClientWorkspace({
        initialSnapshot: opened.runtime,
        initialSnapshotFrame: opened.snapshotFrame,
        profilePeer: {
          ...peer,
          async previewInstructions(id) {
            previews++;
            const result = await peer.previewInstructions?.(id);
            assert.ok(result);
            if (hold) {
              markEntered();
              await delivery;
              markReplied();
            }
            return result;
          },
        },
        sendFrame: async () => {
          transportWrites++;
        },
        requestResync: () => {
          throw new Error("unexpected resync");
        },
      });
      const view = testRender(workspace.source, {
        viewport: { columns: 120, rows: 60 },
        actions: workspace.actions,
      });
      try {
        await view.user.idle();
        assert.equal(previews, 0);
        const click = async (name: string) => {
          assert.ok((await view.user.clickTarget(view.screen.getByRole("button", { name }))).ok);
          await view.user.idle();
        };
        await click("Profiles");
        await waitForNativeWorkspace(
          workspace,
          view,
          () =>
            view.screen.queryByRole("button", { name: "Preview composed instructions" })?.node
              ?.state.disabled === false,
          "profile editor loaded",
        );
        await click("Preview composed instructions");
        await waitForNativeWorkspace(
          workspace,
          view,
          () => view.screen.captureText().includes("Snapshot only"),
          "instruction preview ready",
        );
        assert.match(view.screen.captureText(), /Unsaved entry instructions/u);
        assert.match(view.screen.captureText(), /Current draft\/configuration snapshot/u);
        assert.equal(previews, 1);
        assert.equal(providerCalls, 0);
        assert.equal(transportWrites, 0);
        assert.equal(peer.hasUnsavedChanges(profileId), true);
        assert.deepEqual((await peer.openWorkspace()).snapshotFrame, opened.snapshotFrame);
        hold = true;
        await click("Preview composed instructions");
        await entered;
        workspace.disconnect();
        releaseDelivery();
        await replied;
        await view.user.idle();
        assert.equal(
          view.screen.queryByRole("region", { name: "Composed instructions viewport" }),
          null,
        );
        assert.doesNotMatch(view.screen.captureText(), /Current draft\/configuration snapshot/u);
        assert.doesNotMatch(view.screen.captureText(), /Snapshot only/u);
        assert.equal(previews, 2);
        assert.equal(providerCalls, 0);
        assert.equal(transportWrites, 0);
      } finally {
        releaseDelivery();
        view.dispose();
        workspace.source.dispose();
      }
    } finally {
      await connection.close();
      await application.close();
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);

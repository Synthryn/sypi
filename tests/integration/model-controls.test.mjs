import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";

void test("profile model controls reject unsupported values before dispatch and save independent visibility", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-model-controls-"));
  const stateDirectory = join(root, "state"),
    workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  let app, connection;
  let sends = 0;
  try {
    app = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: {
        kind: "responses",
        label: "Fixture",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "fixture", apiKey: "fixture-key", model: "gpt-5" },
        // What a listing says gpt-5 offers: up to high. The wire could phrase xhigh; the model does not take it.
        modelReasoning: (model) =>
          model === "gpt-5"
            ? { efforts: ["minimal", "low", "medium", "high"], thinking: [] }
            : undefined,
        fetcher: async () => {
          sends++;
          return new Response("fixture");
        },
      },
    });
    connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(connection);
    const workspace = await peer.openWorkspace();
    const id = workspace.runtime.profile.id;
    await peer.loadDraft(id);
    await assert.rejects(
      peer.selectProviderBinding(id, "credential", "model", { effort: "xhigh" }),
      /Unsupported/,
    );
    assert.equal(sends, 0);
    const selected = await peer.selectProviderBinding(id, "credential", "model", {
      effort: "high",
    });
    assert.deepEqual(JSON.parse(selected.sections.authReferences.values.modelControls), {
      effort: "high",
    });
    await peer.setAppearanceSettings(id, { updates: { subscriptionUsage: "show" } });
    assert.equal((await peer.saveDraft(id)).status, "saved");
    const saved = await peer.loadDraft(id);
    assert.equal(saved.sections.appearance.values.subscriptionUsage, "show");
    assert.deepEqual(JSON.parse(saved.sections.authReferences.values.modelControls), {
      effort: "high",
    });
    const reset = await peer.selectProviderBinding(id, "credential", "model");
    assert.equal(reset.sections.authReferences.values.modelControls, undefined);
    const bindings = await peer.listProviderBindings();
    assert.equal(bindings[0].family, "responses");
    assert.equal(bindings[0].model, "gpt-5");
    assert.equal(bindings[0].subscriptionUsage, undefined);
    assert.equal(sends, 0);
  } finally {
    await connection?.close();
    await app?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

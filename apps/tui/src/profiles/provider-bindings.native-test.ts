import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { testRender } from "@sytui/testing";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
  type PrivateRuntimeProvider,
} from "../../../../packages/runtime/src/service/application.ts";
import { createClientWorkspace } from "../app/client-app.tsx";

function assertProviderBindingChoiceCommand(commandId: string | undefined): void {
  const base = "profile.authReferences.binding.choose";
  assert.ok(
    commandId === base || commandId?.startsWith(`${base}@`),
    `Unexpected provider-binding choice command: ${commandId ?? "missing"}`,
  );
}

void test(
  "configured provider bindings change only the saved profile",
  { timeout: 25_000 },
  async (context) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-provider-bindings-"));
    context.after(() => rmSync(temporary, { recursive: true, force: true }));
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });

    let providerRequests = 0;
    const provider = (
      label: string,
      credentialReference: string,
      modelReference: string,
    ): PrivateRuntimeProvider => ({
      label,
      credentialReference,
      modelReference,
      selection: { accountId: "native-test-account", apiKey: "", model: "native-test-model" },
      fetcher: async () => {
        providerRequests++;
        throw new Error("model requests are outside this test");
      },
    });
    const first = provider(
      "Primary configured provider",
      "opaque-credential-primary",
      "opaque-model-primary",
    );
    const second = provider(
      "Secondary configured provider",
      "opaque-credential-secondary",
      "opaque-model-secondary",
    );
    let application: PrivateRuntimeApplication | undefined;
    let connection: PrivateLocalConnection | undefined;
    let workspace: ReturnType<typeof createClientWorkspace> | undefined;
    let renderer: ReturnType<typeof testRender> | undefined;

    try {
      application = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory,
        provider: first,
        additionalProviders: [second],
      });
      connection = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      const peer = createRemoteProfilePeer(connection);
      const initial = await peer.openWorkspace();
      const target = initial.runtime.profile;
      const otherResult = await peer.createProfile("Other profile");
      if (otherResult.status !== "created") throw new Error("other profile creation failed");
      const other = otherResult.profile;

      await peer.selectProviderBinding(target.id, first.credentialReference, first.modelReference);
      await peer.setAppearanceTheme(target.id, "dark");
      await peer.setInstructionsText(target.id, "Keep target-specific instructions.");
      assert.equal((await peer.saveDraft(target.id)).status, "saved");
      const otherBefore = await peer.loadDraft(other.id);
      let loseNextProviderSelectionResponse = false;
      let saveDraftCalls = 0;
      const editorPeer = {
        ...peer,
        async selectProviderBinding(
          profileId: string,
          credentialReference: string,
          modelReference: string,
        ) {
          const selected = await peer.selectProviderBinding(
            profileId,
            credentialReference,
            modelReference,
          );
          if (loseNextProviderSelectionResponse) {
            loseNextProviderSelectionResponse = false;
            throw new Error("provider selection response lost after dispatch");
          }
          return selected;
        },
        async saveDraft(profileId: string) {
          saveDraftCalls++;
          return peer.saveDraft(profileId);
        },
      };

      const opened = await peer.openWorkspace();
      workspace = createClientWorkspace({
        initialSnapshotFrame: opened.snapshotFrame,
        initialSnapshot: opened.runtime,
        profilePeer: editorPeer,
        requestResync: (reason) => {
          throw new Error(`unexpected runtime resynchronization: ${reason}`);
        },
        sendFrame: async () => {
          throw new Error("unexpected runtime request");
        },
      });
      renderer = testRender(workspace.source, {
        viewport: { columns: 80, rows: 40 },
        actions: workspace.actions,
      });
      assert.equal(renderer.native.acknowledgement.accepted, true);
      await renderer.user.idle();

      const bindings = await peer.listProviderBindings();
      assert.deepEqual(
        bindings.map(({ label }) => label),
        [first.label, second.label],
      );
      async function clickButton(name: string, commandId: string): Promise<void> {
        const currentRenderer = renderer;
        const currentWorkspace = workspace;
        if (!currentRenderer || !currentWorkspace)
          throw new Error("native profile editor is unavailable");
        const result = await currentRenderer.user.clickTarget(
          currentRenderer.screen.getByRole("button", { name }),
        );
        if (!result.ok)
          throw new Error(`${result.error.code}: ${result.error.cause?.message ?? "failed"}`);
        assert.equal(result.value.route, "pointer");
        assert.equal(result.value.command?.commandId, commandId);
        assert.equal(result.value.pointer?.activated, true);
        await currentRenderer.user.idle();
      }

      await clickButton("Profiles", "workspace.profiles");
      await renderer.screen.waitForText(
        new RegExp(`Profile: ${target.label}.*ID: ${target.id}`, "u"),
      );
      assert.ok(renderer.screen.captureText().includes(target.id));
      await clickButton("Show authentication controls", "profile.section.toggle");
      await renderer.screen.waitForText(/Primary configured provider/u);
      await renderer.screen.waitForText(/Secondary configured provider/u);

      async function clickProviderChoice(label: string): Promise<void> {
        if (!renderer) throw new Error("native profile editor is unavailable");
        const result = await renderer.user.clickTarget(
          renderer.screen.getByRole("listitem", { name: label }),
        );
        if (!result.ok)
          throw new Error(`${result.error.code}: ${result.error.cause?.message ?? "failed"}`);
        assert.equal(result.value.route, "pointer");
        assertProviderBindingChoiceCommand(result.value.command?.commandId);
        assert.equal(result.value.pointer?.activated, true);
        await renderer.user.idle();
      }

      async function focusProviderChoice(label: string): Promise<void> {
        if (!renderer) throw new Error("native profile editor is unavailable");
        const focusedChoiceTarget = renderer.screen.getByRole("listitem", { name: label });
        for (let attempt = 0; attempt < 32; attempt++) {
          if (renderer.screen.queryFocused() === focusedChoiceTarget.nodeId) return;
          const result = await renderer.user.keyboard({ key: "Tab" });
          if (!result.ok) throw new Error(`${result.error.code}: provider choice focus failed`);
          await renderer.user.idle();
        }
        throw new Error(`Provider choice did not receive keyboard focus: ${label}`);
      }

      await clickProviderChoice(second.label);
      await renderer.screen.waitForText(/Selected: Secondary configured provider/u);
      await clickButton("Use configured provider", "profile.authReferences.binding.use");
      await renderer.screen.waitForText(
        /Secondary configured provider selected · Save to publish/u,
      );
      assert.deepEqual(
        { ...peer.resolveDraft(target.id).sections.authReferences.values },
        {
          credentialReference: second.credentialReference,
          modelReference: second.modelReference,
        },
      );
      assert.equal(peer.hasUnsavedChanges(target.id), true);
      const otherAfterSelection = await peer.loadDraft(other.id);
      assert.deepEqual(
        otherAfterSelection.sections.authReferences.values,
        otherBefore.sections.authReferences.values,
      );
      assert.equal(peer.resolveDraft(target.id).sections.appearance.values["theme"], "dark");
      assert.equal(
        peer.resolveDraft(target.id).sections.instructions.values["text"],
        "Keep target-specific instructions.",
      );
      assert.ok(renderer.screen.captureText().includes("Credential reference source"));
      for (const hidden of [
        first.credentialReference,
        first.modelReference,
        second.credentialReference,
        second.modelReference,
      ])
        assert.equal(renderer.screen.captureText().includes(hidden), false);

      await clickButton("Save", "profile.save");
      await renderer.screen.waitForText(/Saved/u);
      assert.equal(peer.hasUnsavedChanges(target.id), false);
      assert.deepEqual(
        { ...peer.resolveDraft(target.id).sections.authReferences.values },
        {
          credentialReference: second.credentialReference,
          modelReference: second.modelReference,
        },
      );
      const otherAfterSave = await peer.loadDraft(other.id);
      assert.deepEqual(
        otherAfterSave.sections.authReferences.values,
        otherBefore.sections.authReferences.values,
      );

      await focusProviderChoice(first.label);
      const keyboardSelection = await renderer.user.keyboard({ key: "Enter" });
      if (!keyboardSelection.ok)
        throw new Error(`${keyboardSelection.error.code}: keyboard selection failed`);
      assert.equal(keyboardSelection.value.route, "keyboard");
      assertProviderBindingChoiceCommand(keyboardSelection.value.command?.commandId);
      assert.equal(keyboardSelection.value.keyboard?.handled, true);
      await renderer.user.idle();
      await renderer.screen.waitForText(/Selected: Primary configured provider/u);
      const saveCallsBeforeUnknownSelection = saveDraftCalls;
      loseNextProviderSelectionResponse = true;
      await clickButton("Use configured provider", "profile.authReferences.binding.use");
      await renderer.screen.waitForText(/Provider selection outcome unknown · discard to recover/u);
      assert.deepEqual(
        { ...peer.resolveDraft(target.id).sections.authReferences.values },
        {
          credentialReference: first.credentialReference,
          modelReference: first.modelReference,
        },
      );
      assert.equal(peer.hasUnsavedChanges(target.id), true);
      assert.equal(
        renderer.screen.getByRole("button", { name: "Save" }).node?.state.disabled,
        true,
      );
      const editorWorkspace = workspace;
      if (!editorWorkspace) throw new Error("native profile workspace is unavailable");
      const normalSave = editorWorkspace.actions["profile.save"];
      if (!normalSave) throw new Error("profile save action is unavailable");
      await normalSave();
      assert.equal(saveDraftCalls, saveCallsBeforeUnknownSelection);

      await clickButton("Close editor", "profile.close.request");
      await renderer.screen.waitForText(/Save changes before closing\?/u);
      await clickButton("Save and close", "profile.close.save");
      await renderer.screen.waitForText(/Provider selection outcome unknown · discard to recover/u);
      assert.ok(renderer.screen.getByRole("button", { name: "Save and close" }).node?.bounds);
      assert.equal(saveDraftCalls, saveCallsBeforeUnknownSelection);
      await clickButton("Cancel", "profile.close.cancel");

      await clickButton("Discard", "profile.discard");
      await renderer.screen.waitForText(/Changes discarded/u);
      assert.deepEqual(
        { ...peer.resolveDraft(target.id).sections.authReferences.values },
        {
          credentialReference: second.credentialReference,
          modelReference: second.modelReference,
        },
      );
      const otherAfterDiscard = await peer.loadDraft(other.id);
      assert.deepEqual(
        otherAfterDiscard.sections.authReferences.values,
        otherBefore.sections.authReferences.values,
      );
      assert.equal(peer.hasUnsavedChanges(target.id), false);

      await clickProviderChoice(first.label);
      await renderer.screen.waitForText(/Selected: Primary configured provider/u);
      await clickButton("Use configured provider", "profile.authReferences.binding.use");
      await renderer.screen.waitForText(/Primary configured provider selected · Save to publish/u);
      await clickButton("Save", "profile.save");
      await renderer.screen.waitForText(/Saved/u);
      assert.equal(saveDraftCalls, saveCallsBeforeUnknownSelection + 1);
      assert.deepEqual(
        { ...peer.resolveDraft(target.id).sections.authReferences.values },
        {
          credentialReference: first.credentialReference,
          modelReference: first.modelReference,
        },
      );
      const otherAfterRecoverySave = await peer.loadDraft(other.id);
      assert.deepEqual(
        otherAfterRecoverySave.sections.authReferences.values,
        otherBefore.sections.authReferences.values,
      );
      assert.equal(providerRequests, 0);
    } finally {
      if (renderer) assert.equal(renderer.dispose().ok, true);
      workspace?.source.dispose();
      await connection?.close().catch(() => undefined);
      if (application) {
        await application.waitForActiveDispatches();
        await application.close();
      }
    }
  },
);

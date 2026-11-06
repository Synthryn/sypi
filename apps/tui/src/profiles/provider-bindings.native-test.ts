import { prepareReactSurfaces } from "./react.native-helper.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type {
  ComponentTestRenderer,
  ComponentTestResult,
  ComponentTestScreenMatch,
} from "@sytui/testing";
import type { InputInteractionReceipt } from "@sytui/host-node";
import { createElement } from "react";
import { baseCommandId } from "../../../../tests/helpers/action-spy.ts";
import { renderNode } from "../../../../tests/helpers/react-view.ts";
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
import { prepareFullPresentation } from "../presentation/select.ts";
await prepareFullPresentation();
await prepareReactSurfaces();

function assertProviderBindingChoiceCommand(commandId: string | undefined): void {
  const base = "profile.authReferences.binding.choose";
  assert.ok(
    commandId === base || commandId?.startsWith(`${base}@`),
    `Unexpected provider-binding choice command: ${commandId ?? "missing"}`,
  );
}

async function providerCompletion<T>(request: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} did not settle within 5000ms`)), 5000);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

void test(
  "configured provider bindings change only the saved profile",
  { timeout: 100_000 },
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
    // Both configured bindings address the same fixture account and model.
    const providerChoice = Object.assign(Object.create(null), {
      kind: "core",
      bindingId: "b70dfbe5a2232c53f85eab58d31dd279b61130b3036de3f125c981e26203cf92",
    });
    let application: PrivateRuntimeApplication | undefined;
    let connection: PrivateLocalConnection | undefined;
    let workspace: ReturnType<typeof createClientWorkspace> | undefined;
    let renderer: ComponentTestRenderer | undefined;
    const consumerRequests: Array<{
      profileId: string;
      port: string;
      completion: string;
      result?: unknown;
      error?: string;
      generation?: number;
      expectedGuard?: unknown;
    }> = [];
    const requestObservers: Promise<void>[] = [];
    let consumerFailure = false;
    let primaryFailure: unknown;
    const cleanupFailures: unknown[] = [];
    function observe<T>(
      profileId: string,
      port: string,
      request: Promise<T>,
      metadata?: { generation: number; expectedGuard: unknown },
    ): Promise<T> {
      const observation: (typeof consumerRequests)[number] = {
        profileId,
        port,
        completion: "pending",
        ...metadata,
      };
      consumerRequests.push(observation);
      requestObservers.push(
        request.then(
          (result) => {
            observation.completion = "fulfilled";
            observation.result = result;
            return undefined;
          },
          (cause: unknown) => {
            observation.completion = "rejected";
            observation.error =
              cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
          },
        ),
      );
      return request;
    }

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
      let saveProfileEditorCalls = 0;
      let openGeneration = 0;
      let currentOpen:
        | {
            generation: number;
            profileId: string;
            request: ReturnType<typeof peer.openProfileEditor>;
          }
        | undefined;
      const consumerLists: Array<{
        open: typeof currentOpen;
        request: ReturnType<typeof peer.listProviderBindings>;
      }> = [];
      const listEntryListeners = new Set<() => void>();
      const openEntryListeners = new Set<() => void>();
      const editorPeer = {
        ...peer,
        openProfileEditor: (...args: Parameters<typeof peer.openProfileEditor>) => {
          const generation = ++openGeneration;
          const request = observe(args[0], "openProfileEditor", peer.openProfileEditor(...args), {
            generation,
            expectedGuard: args[1] ?? null,
          });
          currentOpen = { generation, profileId: args[0], request };
          const listeners = Array.from(openEntryListeners);
          for (const listener of listeners) listener();
          return request;
        },
        listProviderBindings: () => {
          const request = observe(
            currentOpen?.profileId ?? target.id,
            "listProviderBindings (global result for this target consumer)",
            peer.listProviderBindings(),
          );
          consumerLists.push({ open: currentOpen, request });
          const listeners = Array.from(listEntryListeners);
          for (const listener of listeners) listener();
          return request;
        },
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
        async saveProfileEditor(...args: Parameters<typeof peer.saveProfileEditor>) {
          saveProfileEditorCalls++;
          assert.equal(args[0], target.id);
          assert.equal(args[1].profileId, target.id);
          const saved = await peer.saveProfileEditor(...args);
          assert.ok("result" in saved);
          assert.equal(saved.result.status, "saved");
          assert.equal(saved.result.editorState?.guard, null);
          return saved;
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
      renderer = renderNode(createElement(workspace.Frame), {
        viewport: { columns: 80, rows: 40 },
        actions: workspace.actions,
        keymap: workspace.keymap,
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
        assert.equal(baseCommandId(result.value.command?.commandId), commandId);
        assert.equal(result.value.pointer?.activated, true);
        await currentRenderer.user.idle();
      }

      async function joinCurrentOpen(afterGeneration: number): Promise<void> {
        const isCurrent = () =>
          currentOpen !== undefined &&
          currentOpen.generation > afterGeneration &&
          currentOpen.profileId === target.id;
        let entryListener: (() => void) | undefined;
        try {
          await providerCompletion(
            new Promise<void>((resolve) => {
              entryListener = () => {
                if (isCurrent()) resolve();
              };
              openEntryListeners.add(entryListener);
              entryListener();
            }),
            `current editor open entry after generation ${afterGeneration}`,
          );
        } finally {
          if (entryListener) openEntryListeners.delete(entryListener);
        }
        const entered = currentOpen;
        assert.ok(entered && entered.generation > afterGeneration);
        assert.equal(entered.profileId, target.id);
        const reply = await providerCompletion(
          entered.request,
          `editor open generation ${entered.generation}`,
        );
        assert.equal(currentOpen, entered, "editor open owner changed during readback");
        assert.ok("result" in reply);
        assert.equal(reply.result.status, "opened");
        assert.ok(reply.result.editorState?.guard);
        assert.equal(peer.getProfileEditorState(target.id)?.guard?.profileId, target.id);
        if (!renderer) throw new Error("native profile editor is unavailable");
        await renderer.user.idle();
      }

      async function joinProviderChoices(afterGeneration: number): Promise<void> {
        const findCurrent = () =>
          consumerLists.find(
            ({ open }) =>
              open !== undefined &&
              open.generation > afterGeneration &&
              open.profileId === target.id,
          );
        let entryListener: (() => void) | undefined;
        try {
          await providerCompletion(
            new Promise<void>((resolve) => {
              entryListener = () => {
                if (findCurrent()) resolve();
              };
              listEntryListeners.add(entryListener);
              entryListener();
            }),
            `provider consumer list entry after open generation ${afterGeneration}`,
          );
        } finally {
          if (entryListener) listEntryListeners.delete(entryListener);
        }
        const entry = findCurrent();
        assert.ok(entry?.open);
        assert.equal(
          entry.open,
          currentOpen,
          "provider list must belong to the current editor open",
        );
        const openedReply = await providerCompletion(entry.open.request, "current editor open");
        assert.ok("result" in openedReply);
        assert.equal(openedReply.result.status, "opened");
        assert.ok(openedReply.result.editorState?.guard);
        assert.equal(peer.getProfileEditorState(target.id)?.guard?.profileId, target.id);
        await providerCompletion(
          entry.request,
          `provider list for open generation ${entry.open.generation}`,
        );
        assert.equal(
          entry.open,
          currentOpen,
          "provider list owner changed while awaiting completion",
        );
        if (!renderer) throw new Error("native profile editor is unavailable");
        await renderer.user.idle();
      }

      await clickButton("Profiles", "workspace.profiles");
      await renderer.screen.waitForText(
        new RegExp(`Profile: ${target.label}.*ID: ${target.id}`, "u"),
      );
      assert.ok(renderer.screen.captureText().includes(target.id));
      await joinCurrentOpen(0);
      await renderer.screen.waitFor(
        () =>
          renderer?.screen.getByRole("button", { name: "Show authentication controls" }).node?.state
            .disabled === false,
      );
      await clickButton("Show authentication controls", "profile.section.toggle");
      await joinProviderChoices(0);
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
        // The editor has ~35 tab stops before the choices, including the settings viewport.
        for (let attempt = 0; attempt < 48; attempt++) {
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
          providerChoice,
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

      await clickButton("Save ALL profile changes", "profile.save");
      await renderer.screen.waitForText(/Saved/u);
      assert.equal(saveProfileEditorCalls, 1);
      assert.equal(peer.getProfileEditorState(target.id)?.guard, null);
      assert.equal(peer.hasUnsavedChanges(target.id), false);
      assert.deepEqual(
        { ...peer.resolveDraft(target.id).sections.authReferences.values },
        {
          credentialReference: second.credentialReference,
          modelReference: second.modelReference,
          providerChoice,
        },
      );
      const otherAfterSave = await peer.loadDraft(other.id);
      assert.deepEqual(
        otherAfterSave.sections.authReferences.values,
        otherBefore.sections.authReferences.values,
      );

      const generationBeforeUnknownSelection = openGeneration;
      await clickButton("Open profile editor", "profile.editor.open");
      await joinProviderChoices(generationBeforeUnknownSelection);
      await renderer.screen.waitForText(/Temporary preview/u);
      await focusProviderChoice(first.label);
      const keyboardSelection = await renderer.user.keyboard({ key: "Enter" });
      if (!keyboardSelection.ok)
        throw new Error(`${keyboardSelection.error.code}: keyboard selection failed`);
      assert.equal(keyboardSelection.value.route, "keyboard");
      assertProviderBindingChoiceCommand(keyboardSelection.value.command?.commandId);
      assert.equal(keyboardSelection.value.keyboard?.handled, true);
      await renderer.user.idle();
      await renderer.screen.waitForText(/Selected: Primary configured provider/u);
      const saveCallsBeforeUnknownSelection = saveProfileEditorCalls;
      loseNextProviderSelectionResponse = true;
      await clickButton("Use configured provider", "profile.authReferences.binding.use");
      await renderer.screen.waitForText(
        /Profile outcome unknown · explicit draft readback required/u,
      );
      assert.deepEqual(
        { ...peer.resolveDraft(target.id).sections.authReferences.values },
        {
          credentialReference: first.credentialReference,
          modelReference: first.modelReference,
          providerChoice,
        },
      );
      assert.equal(peer.hasUnsavedChanges(target.id), true);
      assert.equal(
        renderer.screen.getByRole("button", { name: "Save ALL profile changes" }).node?.state
          .disabled,
        true,
      );
      for (const name of ["Save ALL profile changes", "Discard ALL profile changes"]) {
        const guardBeforeRefusal = peer.getProfileEditorState(target.id)?.guard;
        assert.ok(guardBeforeRefusal);
        const targetButton: ComponentTestScreenMatch = renderer.screen.getByRole("button", {
          name,
        });
        assert.equal(targetButton.node?.state.disabled, true);
        const refused: ComponentTestResult<InputInteractionReceipt> =
          await renderer.user.clickTarget(targetButton);
        assert.ok(refused.ok);
        // A disabled button is click-through: the press lands on its inert row, never on the button.
        assert.notEqual(refused.value.pointer?.targetId?.toString(), targetButton.nodeId);
        assert.equal(refused.value.command, null);
        await renderer.user.idle();
        assert.equal(saveProfileEditorCalls, saveCallsBeforeUnknownSelection);
        assert.deepEqual(peer.getProfileEditorState(target.id)?.guard, guardBeforeRefusal);
      }
      const generationBeforeReadback = openGeneration;
      await clickButton("Read back draft", "profile.editor.readback");
      await joinCurrentOpen(generationBeforeReadback);
      await renderer.screen.waitForText(/Profile draft read back · review ALL changes/u);
      assert.equal(saveProfileEditorCalls, saveCallsBeforeUnknownSelection);

      await clickButton("Discard ALL profile changes", "profile.discard");
      await renderer.screen.waitForText(/Discarded ALL profile changes/u);
      assert.equal(peer.getProfileEditorState(target.id)?.guard, null);
      assert.deepEqual(
        { ...peer.resolveDraft(target.id).sections.authReferences.values },
        {
          credentialReference: second.credentialReference,
          modelReference: second.modelReference,
          providerChoice,
        },
      );
      const otherAfterDiscard = await peer.loadDraft(other.id);
      assert.deepEqual(
        otherAfterDiscard.sections.authReferences.values,
        otherBefore.sections.authReferences.values,
      );
      assert.equal(peer.hasUnsavedChanges(target.id), false);

      const generationBeforeRecoverySave = openGeneration;
      await clickButton("Open profile editor", "profile.editor.open");
      await joinProviderChoices(generationBeforeRecoverySave);
      await renderer.screen.waitForText(/Temporary preview/u);
      await clickProviderChoice(first.label);
      await renderer.screen.waitForText(/Selected: Primary configured provider/u);
      await clickButton("Use configured provider", "profile.authReferences.binding.use");
      await renderer.screen.waitForText(/Primary configured provider selected · Save to publish/u);
      await clickButton("Save ALL profile changes", "profile.save");
      await renderer.screen.waitForText(/Saved/u);
      assert.equal(saveProfileEditorCalls, saveCallsBeforeUnknownSelection + 1);
      assert.equal(peer.getProfileEditorState(target.id)?.guard, null);
      assert.deepEqual(
        { ...peer.resolveDraft(target.id).sections.authReferences.values },
        {
          credentialReference: first.credentialReference,
          modelReference: first.modelReference,
          providerChoice,
        },
      );
      const otherAfterRecoverySave = await peer.loadDraft(other.id);
      assert.deepEqual(
        otherAfterRecoverySave.sections.authReferences.values,
        otherBefore.sections.authReferences.values,
      );
      assert.equal(providerRequests, 0);
    } catch (cause) {
      consumerFailure = true;
      primaryFailure = cause;
      const providerControl = renderer?.screen.queryByRole("button", {
        name: "Use configured provider",
      });
      const diagnostic = JSON.stringify({
        failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
        consumerRequests: consumerRequests.slice(-8),
        viewport: renderer ? { columns: renderer.frame.columns, rows: renderer.frame.rows } : null,
        authSection:
          renderer?.screen.queryByRole("button", { name: "Show authentication controls" })?.name ??
          null,
        providerControl: providerControl
          ? {
              nodeId: providerControl.nodeId,
              bounds: providerControl.node?.bounds,
              state: providerControl.node?.state,
            }
          : null,
        frame: renderer?.screen.captureText().slice(0, 4096) ?? null,
      });
      context.diagnostic(
        diagnostic.length > 12000 ? `${diagnostic.slice(0, 12000)} [truncated]` : diagnostic,
      );
    } finally {
      async function cleanup(label: string, action: () => unknown): Promise<void> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            Promise.resolve().then(action),
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(
                () => reject(new Error(`${label} did not settle within 2000ms`)),
                2000,
              );
            }),
          ]);
        } catch (cause) {
          cleanupFailures.push(cause);
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      }
      await cleanup("renderer disposal", () => {
        if (renderer) assert.equal(renderer.dispose().ok, true);
      });
      await cleanup("workspace disposal", () => workspace?.dispose());
      // Closing the transport rejects pending RPCs; observation must not prevent that close.
      await cleanup("connection close", () => connection?.close());
      await cleanup("runtime dispatch drain", () => application?.waitForActiveDispatches());
      await cleanup("runtime close", () => application?.close());
      const observerSnapshot = Array.from(requestObservers);
      await cleanup("consumer observation drain", async () => {
        const observationResults = await Promise.allSettled(observerSnapshot);
        for (const observation of observationResults)
          if (observation.status === "rejected") cleanupFailures.push(observation.reason);
      });
      if (consumerFailure) {
        const completed = JSON.stringify({
          phase: "consumer requests after bounded cleanup and observation drain attempt",
          consumerRequests: consumerRequests.slice(-8),
        });
        context.diagnostic(
          completed.length > 12000 ? `${completed.slice(0, 12000)} [truncated]` : completed,
        );
      }
    }
    if (consumerFailure && cleanupFailures.length === 0) throw primaryFailure;
    if (cleanupFailures.length > 0)
      throw new AggregateError(
        consumerFailure ? [primaryFailure, ...cleanupFailures] : cleanupFailures,
        "Provider fixture failed or cleanup did not complete",
      );
  },
);

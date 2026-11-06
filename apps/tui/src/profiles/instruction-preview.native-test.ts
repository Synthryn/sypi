import { prepareReactSurfaces } from "./react.native-helper.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { testRender } from "@sytui/testing";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { createProfileEditor, type ProfileEditorPeer } from "./editor.tsx";
await prepareReactSurfaces();

void test(
  "instruction preview renders permitted snapshots and rejects stale delivery",
  { timeout: 80_000 },
  async (context) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sp-"));
    const stateDirectory = join(temporary, "s");
    const workspaceDirectory = join(temporary, "w");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    const credential = "synthetic-preview-private-key";
    let providerCalls = 0;
    const application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: {
        kind: "responses",
        label: "Preview control",
        credentialReference: "credential",
        modelReference: "model-reference",
        selection: { accountId: "account", apiKey: credential, model: "model" },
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
    let editor: ReturnType<typeof createProfileEditor> | undefined;
    let view: ReturnType<typeof testRender> | undefined;
    let pending = Promise.resolve();
    let release: (() => void) | undefined;
    let entered: (() => void) | undefined;
    let hold = false;
    let owner = "first-transport";
    let loaded = Promise.resolve();
    context.signal.addEventListener(
      "abort",
      () => {
        release?.();
      },
      { once: true },
    );
    try {
      const opened = await peer.openWorkspace();
      const identity = opened.runtime.profile;
      const original = "Keep the current draft wording.";
      await peer.loadDraft(identity.id);
      await peer.setInstructionsText(identity.id, original);
      const editorPeer: ProfileEditorPeer = {
        ...peer,
        loadDraft(profileId) {
          const result = peer.loadDraft(profileId);
          loaded = result.then(() => undefined);
          return result;
        },
        async previewInstructions(profileId) {
          const result = await peer.previewInstructions?.(profileId);
          assert.ok(result);
          if (hold)
            await new Promise<void>((resolve) => {
              release = resolve;
              entered?.();
            });
          return result;
        },
      };
      editor = createProfileEditor(
        identity,
        editorPeer,
        () => {},
        undefined,
        undefined,
        () => true,
        undefined,
        undefined,
        undefined,
        () => owner,
      );
      view = renderView(editor.source, {
        viewport: { columns: 100, rows: 50 },
        actions: {
          "profile.instructions.section": () => editor?.showInstructionsControls(),
          "profile.instructions.preview": () => {
            pending = editor?.previewInstructions() ?? Promise.resolve();
          },
          "profile.instructions.preview.close": () => editor?.closeInstructionPreview(),
          "profile.instructions.preview.scroll": (input) => editor?.scrollInstructionPreview(input),
        },
      });
      await loaded;
      await editor.source.whenIdle();
      await view.user.idle();
      await waitForNativeWorkspace(
        editor.source,
        view,
        () => editor?.appearancePreview() !== undefined,
        "profile draft loaded",
      );
      // The Settings shell shows one section at a time; the preview button lives in General.
      editor.showShellSection("general");
      await editor.source.whenIdle();
      await view.user.idle();
      async function click(name: string) {
        if (!view) throw new Error("view unavailable");
        const target = view.screen.getByRole("button", { name });
        const bounds = target.node?.bounds;
        assert.ok(bounds);
        assert.ok(
          bounds.column >= 0 &&
            bounds.row >= 0 &&
            bounds.width > 0 &&
            bounds.height > 0 &&
            bounds.column + bounds.width <= view.frame.columns &&
            bounds.row + bounds.height <= view.frame.rows,
        );
        assert.ok((await view.user.clickTarget(target)).ok);
        assert.ok((await view.user.idle()).ok);
      }
      await click("Preview composed instructions");
      await pending;
      await view.user.idle();
      assert.ok(view.native.acknowledgement.accepted);
      assert.match(view.screen.captureText(), /Current draft\/configuration snapshot/u);
      assert.match(view.screen.captureText(), /Not an admitted task or a future request/u);
      assert.ok(view.screen.captureText().includes(original));
      assert.match(view.screen.captureText(), /Settings revision/u);
      assert.match(view.screen.captureText(), /profile-instructions/u);
      assert.equal(peer.resolveDraft(identity.id).sections.instructions.values["text"], original);
      assert.equal(peer.hasUnsavedChanges(identity.id), true);
      assert.equal(providerCalls, 0);
      assert.deepEqual((await peer.openWorkspace()).snapshotFrame, opened.snapshotFrame);
      assert.ok((await view.user.resize({ columns: 40, rows: 24 })).ok);
      await view.user.idle();
      await click("Back to instructions");
      await click("Preview composed instructions");
      await pending;
      await view.user.idle();
      assert.ok(view.screen.captureText().includes(original));
      await click("Back to instructions");
      assert.ok((await view.user.resize({ columns: 100, rows: 50 })).ok);
      await view.user.idle();
      const overflowing = Array.from(
        { length: 40 },
        (_, index) => `Instruction row ${index}: Keep text.`,
      ).join("\n");
      await peer.setInstructionsText(identity.id, overflowing);
      await view.user.idle();
      await click("Preview composed instructions");
      await pending;
      await view.user.idle();
      assert.ok((await view.user.resize({ columns: 40, rows: 24 })).ok);
      await view.user.idle();
      const region = view.screen.getByRole("region", { name: "Composed instructions viewport" });
      assert.ok((await view.user.clickTarget(region)).ok);
      await view.user.idle();
      view.screen.assertFocus(region.nodeId);
      const geometry = () => {
        const placement = view?.native.applied.geometry?.placements.find(
          (value) => value.node === region.nodeId,
        );
        assert.ok(placement);
        return placement;
      };
      const maximum = geometry().scrollExtent.height - geometry().contentRect.height;
      assert.ok(maximum > 0 && maximum < 128);
      const down = await view.user.keyboard({ key: "ArrowDown" });
      assert.ok(down.ok);
      assert.equal(down.value.command?.commandId, "profile.instructions.preview.scroll");
      await view.user.idle();
      assert.equal(geometry().scrollOffset.rows, 1);
      for (let step = 1; step < maximum; step++) {
        assert.ok((await view.user.keyboard({ key: "ArrowDown" })).ok);
        await view.user.idle();
      }
      assert.equal(geometry().scrollOffset.rows, maximum);
      assert.ok((await view.user.resize({ columns: 100, rows: 50 })).ok);
      await view.user.idle();
      const wide = geometry();
      const wideMaximum = wide.scrollExtent.height - wide.contentRect.height;
      assert.ok(wideMaximum > 0 && wideMaximum < maximum);
      assert.equal(wide.scrollOffset.rows, wideMaximum);
      assert.ok((await view.user.keyboard({ key: "ArrowUp" })).ok);
      await view.user.idle();
      assert.equal(geometry().scrollOffset.rows, wideMaximum - 1);
      await click("Back to instructions");
      await peer.setInstructionsText(identity.id, credential);
      await click("Preview composed instructions");
      await pending;
      await view.user.idle();
      assert.match(view.screen.captureText(), /Instruction preview unavailable/u);
      assert.ok(!view.screen.captureText().includes(credential));
      assert.ok(!view.screen.captureText().includes(workspaceDirectory));
      delete editorPeer.previewInstructions;
      await click("Preview composed instructions");
      await pending;
      await view.user.idle();
      assert.match(view.screen.captureText(), /Instruction preview unavailable/u);
      editorPeer.previewInstructions = async () => {
        throw new Error(`${workspaceDirectory}/${credential}`);
      };
      await click("Preview composed instructions");
      await pending;
      await view.user.idle();
      assert.match(view.screen.captureText(), /Instruction preview refused or unavailable/u);
      assert.ok(!view.screen.captureText().includes(credential));
      assert.ok(!view.screen.captureText().includes(workspaceDirectory));
      await peer.setInstructionsText(identity.id, original);
      editorPeer.previewInstructions = async (profileId) => {
        const result = await peer.previewInstructions?.(profileId);
        assert.ok(result);
        if (hold)
          await new Promise<void>((resolve) => {
            release = resolve;
            entered?.();
          });
        return result;
      };
      for (const boundary of ["close", "transport", "profile", "dispose"] as const) {
        assert.ok(editor);
        hold = true;
        const arrival = new Promise<void>((resolve) => {
          entered = resolve;
        });
        // Dispatch awaits the action's promise, so the click settles only once the preview is released.
        const clicking = click("Preview composed instructions");
        await arrival;
        if (boundary === "close") editor.closeInstructionPreview();
        else if (boundary === "transport") {
          owner = "replacement-transport";
          editor.invalidateInstructionPreview();
        } else if (boundary === "profile") {
          const second = await peer.createProfile("Other preview profile");
          assert.equal(second.status, "created");
          if (second.status !== "created") throw new Error("profile unavailable");
          editor.updateSelectedProfile({
            id: second.profile.id,
            label: second.profile.displayName,
          });
          await loaded;
          await waitForNativeWorkspace(
            editor.source,
            view,
            () => editor?.appearancePreview()?.profileId === second.profile.id,
            "replacement profile loaded",
          );
        } else {
          editor.dispose();
          editor = undefined;
        }
        release?.();
        await clicking;
        await pending;
        if (boundary !== "dispose") {
          await view.user.idle();
          assert.doesNotMatch(view.screen.captureText(), /Snapshot only/u);
          if (boundary === "profile") editor?.showInstructionsControls();
          await view.user.idle();
        }
      }
      assert.equal(providerCalls, 0);
      assert.equal(peer.resolveDraft(identity.id).sections.instructions.values["text"], original);
      assert.deepEqual((await peer.openWorkspace()).snapshotFrame, opened.snapshotFrame);
    } finally {
      release?.();
      await pending;
      view?.dispose();
      editor?.dispose();
      await connection.close();
      await application.close();
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { testRender } from "@sytui/testing";
import { openPrivateProfileStore } from "../../packages/runtime/src/profiles/private-store.ts";
import {
  runPrivateNativeApplication,
  type PrivateNativeWorkspace,
} from "../../apps/tui/src/main.tsx";
import { createPrivateProviderFixture } from "../fixtures/private-provider.ts";

async function waitForWorkspace(
  workspace: PrivateNativeWorkspace,
  renderer: ReturnType<typeof testRender>,
  ready: () => boolean,
  description: string,
): Promise<void> {
  if (ready()) return;
  await new Promise<void>((resolve, reject) => {
    let checking = false;
    let settled = false;
    let unsubscribe: (() => void) | undefined;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      unsubscribe?.();
      if (error) reject(error);
      else resolve();
    };
    const check = (): void => {
      if (settled || checking) return;
      checking = true;
      void renderer.user.idle().then(
        (idle) => {
          checking = false;
          if (!idle.ok) {
            finish(new Error(`native renderer idle failed: ${idle.error.received.join(", ")}`));
          } else if (ready()) {
            finish();
          }
          return null;
        },
        (cause: unknown) => {
          checking = false;
          finish(cause instanceof Error ? cause : new Error(String(cause)));
          return null;
        },
      );
    };
    const timeout = setTimeout(
      () => finish(new Error(`${description} did not occur\n${renderer.screen.captureText()}`)),
      5_000,
    );
    unsubscribe = workspace.source.subscribe(check);
    check();
  });
}

test("socket loss disables stale controls and keeps drafts", { timeout: 15_000 }, async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-disconnect-"));
  const workspaceDirectory = join(temporary, "workspace");
  const stateDirectory = join(temporary, "private-state");
  const allowedDirectory = join(workspaceDirectory, "allowed");
  const file = join(allowedDirectory, "notes.txt");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(allowedDirectory, { mode: 0o700 });
  writeFileSync(file, "before\n", { mode: 0o600 });

  const provider = createPrivateProviderFixture();
  try {
    await runPrivateNativeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
      grants: [{ id: "fixture-files", directory: "allowed", operations: ["read", "edit"] }],
      runUi: async (workspace, runtime) => {
        if (!runtime) throw new Error("disconnect test requires an owned runtime");
        const renderer = testRender(workspace.source, {
          viewport: { columns: 100, rows: 42 },
          actions: workspace.actions,
        });
        try {
          assert.equal(renderer.native.acknowledgement.accepted, true);
          const profileId = workspace.session.snapshot?.profile.id;
          assert.ok(profileId);
          assert.equal(workspace.session.snapshot?.connection, "connected");

          const composer = renderer.screen.getByRole("textbox", { name: "Message input" });
          assert.equal(composer.node?.state.disabled, false);
          assert.equal(
            renderer.screen.getByRole("button", { name: "send" }).node?.state.disabled,
            false,
          );
          assert.equal((await renderer.user.clickTarget(composer)).ok, true);
          assert.equal((await renderer.user.text("Keep this unsent message.")).ok, true);
          await renderer.user.idle();
          assert.match(renderer.screen.captureText(), /Keep this unsent message\./u);

          const profileTab = renderer.screen.getByRole("button", { name: "Profiles" });
          assert.equal((await renderer.user.clickTarget(profileTab)).ok, true);
          const profileName = renderer.screen.getByRole("textbox", { name: "New profile name" });
          assert.equal((await renderer.user.clickTarget(profileName)).ok, true);
          assert.equal((await renderer.user.text("Create while connected")).ok, true);
          const create = renderer.screen.getByRole("button", { name: "Create profile" });
          assert.equal(create.node?.state.disabled, false);
          assert.equal((await renderer.user.clickTarget(create)).ok, true);
          await waitForWorkspace(
            workspace,
            renderer,
            () =>
              workspace.session.snapshot?.profile.id !== profileId &&
              renderer.screen.getByRole("button", { name: "Save" }).node?.state.disabled === false,
            "connected profile creation and load",
          );
          const selectedProfileId = workspace.session.snapshot?.profile.id;
          assert.ok(selectedProfileId);
          assert.equal(workspace.session.snapshot?.connection, "connected");

          const offlineDraft = renderer.screen.getByRole("textbox", { name: "New profile name" });
          assert.equal((await renderer.user.clickTarget(offlineDraft)).ok, true);
          assert.equal((await renderer.user.text("Keep this profile draft.")).ok, true);
          await renderer.user.idle();
          assert.match(renderer.screen.captureText(), /Keep this profile draft\./u);
          const profilesBeforeLoss = openPrivateProfileStore({
            stateDirectory,
            workspaceDirectory,
          }).listProfiles();
          const originalFile = readFileSync(file, "utf8");
          assert.equal(provider.requests(), 0);

          await runtime.close();
          await waitForWorkspace(
            workspace,
            renderer,
            () => workspace.session.snapshot?.connection === "disconnected",
            "owned socket loss",
          );
          assert.equal(workspace.session.snapshot?.profile.id, selectedProfileId);
          assert.equal(workspace.session.snapshot?.connection, "disconnected");

          const offlineCreate = renderer.screen.getByRole("button", { name: "Create profile" });
          const offlineSave = renderer.screen.getByRole("button", { name: "Save" });
          const offlineDelete = renderer.screen.getByRole("button", { name: "Delete profile" });
          assert.equal(offlineCreate.node?.state.disabled, true);
          assert.equal(offlineSave.node?.state.disabled, true);
          assert.equal(offlineDelete.node?.state.disabled, true);
          assert.equal(
            renderer.screen.getByRole("textbox", { name: "New profile name" }).node?.state.disabled,
            true,
          );
          assert.match(renderer.screen.captureText(), /Keep this profile draft\./u);

          await Promise.resolve(workspace.actions["profile.create"]?.());
          await Promise.resolve(workspace.actions["profile.save"]?.());
          await Promise.resolve(workspace.actions["profile.delete.request"]?.());
          await Promise.resolve(workspace.actions["approval.approve"]?.());
          await Promise.resolve(workspace.actions["approval.deny"]?.());
          await Promise.resolve(workspace.actions["workspace.stop"]?.());
          await Promise.resolve(workspace.actions["message.submit"]?.());

          const profilesAfterLoss = openPrivateProfileStore({
            stateDirectory,
            workspaceDirectory,
          }).listProfiles();
          assert.deepEqual(profilesAfterLoss, profilesBeforeLoss);
          assert.equal(readFileSync(file, "utf8"), originalFile);
          assert.equal(provider.requests(), 0);

          const sessionTab = renderer.screen.getByRole("button", { name: "Session" });
          assert.equal((await renderer.user.clickTarget(sessionTab)).ok, true);
          await renderer.user.idle();
          const preservedComposer = renderer.screen.getByRole("textbox", { name: "Message input" });
          assert.equal(preservedComposer.node?.state.disabled, true);
          assert.match(renderer.screen.captureText(), /Keep this unsent message\./u);
          assert.match(renderer.screen.captureText(), /Disconnected · draft kept/u);
          assert.equal(
            renderer.screen.getByRole("button", { name: "send" }).node?.state.disabled,
            true,
          );
          assert.equal(workspace.session.snapshot?.profile.id, selectedProfileId);
        } finally {
          renderer.dispose();
        }
      },
    });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

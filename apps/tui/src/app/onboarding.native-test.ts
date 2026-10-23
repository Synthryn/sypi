import { inspect } from "node:util";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { testRender } from "@sytui/testing";
import { runPrivateNativeApplication } from "../main.tsx";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { openPrivateProfileStore } from "../../../../packages/runtime/src/profiles/private-store.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";

for (const presentation of ["full", "minimal"] as const) {
  void test(
    `${presentation} guided first run selects model references settings grants and remembers profile`,
    { timeout: 40_000 },
    async () => {
      const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-onboarding-native-"));
      const stateDirectory = join(root, "state"),
        workspaceDirectory = join(root, "workspace");
      mkdirSync(stateDirectory, { mode: 0o700 });
      mkdirSync(workspaceDirectory, { mode: 0o700 });
      let selectedId = "";
      const provider = {
        kind: "responses" as const,
        label: "Configured account",
        credentialReference: "onboarding-account",
        modelReference: "onboarding-model",
        selection: {
          accountId: "onboarding-account",
          apiKey: "synthetic-onboarding-secret",
          model: "onboarding-model",
        },
        fetcher: async () => {
          throw new Error("No provider request expected during setup");
        },
      };
      try {
        await runPrivateNativeApplication({
          stateDirectory,
          workspaceDirectory,
          presentation,
          provider,
          runUi: async (workspace, runtime) => {
            assert.ok(runtime);
            const renderer = testRender(
              { ...workspace.source, dispose() {} },
              { viewport: { columns: 100, rows: 32 }, actions: workspace.actions },
            );
            const text = () => renderer.screen.captureText().replace(/\s+/gu, " ");
            const wait = (predicate: () => boolean, label: string) =>
              waitForNativeWorkspace(workspace, renderer, predicate, label);
            async function click(name: string) {
              await wait(() => {
                const target = renderer.screen.getByRole("button", { name }).node;
                return !!target && !target.state.disabled;
              }, `${name} ready`);
              const result = await renderer.user.clickTarget(
                renderer.screen.getByRole("button", { name }),
              );
              assert.ok(result.ok, `Native click failed: ${name} ${inspect(result)}\n${text()}`);
              await renderer.user.idle();
            }
            try {
              await renderer.user.idle();
              assert.match(text(), /Choose your first profile/u);
              for (const label of [
                "General",
                "Review",
                "Planning",
                "Blank",
                "Import file",
                "Jump right in",
              ])
                assert.ok(renderer.screen.getByRole("button", { name: label }).node);
              await click("General");
              await wait(() => text().includes("Choose a configured provider"), "model step");
              await click("Choose model");
              await wait(() => text().includes("Configured account"), "configured models");
              await click("Next destination");
              await click("Use destination in draft");
              await wait(
                () =>
                  text().includes("draft") &&
                  !renderer.screen.getByRole("button", { name: "Use destination in draft" }).node
                    ?.state.disabled,
                "model draft acknowledgement",
              );
              await click("Close");
              await click("Continue to credentials");
              assert.match(text(), /runtime memory/u);
              assert.match(text(), /does not save the key to disk/u);
              assert.doesNotMatch(text(), /synthetic-onboarding-secret/u);
              await click("Continue to common settings");
              await click("Always ask");
              await wait(() => text().includes("Approval mode: Always ask"), "approval mode");
              await click("Dark theme");
              await wait(() => text().includes("Theme: dark"), "theme selection");
              await click("Continue to starter grants");
              assert.match(text(), /Risk:/u);
              assert.match(text(), /Effective local grants: none until explicit confirmation/u);
              const connection = await connectPrivateLocalService({
                socketPath: runtime.socketPath,
                credentialPath: runtime.credentialPaths.user,
              });
              try {
                const peer = createRemoteProfilePeer(connection);
                selectedId = (await peer.openWorkspace()).runtime.profile.id;
                assert.deepEqual((await peer.listProfileGrants(selectedId)).grants, []);
                await click("Confirm starter grants");
                await wait(() => text().includes("Starter grants confirmed"), "grant confirmation");
                assert.equal((await peer.listProfileGrants(selectedId)).grants.length, 2);
                await click("Finish setup");
                await wait(() => !text().includes("Welcome to SyPi"), "session entry");
                const draft = await peer.loadDraft(selectedId);
                assert.equal(draft.sections.appearance.values["theme"], "dark");
                assert.equal(
                  draft.sections.authReferences.values["credentialReference"],
                  "onboarding-account",
                );
                assert.equal((await peer.getCommandState()).settings.mode, "always-ask");
              } finally {
                await connection.close();
              }
            } finally {
              assert.ok(renderer.dispose().ok);
            }
          },
        });
        await runPrivateNativeApplication({
          stateDirectory,
          workspaceDirectory,
          presentation,
          provider,
          runUi: async (workspace) => {
            const renderer = testRender(
              { ...workspace.source, dispose() {} },
              { viewport: { columns: 100, rows: 32 }, actions: workspace.actions },
            );
            try {
              await renderer.user.idle();
              assert.doesNotMatch(renderer.screen.captureText(), /Welcome to SyPi/u);
              assert.match(renderer.screen.captureText(), /General/u);
            } finally {
              assert.ok(renderer.dispose().ok);
            }
          },
        });
        assert.ok(
          openPrivateProfileStore({ stateDirectory, workspaceDirectory }).delete(selectedId),
        );
        await runPrivateNativeApplication({
          stateDirectory,
          workspaceDirectory,
          presentation,
          provider,
          runUi: async (workspace) => {
            const renderer = testRender(
              { ...workspace.source, dispose() {} },
              { viewport: { columns: 100, rows: 32 }, actions: workspace.actions },
            );
            try {
              await renderer.user.idle();
              assert.match(renderer.screen.captureText(), /last-used profile was deleted/u);
              assert.match(renderer.screen.captureText(), /no credential binding/u);
              assert.ok(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("button", { name: "Blank" }),
                  )
                ).ok,
              );
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () => renderer.screen.captureText().includes("Choose a configured provider"),
                "fallback choice",
              );
              assert.ok(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("button", { name: "Jump right in" }),
                  )
                ).ok,
              );
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () => !renderer.screen.captureText().includes("Welcome to SyPi"),
                "fallback entry",
              );
            } finally {
              assert.ok(renderer.dispose().ok);
            }
          },
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
}

void test(
  "first run imports an independent file copy and reports invalid imports in both presentations",
  { timeout: 40_000 },
  async () => {
    for (const presentation of ["full", "minimal"] as const) {
      const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-onboarding-import-"));
      const stateDirectory = join(root, "state"),
        workspaceDirectory = join(root, "workspace"),
        file = join(root, "profile.json");
      mkdirSync(stateDirectory, { mode: 0o700 });
      mkdirSync(workspaceDirectory, { mode: 0o700 });
      const document = JSON.stringify({
        format: "sypi-core-profile",
        version: 1,
        appearance: { theme: "dark" },
        instructions: { text: "Imported independent instructions" },
        skills: {},
      });
      writeFileSync(file, document);
      try {
        await runPrivateNativeApplication({
          stateDirectory,
          workspaceDirectory,
          presentation,
          runUi: async (workspace, runtime) => {
            assert.ok(runtime);
            const renderer = testRender(
              { ...workspace.source, dispose() {} },
              { viewport: { columns: 100, rows: 32 }, actions: workspace.actions },
            );
            try {
              await renderer.user.idle();
              assert.ok(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("button", { name: "Import file" }),
                  )
                ).ok,
              );
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () => renderer.screen.captureText().includes("Import failed"),
                "invalid import error",
              );
              assert.match(renderer.screen.captureText(), /sypi-core-profile ve\s*rsion 1/u);
              const input = renderer.screen.getByRole("textbox", { name: "Import file path" });
              assert.ok((await renderer.user.clickTarget(input)).ok);
              assert.ok((await renderer.user.fill(file)).ok);
              assert.ok(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("button", { name: "Import file" }),
                  )
                ).ok,
              );
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () => renderer.screen.captureText().includes("Choose a configured provider"),
                "import success",
              );
              for (let index = 0; index < 4; index++) {
                assert.ok(
                  (
                    await renderer.user.clickTarget(
                      renderer.screen.getByRole("button", { name: "Skip this step" }),
                    )
                  ).ok,
                );
                await renderer.user.idle();
              }
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () => !renderer.screen.captureText().includes("Welcome to SyPi"),
                "skip setup",
              );
              const connection = await connectPrivateLocalService({
                socketPath: runtime.socketPath,
                credentialPath: runtime.credentialPaths.user,
              });
              try {
                const peer = createRemoteProfilePeer(connection),
                  selected = (await peer.openWorkspace()).runtime.profile.id;
                assert.equal(
                  (await peer.loadDraft(selected)).sections.instructions.values["text"],
                  "Imported independent instructions",
                );
                assert.deepEqual((await peer.listProfileGrants(selected)).grants, []);
              } finally {
                await connection.close();
              }
              assert.equal(readFileSync(file, "utf8"), document);
            } finally {
              assert.ok(renderer.dispose().ok);
            }
          },
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  },
);

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderNode } from "../../../../tests/helpers/react-view.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/main.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
await prepareFullPresentation();
await prepareMinimalPresentation();

for (const mode of ["full", "minimal"] as const) {
  void test(
    `${mode} shared palette opens navigates and restores focus by keyboard and pointer`,
    { timeout: 120_000 },
    async () => {
      const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-p-"));
      const stateDirectory = join(directory, "s");
      const workspaceDirectory = join(directory, "w");
      mkdirSync(stateDirectory, { mode: 0o700 });
      mkdirSync(workspaceDirectory, { mode: 0o700 });
      const application = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory,
      });
      const connection = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      const peer = createRemoteProfilePeer(connection);
      let initial = await peer.openWorkspace();
      await peer.loadDraft(initial.runtime.profile.id);
      initial = await peer.openWorkspace();
      try {
        for (const keyboard of [true, false]) {
          for (const [query, label, role, destination] of [
            [
              "@commands Recorded identities",
              "Recorded identities",
              "textbox",
              "Search session titles",
            ],
            ["@commands Profiles", "Profiles", "textbox", "New profile name"],
            ["@settings Profile name", "Profile name", "textbox", "New profile name"],
            ["@commands Plugins", "Plugins", "dialog", "Plugins"],
            ["@commands MCP preferences", "MCP preferences", "dialog", "MCP preferences"],
          ] as const) {
            const workspace = createClientWorkspace({
              presentationMode: mode,
              initialSnapshot: initial.runtime,
              initialSnapshotFrame: initial.snapshotFrame,
              profilePeer: peer,
              sendFrame: async () => {
                throw new Error("Navigation cannot submit a message");
              },
              requestResync: (reason) => {
                throw new Error(reason);
              },
            });
            const renderer = renderNode(createElement(workspace.Frame), {
              viewport: { columns: 120, rows: 44 },
              actions: workspace.actions,
              keymap: workspace.keymap,
            });
            const focus = async (targetRole: "button" | "textbox" | "listitem", name: string) => {
              const target = renderer.screen.getByRole(targetRole, { name });
              const visited = new Set<string | null>();
              while (renderer.screen.queryFocused() !== target.nodeId) {
                const current = renderer.screen.queryFocused();
                assert.ok(!visited.has(current), `Control is unreachable: ${name}`);
                visited.add(current);
                assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
                await renderer.user.idle();
              }
              renderer.screen.assertFocus(target.nodeId);
            };
            const activate = async (targetRole: "button" | "listitem", name: string) => {
              if (keyboard) {
                await focus(targetRole, name);
                assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
              } else {
                const receipt = await renderer.user.clickTarget(
                  renderer.screen.getByRole(targetRole, { name }),
                );
                assert.ok(receipt.ok);
                assert.equal(receipt.value.pointer?.activated, true);
              }
              await renderer.user.idle();
            };
            try {
              assert.equal(renderer.native.acknowledgement.accepted, true);
              if (keyboard) await focus("textbox", "Message input");
              else
                assert.ok(
                  (
                    await renderer.user.clickTarget(
                      renderer.screen.getByRole("button", { name: "Search" }),
                    )
                  ).ok,
                );
              const prior = keyboard
                ? renderer.screen.queryFocused()
                : renderer.screen.getByRole("button", { name: "Search" }).nodeId;
              if (keyboard)
                assert.ok((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok);
              await renderer.user.idle();
              assert.ok(renderer.screen.getByRole("dialog", { name: "Global search" }));
              assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
              await renderer.user.idle();
              renderer.screen.assertFocus(prior);
              if (keyboard)
                assert.ok((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok);
              else await activate("button", "Search");
              await renderer.user.idle();
              if (keyboard) await focus("textbox", "Scoped search");
              else
                assert.ok(
                  (
                    await renderer.user.clickTarget(
                      renderer.screen.getByRole("textbox", { name: "Scoped search" }),
                    )
                  ).ok,
                );
              assert.ok((await renderer.user.fill(query)).ok);
              await renderer.user.idle();
              await activate("listitem", label);
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () => renderer.screen.queryByRole(role, { name: destination }) !== null,
                `${label} destination`,
              );
              assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);
              if (label === "Profiles") {
                if (keyboard)
                  assert.ok((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok);
                else await activate("button", "Search");
                await renderer.user.idle();
                if (keyboard) await focus("textbox", "Scoped search");
                else
                  assert.ok(
                    (
                      await renderer.user.clickTarget(
                        renderer.screen.getByRole("textbox", { name: "Scoped search" }),
                      )
                    ).ok,
                  );
                assert.ok((await renderer.user.fill("@commands Session")).ok);
                await renderer.user.idle();
                await activate("listitem", "Session");
                assert.ok(renderer.screen.getByRole("textbox", { name: "Message input" }));
              }
            } finally {
              assert.ok(renderer.dispose().ok);
              workspace.dispose();
            }
          }
        }
      } finally {
        await connection.close();
        await application.close();
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
}

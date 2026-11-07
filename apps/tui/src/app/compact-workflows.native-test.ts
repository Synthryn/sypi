import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { testRender } from "../../../../tests/helpers/sypi-test-render.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { createExitPeer } from "../../../../packages/client/src/exit-peer.ts";
import type { SidebarLayoutV1 } from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import { createPrivateProviderFixture } from "../../../../tests/fixtures/private-provider.ts";
import {
  enterNativeWorkspace,
  waitForNativeWorkspace,
} from "../../../../tests/helpers/native-workspace.ts";
import { runPrivateNativeApplication } from "../main.tsx";
import { sypiTheme } from "../presentation/theme.ts";
import { createNativeJourney } from "../../../../tests/helpers/native-journey.ts";

// 18 rows: the composer's editor row carries two rows of vertical padding, so 16 clips the wrapped live line.
const narrow = { columns: 40, rows: 18 };
const wide = { columns: 120, rows: 40 };
const preferences = {
  version: 1,
  modules: [
    { key: "core.runtime-context", visible: true, side: "left", position: 0, expanded: true },
    { key: "core.approvals", visible: true, side: "right", position: 0, expanded: true },
  ],
  rails: {
    left: { width: 23, collapsed: false },
    right: { width: 27, collapsed: false },
  },
} satisfies SidebarLayoutV1;

for (const mode of ["full", "minimal"] as const) {
  void test(
    `${mode} compact turn streams selects approves restores rails stops and quits`,
    { timeout: 160_000 },
    async (t) => {
      const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-compact-"));
      const stateDirectory = join(directory, "state");
      const workspaceDirectory = join(directory, "work");
      mkdirSync(stateDirectory, { mode: 0o700 });
      mkdirSync(workspaceDirectory, { mode: 0o700 });
      mkdirSync(join(workspaceDirectory, "allowed"));
      const file = join(workspaceDirectory, "allowed/notes.txt");
      writeFileSync(file, "before\n");
      const provider = createPrivateProviderFixture({ holdFirstResponse: true });
      t.signal.addEventListener("abort", () => provider.releaseFirstResponse(), { once: true });
      try {
        await runPrivateNativeApplication({
          stateDirectory,
          workspaceDirectory,
          presentation: mode,
          provider,
          grants: [{ id: "compact-files", directory: "allowed", operations: ["read", "edit"] }],
          runUi: async (workspace, owner) => {
            assert.ok(owner);
            const connection = await connectPrivateLocalService({
              socketPath: owner.socketPath,
              credentialPath: owner.credentialPaths.user,
            });
            const peer = createRemoteProfilePeer(connection);
            const renderer = testRender(workspace.source, {
              viewport: wide,
              actionRegistry: workspace.source.actionRegistry,
              keymap: workspace.keymap,
              theme: sypiTheme(),
            });
            const idle = async () => {
              assert.ok((await renderer.user.idle()).ok);
            };
            const journey = createNativeJourney(renderer);
            const text = () => renderer.screen.captureText();
            const wait = async (ready: () => boolean, description: string) => {
              await waitForNativeWorkspace(workspace, renderer, ready, description);
            };
            const visible = (role: "button" | "textbox", name: string) => {
              const target = renderer.screen.getByRole(role, { name });
              const bounds = target.node?.bounds;
              assert.ok(bounds && bounds.width > 0 && bounds.height > 0, `${name}\n${text()}`);
              assert.ok(bounds.row >= 0 && bounds.column >= 0);
              assert.ok(bounds.row + bounds.height <= renderer.frame.rows, `${name}\n${text()}`);
              assert.ok(
                bounds.column + bounds.width <= renderer.frame.columns,
                `${name}\n${text()}`,
              );
              return target;
            };
            const click = async (role: "button" | "textbox", name: string) => {
              const receipt = await renderer.user.clickTarget(visible(role, name));
              assert.ok(receipt.ok);
              assert.equal(receipt.value.pointer?.activated, true);
              await idle();
            };
            const resize = async (viewport: typeof narrow) => {
              assert.ok((await renderer.user.resize(viewport)).ok);
              await idle();
            };
            const inspectApproval = async (operation: "read" | "edit") => {
              await wait(
                () =>
                  text().includes(`Operation: file ${operation}`) &&
                  renderer.screen.queryByRole("button", {
                    name: "Allow Once — this operation only",
                  }) !== null,
                `narrow ${operation} approval`,
              );
              const details = renderer.screen.getByRole("region", { name: "approval details" });
              for (
                let attempts = 0;
                attempts < 30 && renderer.screen.queryFocused() !== details.nodeId;
                attempts++
              ) {
                assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
                await idle();
              }
              renderer.screen.assertFocus(details.nodeId);
              const lines = new Map<number, string>();
              let keyboardScroll = false;
              while (true) {
                const placement = renderer.native.applied.geometry?.placements.find(
                  (candidate) => candidate.node === details.nodeId,
                );
                assert.ok(placement && placement.contentRect.height > 0, text());
                const rect = placement.contentRect;
                for (let row = 0; row < rect.height; row++) {
                  lines.set(
                    placement.scrollOffset.rows + row,
                    renderer.frame.spans
                      .filter(
                        (span) =>
                          span.row === rect.row + row &&
                          span.startColumn >= rect.column &&
                          span.startColumn + span.width <= rect.column + rect.width,
                      )
                      .toSorted((a, b) => a.startColumn - b.startColumn)
                      .map((span) => span.text)
                      .join(""),
                  );
                }
                if (placement.scrollOffset.rows + rect.height >= placement.scrollExtent.height)
                  break;
                visible("button", "Deny");
                visible("button", "Allow Once — this operation only");
                const receipt: Awaited<ReturnType<typeof renderer.user.keyboard>> = keyboardScroll
                  ? await renderer.user.keyboard({ key: "ArrowDown" })
                  : await renderer.user.pointer({
                      column: rect.column,
                      row: rect.row,
                      action: "wheel",
                      delta: 1,
                    });
                keyboardScroll = !keyboardScroll;
                assert.ok(receipt.ok);
                assert.equal(receipt.value.command?.commandId, "approval.scroll");
                await idle();
                const next = renderer.native.applied.geometry?.placements.find(
                  (candidate) => candidate.node === details.nodeId,
                );
                assert.ok(next && next.scrollOffset.rows > placement.scrollOffset.rows);
                assert.ok(next.scrollOffset.rows <= placement.scrollOffset.rows + rect.height);
              }
              const disclosure = [...lines]
                .toSorted(([a], [b]) => a - b)
                .map(([, line]) => line)
                .join("")
                .replace(/\s+/gu, "");
              assert.ok(disclosure.includes(`File:${file}`), disclosure);
              assert.ok(disclosure.includes("Workspacepath:allowed/notes.txt"), disclosure);
              assert.ok(disclosure.includes(`Operation:file${operation}`), disclosure);
              assert.ok(disclosure.includes("Principal:admittedmodel"), disclosure);
            };
            let wideRailGeometry: number[] | undefined;
            const rails = () => {
              const editor = visible("textbox", "Message input").node?.bounds;
              assert.ok(editor);
              const context = renderer.screen.queryByRole("region", { name: "runtime context" })
                ?.node?.bounds;
              const approvals = renderer.screen.queryByRole("region", { name: "approvals" })?.node
                ?.bounds;
              if (mode === "full") {
                assert.ok(context && approvals, text());
                // Sessions fills the saved left rail; the Inspector rail carries both modules.
                assert.ok(editor.column >= preferences.rails.left.width, text());
                assert.equal(context.width, preferences.rails.right.width - 3);
                assert.equal(approvals.width, context.width);
                const geometry = [context.column, context.width, approvals.column, approvals.width];
                if (wideRailGeometry) assert.deepEqual(geometry, wideRailGeometry);
                else wideRailGeometry = geometry;
                assert.equal(approvals.column, context.column);
                assert.ok(editor.column + editor.width <= context.column);
              } else {
                assert.equal(context, undefined, "Minimal never becomes a rail layout");
                visible("button", "Runtime context details");
              }
            };
            try {
              await enterNativeWorkspace(workspace, renderer);
              const profileId = workspace.session.snapshot?.profile.id;
              assert.ok(profileId);
              await resize(narrow);
              if (mode === "full")
                assert.equal(
                  renderer.screen.queryByRole("region", { name: "runtime context" }),
                  null,
                );
              await click("textbox", "Message input");
              assert.ok((await renderer.user.text("Inspect notes.txt")).ok);
              await idle();
              assert.equal(visible("button", "send").node?.state.disabled, false);
              const receipt = await renderer.user.keyboard({ key: "Enter" });
              assert.ok(receipt.ok);
              assert.equal(
                receipt.value.command?.commandId,
                "message.submit",
                `Enter targets ${String(receipt.value.targetId)}; editor ${visible("textbox", "Message input").nodeId}`,
              );
              await wait(() => provider.requests() === 1, "narrow submission dispatch");
              await wait(
                () =>
                  // The 40-column transcript wraps the sentence.
                  text().replace(/\s+/gu, " ").includes("Inspecting the approved workspace file."),
                "live narrow stream",
              );
              assert.equal(
                provider.firstResponseEnded(),
                false,
                "text is painted before the stream completes",
              );
              const opened = await peer.openProfileEditor(profileId);
              assert.ok("result" in opened && opened.result.status === "opened");
              let guard = peer.getProfileEditorState(profileId)?.guard;
              assert.ok(guard);
              const changed = await peer.setSidebarLayout(profileId, guard, preferences);
              assert.ok("result" in changed && changed.result.status === "updated");
              guard = peer.getProfileEditorState(profileId)?.guard;
              assert.ok(guard);
              const saved = await peer.saveProfileEditor(profileId, guard);
              assert.ok("result" in saved && saved.result.status === "saved");
              await click("textbox", "Message input");
              assert.ok((await renderer.user.text("keep selected")).ok);
              assert.ok((await renderer.user.keyboard({ key: "Home", modifiers: ["shift"] })).ok);
              await resize(wide);
              await wait(
                () =>
                  mode === "minimal" ||
                  // The Inspector rail owns its left border cell and one padding cell per side.
                  renderer.screen.queryByRole("region", { name: "runtime context" })?.node?.bounds
                    ?.width ===
                    preferences.rails.right.width - 3,
                "saved rail preferences",
              );
              rails();
              assert.equal(visible("textbox", "Message input").node?.value, "keep selected");
              await resize(narrow);
              // Replacing the native keyboard selection proves it survived both responsive compositions.
              assert.ok((await renderer.user.text("retained draft")).ok);
              await idle();
              assert.equal(visible("textbox", "Message input").node?.value, "retained draft");
              provider.releaseFirstResponse();
              // Full shows Approvals in the footer only while one is pending; Minimal opens it itself.
              if (mode === "full") {
                await wait(
                  () => renderer.screen.queryByRole("button", { name: "Approvals" }) !== null,
                  "pending approval control",
                );
                await click("button", "Approvals");
              }
              await inspectApproval("read");
              await click("button", "Allow Once — this operation only");
              await inspectApproval("edit");
              assert.equal(
                provider.requests(),
                2,
                "read consent advances the real turn to edit consent",
              );
              assert.equal(readFileSync(file, "utf8"), "before\n");
              await resize({ columns: 20, rows: 8 });
              assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
              await wait(
                () =>
                  workspace.session.snapshot?.projection.submissions.some(
                    (submission) => submission.terminal === "cancelled",
                  ) === true,
                "tiny-terminal Escape retirement",
              );
              assert.equal((await createExitPeer(connection).state()).active, false);
              assert.equal(
                readFileSync(file, "utf8"),
                "before\n",
                "Escape never approves the pending edit",
              );
              await resize(wide);
              if (mode === "full") await click("button", "Session");
              else if (renderer.screen.queryByRole("textbox", { name: "Message input" }) === null) {
                // Minimal has no top bar; the palette reaches Session unless the view already settled there.
                await journey.searchCommands("Session");
                await journey.click("listitem", "Session");
              }
              rails();
              assert.equal(visible("textbox", "Message input").node?.value, "retained draft");
              const snapshot = workspace.session.snapshot;
              assert.ok(snapshot);
              await peer.refreshSavedSidebar?.({
                runtimeId: snapshot.projection.identity.runtimeId,
                profileId,
              });
              const restored = peer.getSavedSidebar?.(profileId)?.state;
              assert.ok(restored?.status === "ready");
              assert.deepEqual(
                structuredClone(restored.value),
                preferences,
                "resize never rewrites saved rail preferences",
              );
              await resize({ columns: 20, rows: 8 });
              // Quit lives in the palette now; a 20x8 terminal cannot show it, so use the host action.
              await workspace.actions["host.quit"]?.();
              await idle();
              assert.doesNotMatch(text(), /Quit with work running/u);
            } catch (error) {
              process.stderr.write(
                `Compact workflow failed: ${String(error)}\n${JSON.stringify(workspace.session.snapshot)}\n${text()}\n`,
              );
              provider.releaseFirstResponse();
              await createExitPeer(connection).quit("stop");
              throw error;
            } finally {
              assert.ok(renderer.dispose().ok);
              await connection.close();
            }
          },
        });
      } finally {
        provider.releaseFirstResponse();
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
}

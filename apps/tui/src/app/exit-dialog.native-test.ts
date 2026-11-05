import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { testRender } from "@sytui/testing";
import { runPrivateNativeApplication } from "../main.tsx";
import { createPrivateProviderFixture } from "../../../../tests/fixtures/private-provider.ts";
import {
  enterNativeWorkspace,
  waitForNativeWorkspace,
} from "../../../../tests/helpers/native-workspace.ts";
import { sypiTheme } from "../presentation/theme.ts";
import { borrowRoot } from "../../../../tests/helpers/react-view.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createExitPeer } from "../../../../packages/client/src/exit-peer.ts";
import type { PrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

for (const mode of ["full", "minimal"] as const) {
  for (const decision of ["Cancel", "Keep running in background", "Stop and quit"] as const) {
    for (const activation of ["pointer", "keyboard"] as const) {
      void test(
        `${mode} quit dialog ${decision} via ${activation}`,
        { timeout: 80_000 },
        async (t) => {
          const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-exit-"));
          const stateDirectory = join(directory, "state");
          const workspaceDirectory = join(directory, "work");
          mkdirSync(stateDirectory, { mode: 0o700 });
          mkdirSync(workspaceDirectory, { mode: 0o700 });
          const provider = createPrivateProviderFixture({
            holdFirstResponse: true,
          });
          t.signal.addEventListener("abort", () => provider.releaseFirstResponse(), { once: true });
          let runtime: PrivateRuntimeApplication | undefined;
          let aborted = false;
          try {
            await runPrivateNativeApplication({
              stateDirectory,
              workspaceDirectory,
              presentation: mode,
              provider: {
                ...provider,
                fetcher: (async (input, init) => {
                  init?.signal?.addEventListener(
                    "abort",
                    () => {
                      aborted = true;
                      provider.releaseFirstResponse();
                    },
                    { once: true },
                  );
                  return provider.fetcher(input, init);
                }) satisfies typeof fetch,
              },
              runUi: async (workspace, owner) => {
                runtime = owner;
                const renderer = testRender(borrowRoot(workspace.source), {
                  viewport: { columns: 110, rows: 42 },
                  actionRegistry: workspace.source.actionRegistry,
                  keymap: workspace.keymap,
                  theme: sypiTheme(),
                });
                try {
                  await enterNativeWorkspace(workspace, renderer);
                  const click = async (name: string) => {
                    assert.ok(
                      (
                        await renderer.user.clickTarget(
                          renderer.screen.getByRole("button", { name }),
                        )
                      ).ok,
                    );
                    assert.ok((await renderer.user.idle()).ok);
                  };
                  const command = async (name: string, shown: string) => {
                    const composer = renderer.screen.getByRole("textbox", {
                      name: "Message input",
                    });
                    for (let tab = 0; tab < 40; tab++) {
                      if (renderer.screen.queryFocused() === composer.nodeId) break;
                      assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
                    }
                    renderer.screen.assertFocus(composer.nodeId);
                    assert.ok(
                      (
                        await renderer.user.keyboard({
                          key: "p",
                          modifiers: ["ctrl"],
                        })
                      ).ok,
                    );
                    assert.ok((await renderer.user.idle()).ok);
                    assert.ok(
                      (
                        await renderer.user.clickTarget(
                          renderer.screen.getByRole("textbox", {
                            name: "Scoped search",
                          }),
                        )
                      ).ok,
                    );
                    assert.ok((await renderer.user.fill(`@commands ${name}`)).ok);
                    assert.ok(
                      (
                        await renderer.user.clickTarget(
                          renderer.screen.getByRole("listitem", { name: name }),
                        )
                      ).ok,
                    );
                    await waitForNativeWorkspace(
                      workspace,
                      renderer,
                      () => renderer.screen.captureText().includes(shown),
                      name,
                    );
                  };
                  await command("Quit settings", "Ask each time");
                  assert.match(renderer.screen.captureText(), /Ask each time/u);
                  await click("Close settings");
                  assert.ok(
                    (
                      await renderer.user.clickTarget(
                        renderer.screen.getByRole("textbox", {
                          name: "Message input",
                        }),
                      )
                    ).ok,
                  );
                  assert.ok((await renderer.user.text("Inspect notes.txt")).ok);
                  await click("send");
                  await provider.firstRequestStarted;
                  await command("Quit", "Quit with work running");
                  assert.match(renderer.screen.captureText(), /Quit with work running/u);
                  await workspace.actions["host.quit"]?.();
                  assert.ok((await renderer.user.idle()).ok);
                  assert.match(
                    renderer.screen.captureText(),
                    /Quit with work running/u,
                    "second quit cannot bypass the decision",
                  );
                  if (decision === "Keep running in background") {
                    assert.ok(
                      (
                        await renderer.user.clickTarget(
                          renderer.screen.getByRole("checkbox", {
                            name: "Remember my choice",
                          }),
                        )
                      ).ok,
                    );
                  }
                  if (activation === "pointer") await click(decision);
                  else {
                    const target = renderer.screen.getByRole("button", {
                      name: decision,
                    });
                    let focused = false;
                    for (let index = 0; index < 5; index++) {
                      const tab = await renderer.user.keyboard({ key: "Tab" });
                      assert.ok(tab.ok);
                      if (tab.ok && tab.value.targetId?.toString() === target.nodeId) {
                        focused = true;
                        break;
                      }
                    }
                    assert.ok(focused, `${decision} is keyboard reachable`);
                    assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
                    assert.ok((await renderer.user.idle()).ok);
                  }
                  if (decision === "Cancel") {
                    assert.doesNotMatch(renderer.screen.captureText(), /Quit with work running/u);
                    assert.equal(aborted, false);
                    await command("Quit", "Quit with work running");
                    assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
                    assert.ok((await renderer.user.idle()).ok);
                    assert.equal(aborted, true, "Escape stops work, rather than cancelling quit");
                  } else if (decision === "Stop and quit") {
                    assert.equal(aborted, true);
                  } else {
                    assert.equal(aborted, false);
                    assert.equal(provider.firstResponseEnded(), false);
                  }
                } catch (error) {
                  provider.releaseFirstResponse();
                  if (owner) {
                    const connection = await connectPrivateLocalService({
                      socketPath: owner.socketPath,
                      credentialPath: owner.credentialPaths.user,
                    });
                    try {
                      await createExitPeer(connection).quit("stop");
                    } finally {
                      await connection.close();
                    }
                  }
                  throw error;
                } finally {
                  assert.ok(renderer.dispose().ok);
                }
              },
            });
            assert.ok(runtime);
            if (decision === "Keep running in background") {
              await runPrivateNativeApplication({
                attach: {
                  socketPath: runtime.socketPath,
                  userCredentialPath: runtime.credentialPaths.user,
                },
                presentation: mode,
                runUi: async (workspace, owner) => {
                  assert.equal(
                    owner,
                    undefined,
                    "reopening attaches without starting another runtime",
                  );
                  const renderer = testRender(borrowRoot(workspace.source), {
                    viewport: { columns: 160, rows: 42 },
                    actionRegistry: workspace.source.actionRegistry,
                    keymap: workspace.keymap,
                    theme: sypiTheme(),
                  });
                  try {
                    await waitForNativeWorkspace(
                      workspace,
                      renderer,
                      () => renderer.screen.captureText().includes("Inspect notes.txt"),
                      "reattached transcript",
                    );
                    assert.match(renderer.screen.captureText(), /Inspect notes.txt/u);
                    assert.equal(provider.requests(), 1);
                    assert.equal(provider.firstResponseEnded(), false);
                    await workspace.actions["host.quit"]?.();
                    assert.ok((await renderer.user.idle()).ok);
                    assert.doesNotMatch(renderer.screen.captureText(), /Quit with work running/u);
                    assert.equal(
                      aborted,
                      false,
                      "remembered continue skips dialog and retains work",
                    );
                  } finally {
                    assert.ok(renderer.dispose().ok);
                  }
                },
              });
              const connection = await connectPrivateLocalService({
                socketPath: runtime.socketPath,
                credentialPath: runtime.credentialPaths.user,
              });
              try {
                const peer = createExitPeer(connection);
                assert.deepEqual(await peer.state(), {
                  active: true,
                  choice: "continue",
                });
                await peer.remember(null);
                assert.equal((await peer.state()).choice, null);
                await peer.quit("stop");
                assert.equal(aborted, true);
              } finally {
                await connection.close();
              }
            }
          } finally {
            provider.releaseFirstResponse();
            await runtime?.waitForActiveDispatches();
            await runtime?.close();
            rmSync(directory, { recursive: true, force: true });
          }
        },
      );
    }
  }
  void test(`${mode} quits directly without active work`, { timeout: 40_000 }, async () => {
    const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-exit-idle-"));
    const stateDirectory = join(directory, "state");
    const workspaceDirectory = join(directory, "work");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    try {
      await runPrivateNativeApplication({
        stateDirectory,
        workspaceDirectory,
        presentation: mode,
        runUi: async (workspace) => {
          const renderer = testRender(borrowRoot(workspace.source), {
            viewport: { columns: 110, rows: 42 },
            actionRegistry: workspace.source.actionRegistry,
            keymap: workspace.keymap,
            theme: sypiTheme(),
          });
          try {
            await enterNativeWorkspace(workspace, renderer);
            if (mode === "full") {
              assert.ok(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("button", { name: "Profiles" }),
                  )
                ).ok,
              );
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () => renderer.screen.captureText().includes("Save ALL"),
                "compact profile editor",
              );
              assert.ok(
                renderer.screen.getByRole("button", {
                  name: "Save ALL profile changes",
                }),
              );
              assert.ok(
                renderer.screen.getByRole("button", {
                  name: "Discard ALL profile changes",
                }),
              );
              assert.ok(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("button", {
                      name: "Close editor",
                    }),
                  )
                ).ok,
              );
              assert.ok((await renderer.user.idle()).ok);
            }
            assert.ok(
              (
                await renderer.user.keyboard({
                  key: "p",
                  modifiers: ["ctrl"],
                })
              ).ok,
            );
            assert.ok((await renderer.user.idle()).ok);
            assert.ok(
              (
                await renderer.user.clickTarget(
                  renderer.screen.getByRole("textbox", {
                    name: "Scoped search",
                  }),
                )
              ).ok,
            );
            assert.ok((await renderer.user.fill("@commands Quit")).ok);
            assert.ok((await renderer.user.idle()).ok);
            assert.ok(
              (
                await renderer.user.clickTarget(
                  renderer.screen.getByRole("listitem", { name: "Quit" }),
                )
              ).ok,
            );
            assert.ok((await renderer.user.idle()).ok);
            assert.doesNotMatch(renderer.screen.captureText(), /Quit with work running/u);
          } finally {
            assert.ok(renderer.dispose().ok);
          }
        },
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

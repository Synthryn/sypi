import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { testRender } from "@sytui/testing";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { createPrivateProviderFixture } from "../../../../tests/fixtures/private-provider.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { runPrivateNativeApplication } from "../main.tsx";

// The maintained user inventory is also the route input, not a list of source spellings.
const inventory = readFileSync(join(process.cwd(), "docs/actions.md"), "utf8")
  .split("\n")
  .filter((line) => line.startsWith("| `"))
  .map((line) => {
    const [id, setup, control, expected, , , , , dismiss] = line
      .split("|")
      .slice(1, 10)
      .map((cell) => cell.trim().replaceAll("`", ""));
    assert.ok(id && setup && control && expected && dismiss, line);
    return { id, setup, control, expected, dismiss };
  });
assert.ok(inventory.length > 0);

for (const mode of ["full", "minimal"] as const) {
  for (const route of ["keyboard", "pointer"] as const) {
    for (let start = 0; start < inventory.length; start += 5) {
      void test(
        `${mode} core action inventory via ${route} rows ${start + 1}-${Math.min(start + 5, inventory.length)}`,
        { timeout: 110_000 },
        async () => {
          const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-actions-"));
          const stateDirectory = join(directory, "state");
          const workspaceDirectory = join(directory, "work");
          mkdirSync(stateDirectory, { mode: 0o700 });
          mkdirSync(workspaceDirectory, { mode: 0o700 });
          const provider = createPrivateProviderFixture();
          try {
            await runPrivateNativeApplication({
              stateDirectory,
              workspaceDirectory,
              presentation: mode,
              provider,
              runUi: async (workspace, runtime) => {
                const renderer = testRender(workspace.source, {
                  viewport: { columns: 120, rows: 50 },
                  actions: workspace.actions,
                });
                const idle = async () => {
                  assert.ok((await renderer.user.idle()).ok);
                };
                let sourceProfileId = "";
                if (
                  inventory
                    .slice(start, start + 5)
                    .some((action) => action.setup.includes("$source"))
                ) {
                  assert.ok(runtime);
                  const connection = await connectPrivateLocalService({
                    socketPath: runtime.socketPath,
                    credentialPath: runtime.credentialPaths.user,
                  });
                  try {
                    const created =
                      await createRemoteProfilePeer(connection).createProfile("Source");
                    assert.equal(created.status, "created");
                    if (created.status !== "created")
                      throw new Error("source fixture was not created");
                    sourceProfileId = created.profile.id;
                  } finally {
                    await connection.close();
                  }
                }
                const activate = async (role: "button" | "textbox" | "listitem", name: string) => {
                  await waitForNativeWorkspace(
                    workspace,
                    renderer,
                    () => {
                      const candidate = renderer.screen.queryByRole(role, { name });
                      return candidate !== null && candidate.node?.state.disabled !== true;
                    },
                    `${name} becomes available`,
                  );
                  const target = renderer.screen.getByRole(role, { name });
                  assert.ok(target.nodeId, `${name} has a native target`);
                  assert.notEqual(target.node?.state.disabled, true, `${name} is enabled`);
                  if (route === "pointer") {
                    const bounds = target.node?.bounds;
                    assert.ok(
                      bounds && bounds.width > 0 && bounds.height > 0,
                      `${name} has pointer geometry`,
                    );
                    const result = await renderer.user.clickTarget(target);
                    assert.ok(result.ok);
                    assert.equal(result.value.pointer?.activated, true);
                  } else {
                    for (
                      let tabs = 0;
                      tabs < 100 && renderer.screen.queryFocused() !== target.nodeId;
                      tabs++
                    ) {
                      assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
                    }
                    assert.equal(
                      renderer.screen.queryFocused(),
                      target.nodeId,
                      `${name} is Tab reachable`,
                    );
                    if (role !== "textbox") {
                      const result = await renderer.user.keyboard({ key: "Enter" });
                      assert.ok(result.ok);
                      assert.ok(result.value.command, `${name} dispatches a keyboard action`);
                    }
                  }
                  await idle();
                };
                const search = async (command: string) => {
                  await activate("button", "Search");
                  await activate("textbox", "Scoped search");
                  assert.ok((await renderer.user.fill(`@commands ${command}`)).ok);
                  await idle();
                  await activate("listitem", command);
                };
                try {
                  await idle();
                  if (renderer.screen.captureText().includes("Welcome to SyPi")) {
                    await activate("button", "Jump right in");
                    await waitForNativeWorkspace(
                      workspace,
                      renderer,
                      () => !renderer.screen.captureText().includes("Welcome to SyPi"),
                      "onboarding representative completes",
                    );
                  }
                  for (const action of inventory.slice(start, start + 5)) {
                    try {
                      // Every row starts from Session so navigation cannot accidentally depend on the previous row.
                      await activate("button", "Session");
                      assert.ok((await renderer.user.resize({ columns: 120, rows: 50 })).ok);
                      await idle();
                      if (action.setup !== "Session") {
                        for (const step of action.setup.split(" > ")) {
                          if (step.startsWith("Search: ")) await search(step.slice(8));
                          else if (step === "Compact") {
                            assert.ok((await renderer.user.resize({ columns: 120, rows: 40 })).ok);
                            await idle();
                          } else if (step.startsWith("Fill: ")) {
                            const [name, value] = step.slice(6).split(" = ");
                            assert.ok(name && value);
                            await activate("textbox", name);
                            assert.ok(
                              (await renderer.user.fill(value.replace("$source", sourceProfileId)))
                                .ok,
                            );
                            await idle();
                          } else await activate("button", step);
                        }
                      }
                      await activate("button", action.control);
                      await waitForNativeWorkspace(
                        workspace,
                        renderer,
                        () => {
                          if (action.expected.startsWith("button: "))
                            return (
                              renderer.screen.queryByRole("button", {
                                name: action.expected.slice(8),
                              }) !== null
                            );
                          if (action.expected.startsWith("dialog: "))
                            return (
                              renderer.screen.queryByRole("dialog", {
                                name: action.expected.slice(8),
                              }) !== null
                            );
                          if (action.expected.startsWith("textbox: "))
                            return (
                              renderer.screen.queryByRole("textbox", {
                                name: action.expected.slice(9),
                              }) !== null
                            );
                          return renderer.screen.captureText().includes(action.expected);
                        },
                        `${mode}/${route}/${action.id}`,
                      );
                      if (action.dismiss !== "-") {
                        for (const name of action.dismiss.split(" > "))
                          await activate("button", name);
                      }
                    } catch (cause) {
                      throw new Error(
                        `${mode}/${route}/${action.id}: ${String(cause)}\n${renderer.screen.captureText()}`,
                        { cause },
                      );
                    }
                  }
                } finally {
                  assert.ok(renderer.dispose().ok);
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
  }
}

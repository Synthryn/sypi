import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { inspect } from "node:util";
import { testRender } from "../../../../tests/helpers/sypi-test-render.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { createPrivateProviderFixture } from "../../../../tests/fixtures/private-provider.ts";
import { createElement } from "react";
import { borrowRoot, renderNode } from "../../../../tests/helpers/react-view.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { assessContextCapacity } from "../../../../packages/runtime/src/context/capacity.ts";
import type { ContextReadback } from "../../../../packages/runtime/src/context/compaction.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import { sypiTheme } from "../presentation/theme.ts";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
import { createClientWorkspace } from "./client-app.tsx";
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

await prepareFullPresentation();
await prepareMinimalPresentation();
for (const mode of ["full", "minimal"] as const) {
  for (const route of ["keyboard", "pointer"] as const) {
    for (let start = 0; start < inventory.length; start += start < 45 ? 5 : 1) {
      const end = Math.min(start + (start < 45 ? 5 : 1), inventory.length);
      void test(
        `${mode} core action inventory via ${route} rows ${start + 1}-${end}`,
        { timeout: 600_000 },
        async () => {
          const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-actions-"));
          const stateDirectory = join(directory, "state");
          const workspaceDirectory = join(directory, "work");
          mkdirSync(stateDirectory, { mode: 0o700 });
          mkdirSync(workspaceDirectory, { mode: 0o700 });
          mkdirSync(join(workspaceDirectory, "allowed"));
          writeFileSync(join(workspaceDirectory, "allowed/notes.txt"), "before\n");
          const provider = createPrivateProviderFixture({
            holdFirstResponse: start === 46,
          });
          try {
            await runPrivateNativeApplication({
              stateDirectory,
              workspaceDirectory,
              presentation: mode,
              provider,
              grants: [
                {
                  id: "action-files",
                  directory: "allowed",
                  operations: ["read", "edit"],
                },
              ],
              runUi: async (workspace, runtime) => {
                const renderer = testRender(borrowRoot(workspace.source), {
                  viewport: { columns: 120, rows: 50 },
                  actionRegistry: workspace.source.actionRegistry,
                  keymap: workspace.keymap,
                  theme: sypiTheme(),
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
                const activate = async (
                  role: "button" | "textbox" | "listitem",
                  name: string | RegExp,
                  commandId?: string,
                ) => {
                  // A command id disambiguates controls that share a name (the topbar and Settings nav both say "Profiles").
                  const find = () => {
                    if (commandId === undefined) return renderer.screen.queryByRole(role, { name });
                    const entry = renderer.output.interaction.commandTargets.find((candidate) =>
                      candidate.semanticCommandId.includes(commandId),
                    );
                    const node = renderer.accessibility.nodes.find(
                      (candidate) => candidate.id === String(entry?.nodeId),
                    );
                    return node === undefined
                      ? null
                      : {
                          nodeId: node.id,
                          role: node.role,
                          name: node.name ?? null,
                          text: "",
                          node,
                        };
                  };
                  await waitForNativeWorkspace(
                    workspace,
                    renderer,
                    () => {
                      const candidate = find();
                      return candidate !== null && candidate.node?.state.disabled !== true;
                    },
                    `${name} becomes available`,
                  );
                  const target = find();
                  assert.ok(target?.nodeId, `${name} has a native target`);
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
                      const result = await renderer.user.keyboard({
                        key: "Enter",
                      });
                      assert.ok(result.ok, `${name}: ${result.ok ? "" : inspect(result)}`);
                      assert.ok(result.value.command, `${name} dispatches a keyboard action`);
                    }
                  }
                  await idle();
                  if (role === "textbox")
                    assert.equal(
                      renderer.screen.queryFocused(),
                      target.nodeId,
                      `${name} retains focus`,
                    );
                };
                // Full's top bar draws a Search field; Minimal and Settings have none, so Ctrl+P opens the same search.
                const openSearch = async () => {
                  if (renderer.screen.queryByRole("button", { name: "Search" }) !== null)
                    return activate("button", "Search");
                  assert.ok(
                    (
                      await renderer.user.keyboard({
                        key: "p",
                        modifiers: ["ctrl"],
                      })
                    ).ok,
                  );
                  await idle();
                };
                const search = async (command: string) => {
                  await openSearch();
                  await activate("textbox", "Scoped search");
                  assert.ok((await renderer.user.fill(`@commands ${command}`)).ok);
                  await idle();
                  await activate("listitem", command);
                };
                // Workspace navigation: a top-bar or footer button when Full draws one, otherwise a palette command.
                const NAVIGATION = [
                  "Session",
                  "Search",
                  "Profiles",
                  "Plugins",
                  "Approvals",
                  "Commands",
                  "Usage",
                  "Quit",
                  "Quit settings",
                ];
                const reach = async (name: string) => {
                  if (name === "Search") return openSearch();
                  if (name === "Session") return toSession();
                  if (mode === "full" && renderer.screen.queryByRole("button", { name }) !== null)
                    return activate("button", name);
                  return search(name);
                };
                // Every row starts from the Session view: Full's top bar names it; Minimal and Settings reach it through search.
                const toSession = async () => {
                  if (renderer.screen.queryByRole("button", { name: "Session" }) !== null)
                    return activate("button", "Session");
                  if (
                    renderer.screen.queryByRole("textbox", {
                      name: "Message input",
                    }) === null
                  )
                    await search("Session");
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
                  for (const action of inventory.slice(start, end)) {
                    try {
                      // Every row starts from Session so navigation cannot accidentally depend on the previous row.
                      await toSession();
                      assert.ok((await renderer.user.resize({ columns: 120, rows: 50 })).ok);
                      await idle();
                      const fill = async (name: string, value: string) => {
                        await activate("textbox", name);
                        const result =
                          name === "Message input"
                            ? await renderer.user.text(value)
                            : await renderer.user.fill(value);
                        assert.ok(result.ok, name);
                        if (name === "Message input")
                          assert.equal(result.value.handled, true, "composer handles native text");
                        await idle();
                        if (name === "Message input")
                          assert.equal(
                            renderer.screen.getByRole("textbox", { name }).node?.value,
                            value,
                          );
                      };
                      const text = async (expected: string) => {
                        await waitForNativeWorkspace(
                          workspace,
                          renderer,
                          () => renderer.screen.captureText().includes(expected),
                          expected,
                        );
                      };
                      if (action.id === "runtime.retained") {
                        await fill(
                          "Message input",
                          "Inspect allowed/notes.txt and request the edit.",
                        );
                        await activate("button", "send");
                        await reach("Approvals");
                        await text("Operation: file read");
                        await activate("button", "Allow Once — this operation only");
                        await text("Operation: file edit");
                        const submissionId =
                          workspace.session.snapshot?.projection.submissions.at(-1)?.submissionId;
                        assert.ok(submissionId);
                        await activate("button", "Allow Once — this operation only");
                        await toSession();
                        await text("The approved file change is complete.");
                        assert.equal(
                          readFileSync(join(workspaceDirectory, "allowed/notes.txt"), "utf8"),
                          "after approved edit\n",
                        );
                        await activate("button", /Expand result .*fixture-edit-1/u);
                        await text("Retained tool result");
                        await text("after approved edit");
                        await activate("button", "Close result");
                        await activate("button", "Original outputs");
                        await fill("Request ID", submissionId);
                        await fill("Tool-call ID", "fixture-read-1");
                        await activate("button", "Read original");
                        await text("before");
                        await activate("button", "Pin original");
                        await waitForNativeWorkspace(
                          workspace,
                          renderer,
                          () =>
                            renderer.screen.queryByRole("button", {
                              name: "Unpin original",
                            }) !== null,
                          "original is pinned",
                        );
                        await activate("button", "Close originals");
                        await reach("Usage");
                        await activate("button", "Open request");
                        await activate("button", "Refresh");
                        await text("Provider-reported native-request");
                        await activate("button", "Close");
                        assert.equal(provider.requests(), 3, "inspection never replays a provider");
                        continue;
                      }
                      if (action.id === "runtime.queue-stop") {
                        await fill("Message input", "Hold this active task.");
                        await activate("button", "send");
                        await waitForNativeWorkspace(
                          workspace,
                          renderer,
                          () => provider.requests() > 0,
                          "provider receives the active task",
                        );
                        const submissionId =
                          workspace.session.snapshot?.projection.submissions.at(-1)?.submissionId;
                        assert.ok(submissionId);
                        await search("Current admission metadata");
                        await activate("button", "Preview");
                        await text(
                          "Current-record admission sequence: 1 · Completion marker: incomplete",
                        );
                        assert.equal(
                          workspace.session.snapshot?.projection.submissions.at(-1)?.submissionId,
                          submissionId,
                        );
                        await activate("button", "Close");
                        await fill("Message input", "Remove this queued message.");
                        await activate("button", "send");
                        await text("Remove this queued message.");
                        await activate("button", "Remove 2");
                        await text("Queue · 1 item");
                        assert.doesNotMatch(
                          renderer.screen.captureText(),
                          /private runtime returned an invalid queue/u,
                        );
                        await reach("Quit");
                        await text("Quit with work running");
                        await activate("button", "Cancel");
                        assert.equal(provider.firstResponseEnded(), false);
                        await activate("button", "Stop");
                        provider.releaseFirstResponse();
                        await waitForNativeWorkspace(
                          workspace,
                          renderer,
                          () =>
                            renderer.screen.getByRole("button", {
                              name: "Stop",
                            }).node?.state.disabled === true,
                          "active task stops",
                        );
                        await activate("button", "Resume queue");
                        assert.equal(
                          provider.requests(),
                          1,
                          "removed queue item is never dispatched",
                        );
                        continue;
                      }
                      if (action.setup !== "Session") {
                        for (const step of action.setup.split(" > ")) {
                          if (step.startsWith("Search: ")) await search(step.slice(8));
                          else if (step === "Compact") {
                            assert.ok(
                              (
                                await renderer.user.resize({
                                  columns: 99,
                                  rows: 40,
                                })
                              ).ok,
                            );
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
                          } else if (step.startsWith("Section: ")) {
                            const id = step.slice(9);
                            await activate("button", id, `profile.shell.nav.${id}`);
                          } else if (NAVIGATION.includes(step)) await reach(step);
                          else await activate("button", step);
                        }
                      }
                      if (NAVIGATION.includes(action.control)) await reach(action.control);
                      else await activate("button", action.control);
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
                          if (NAVIGATION.includes(name)) await reach(name);
                          else await activate("button", name);
                      }
                    } catch (cause) {
                      throw new Error(
                        `${mode}/${route}/${action.id}: ${String(cause)}\n${renderer.screen.captureText()}\nProvider requests: ${provider.requests()}\n${JSON.stringify(workspace.session.snapshot?.transcript)}`,
                        { cause },
                      );
                    }
                  }
                } finally {
                  provider.releaseFirstResponse();
                  const disposed = renderer.dispose();
                  assert.ok(disposed.ok, inspect(disposed));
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

for (const mode of ["full", "minimal"] as const) {
  for (const route of ["keyboard", "pointer"] as const) {
    void test(`${mode} context consent family via ${route}`, { timeout: 60_000 }, async () => {
      const identity = {
        runtimeId: "runtime",
        historyId: "history",
        sessionId: "session",
      };
      const execution = {
        profileId: "work",
        runId: "run",
        generation: "1",
        configRevision: "1",
      };
      const frame = new TextEncoder().encode(
        `${JSON.stringify({
          kind: "snapshot",
          version: { major: 1, minor: 0 },
          identity,
          cursor: "0",
          state: {
            submissions: [
              {
                clientId: "client",
                submissionId: "submission",
                disposition: "started",
                execution,
                terminal: null,
              },
            ],
            completedStreams: [],
            waitingApprovals: [],
            runtime: "active",
          },
          recent: [],
        })}\n`,
      );
      const replay = replayEventProjection(frame, []);
      assert.equal(replay.status, "applied");
      if (replay.status !== "applied") throw new Error("invalid context fixture");
      const capacity = assessContextCapacity({
        observation: { status: "estimated", tokens: 90, source: "fixture" },
        limits: {
          contextWindow: 100,
          maxInputTokens: null,
          maxOutputTokens: null,
          source: "fixture",
        },
        outputReserve: 0,
        warningThreshold: 90,
      });
      let state: ContextReadback = {
        profileId: "work",
        runId: "run",
        requestId: "request",
        model: "model",
        capacity,
        state: "awaiting-consent",
        reason: "Capacity threshold reached",
        offer: {
          capacity,
          retainedRecordIds: ["latest"],
          removedRecordIds: ["older"],
          originals: [],
          disclosure: "Originals retain normal expiry.",
          plan: {
            id: "plan",
            requestId: "request",
            sourceSequence: "1",
            scope: {
              identity,
              clientId: "client",
              submissionId: "submission",
              profileId: "work",
            },
            parentId: null,
            providerId: "provider",
            accountBindingId: "account",
            model: "model",
            configRevision: "1",
            promptDigest: "digest",
            method: "summary",
            boundary: "next-request",
            sourceSequences: ["1"],
            retainedSequences: ["2"],
            originalReferences: [],
          },
        },
      };
      const catalog = new ProfileDraftCatalog({
        profiles: new Map([
          [
            "work",
            {
              status: "available",
              definition: {
                id: "work",
                displayName: "Work",
                revision: "1",
                sections: {},
              },
            },
          ],
        ]),
        schemas: {
          authReferences: { kind: "object", fields: {} },
          appearance: { kind: "object", fields: {} },
          permissionRequests: { kind: "object", fields: {} },
          pluginConfiguration: { kind: "namespaces" },
        },
        builtin: {
          revision: "1",
          sections: {
            authReferences: {},
            appearance: {},
            permissionRequests: {},
            pluginConfiguration: {},
          },
        },
        bindings: { credential: new Set(), model: new Set() },
      });
      const choices: unknown[] = [];
      const workspace = createClientWorkspace({
        presentationMode: mode,
        initialSnapshotFrame: frame,
        initialSnapshot: {
          connection: "connected",
          profile: { id: "work", label: "Work" },
          projection: replay.projection,
          transcript: [],
        },
        profilePeer: {
          ...createProfileEditorPeer(catalog, "context-actions"),
          getContextState: async () => state,
          decideContextConsent: async (target, choice) => {
            choices.push({ target, choice });
            state = { ...state, state: "declined", offer: null };
          },
        },
        sendFrame: async () => {
          assert.fail("consent must not submit a message");
        },
        requestResync: (reason) => {
          assert.fail(reason);
        },
      });
      const renderer = renderNode(createElement(workspace.Frame), {
        viewport: { columns: 120, rows: 50 },
        actions: workspace.actions,
      });
      try {
        await waitForNativeWorkspace(
          workspace,
          renderer,
          () => renderer.screen.queryByRole("button", { name: "Decline" }) !== null,
          "context consent is routed into the workspace",
        );
        const target = renderer.screen.getByRole("button", {
          name: "Decline",
        });
        if (route === "pointer") {
          const result = await renderer.user.clickTarget(target);
          assert.ok(result.ok);
          assert.equal(result.value.pointer?.activated, true);
        } else {
          for (let tabs = 0; tabs < 20 && renderer.screen.queryFocused() !== target.nodeId; tabs++)
            assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
          assert.equal(renderer.screen.queryFocused(), target.nodeId);
          const result = await renderer.user.keyboard({ key: "Enter" });
          assert.ok(result.ok);
          assert.equal(result.value.command?.commandId, "context.decline");
        }
        await waitForNativeWorkspace(
          workspace,
          renderer,
          () =>
            renderer.screen.queryByRole("dialog", {
              name: "Context compaction",
            }) === null,
          "declined offer is dismissed",
        );
        assert.deepEqual(choices, [
          {
            target: {
              profileId: "work",
              runId: "run",
              requestId: "request",
              planId: "plan",
            },
            choice: "decline",
          },
        ]);
      } finally {
        assert.ok(renderer.dispose().ok);
        workspace.dispose();
      }
    });
  }
}

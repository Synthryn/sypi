import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { testRender } from "../helpers/sypi-test-render.ts";
import type { EventHistoryIdentity } from "../../packages/protocol/src/event-contract.ts";
import { openSessionViewStore } from "../../packages/runtime/src/storage/session-views.ts";
import {
  runPrivateNativeApplication,
  type PrivateNativeWorkspace,
} from "../../apps/tui/src/main.tsx";
import { createPrivateProviderFixture } from "../fixtures/private-provider.ts";
import { enterNativeWorkspace, waitForNativeWorkspace } from "../helpers/native-workspace.ts";
import { borrowRoot } from "../helpers/react-view.ts";

function deferred(): { readonly promise: Promise<void>; resolve(): void } {
  let resolvePromise!: () => void;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: () => resolvePromise() };
}

function waitForWorkspaceText(
  workspace: PrivateNativeWorkspace,
  renderer: ReturnType<typeof testRender>,
  text: string,
): Promise<void> {
  return waitForNativeWorkspace(
    workspace,
    renderer,
    () => renderer.screen.captureText().includes(text),
    `workspace render of ${JSON.stringify(text)}`,
  );
}

void test(
  "private native Stop reaches the runtime and preserves the draft",
  { timeout: 60_000 },
  async () => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-stop-"));
    const workspaceDirectory = join(temporary, "workspace");
    const stateDirectory = join(temporary, "private-state");
    const allowedDirectory = join(workspaceDirectory, "allowed");
    const file = join(allowedDirectory, "notes.txt");
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(allowedDirectory, { mode: 0o700 });
    writeFileSync(file, "before\n", { mode: 0o600 });

    const provider = createPrivateProviderFixture({ holdFirstResponse: true });
    const providerAborted = deferred();
    const instrumentedProvider = {
      ...provider,
      fetcher: (async (input, init) => {
        if (!init?.signal) throw new Error("native request omitted its abort signal");
        init.signal.addEventListener("abort", () => providerAborted.resolve(), { once: true });
        return provider.fetcher(input, init);
      }) satisfies typeof fetch,
    };
    let historyIdentity: EventHistoryIdentity | undefined;
    let profileId = "";
    let stoppedSubmissionId = "";

    try {
      let released = false;
      try {
        await runPrivateNativeApplication({
          stateDirectory,
          workspaceDirectory,
          provider: instrumentedProvider,
          grants: [{ id: "fixture-files", directory: "allowed", operations: ["read", "edit"] }],
          runUi: async (workspace) => {
            const renderer = testRender(borrowRoot(workspace.source), {
              viewport: { columns: 100, rows: 42 },
              actionRegistry: workspace.source.actionRegistry,
            });
            await enterNativeWorkspace(workspace, renderer);
            try {
              assert.equal(renderer.native.acknowledgement.accepted, true);
              const initial = workspace.session.snapshot;
              assert.ok(initial);
              historyIdentity = initial.projection.identity;
              profileId = initial.profile.id;
              assert.equal(
                renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
                true,
              );

              const composer = renderer.screen.getByRole("textbox", { name: "Message input" });
              assert.equal((await renderer.user.clickTarget(composer)).ok, true);
              assert.equal(
                (await renderer.user.text("Inspect allowed/notes.txt and propose its replacement."))
                  .ok,
                true,
              );
              const previousIds = new Set(
                initial.projection.submissions.map((item) => item.submissionId),
              );
              const send = await renderer.user.clickTarget(
                renderer.screen.getByRole("button", { name: "send" }),
              );
              assert.equal(send.ok, true);

              await provider.firstRequestStarted;
              // The conversation column wraps at its padded width; the first line proves the progress rendered.
              await waitForWorkspaceText(workspace, renderer, "Inspecting the approved workspace");
              const active = workspace.session.snapshot?.projection.submissions.find(
                (item) => !previousIds.has(item.submissionId),
              );
              assert.ok(active);
              assert.equal(active.terminal, null);
              assert.equal(active.execution?.profileId, profileId);
              stoppedSubmissionId = active.submissionId;
              assert.equal(
                renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
                false,
              );

              assert.equal((await renderer.user.clickTarget(composer)).ok, true);
              assert.equal((await renderer.user.text("Keep this next draft.")).ok, true);
              assert.match(renderer.screen.captureText(), /Keep this next draft\./u);

              const stop = renderer.screen.getByRole("button", { name: "Stop" });
              assert.ok(stop.nodeId);
              const stopReceipt = await renderer.user.clickTarget(stop);
              assert.equal(stopReceipt.ok, true);
              if (!stopReceipt.ok) throw new Error("native Stop interaction failed");
              assert.equal(stopReceipt.value.handled, true);
              assert.equal(stopReceipt.value.route, "pointer");
              assert.equal(stopReceipt.value.pointer?.activated, true);

              await waitForWorkspaceText(workspace, renderer, "Stop pending");
              await providerAborted.promise;
              assert.equal(provider.firstResponseEnded(), false);
              assert.equal(provider.requests(), 1);
              assert.equal(
                workspace.session.snapshot?.projection.submissions.find(
                  (item) => item.submissionId === stoppedSubmissionId,
                )?.terminal,
                null,
                "the pending acknowledgement must not claim the held request is terminal",
              );
              assert.equal(readFileSync(file, "utf8"), "before\n");
              assert.match(renderer.screen.captureText(), /Keep this next draft\./u);

              provider.releaseFirstResponse();
              released = true;
              // SYPI-417 distinguishes a settled Stop from an unknown outcome.
              await waitForWorkspaceText(workspace, renderer, "Stopped");
              assert.match(renderer.screen.captureText(), /^\s*Stopped\s*$/mu);
              assert.doesNotMatch(renderer.screen.captureText(), /reconcile|outcome unknown/u);
              const stopped = workspace.session.snapshot;
              assert.ok(stopped);
              assert.deepEqual(stopped.projection.identity, historyIdentity);
              assert.equal(stopped.profile.id, profileId);
              assert.equal(
                stopped.projection.submissions.find(
                  (item) => item.submissionId === stoppedSubmissionId,
                )?.terminal,
                "cancelled",
              );
              assert.equal(
                renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
                true,
              );
              assert.match(renderer.screen.captureText(), /Keep this next draft\./u);
              assert.equal(provider.requests(), 1);
              assert.equal(readFileSync(file, "utf8"), "before\n");
            } finally {
              if (!released) {
                provider.releaseFirstResponse();
                released = true;
              }
              assert.equal(renderer.dispose().ok, true);
            }
          },
        });
      } finally {
        if (!released) provider.releaseFirstResponse();
      }

      assert.ok(historyIdentity);
      const saved = openSessionViewStore({ stateDirectory, workspaceDirectory })
        .loadSessionView(historyIdentity)
        .find((view) => view.submissionId === stoppedSubmissionId);
      assert.ok(saved);
      assert.equal(saved.status, "stopped");
      assert.equal(saved.effectStatus, "completed");
      assert.equal(saved.effects.length, 1);
      const savedProviderEffect = saved.effects[0];
      assert.ok(savedProviderEffect);
      assert.equal(savedProviderEffect.effectId, "__sypi_file_loop_provider_round_1__");
      assert.equal(savedProviderEffect.outcome, "completed");
      assert.equal(savedProviderEffect.recovery, "completed");
      assert.ok(savedProviderEffect.resultSequence);

      await runPrivateNativeApplication({
        stateDirectory,
        workspaceDirectory,
        provider: instrumentedProvider,
        runUi: async (workspace) => {
          const renderer = testRender(borrowRoot(workspace.source), {
            viewport: { columns: 100, rows: 42 },
            actionRegistry: workspace.source.actionRegistry,
          });
          await enterNativeWorkspace(workspace, renderer);
          try {
            await waitForWorkspaceText(workspace, renderer, "SYPI · stopped");
            const reopened = workspace.session.snapshot;
            assert.ok(reopened);
            assert.deepEqual(reopened.projection.identity, historyIdentity);
            assert.equal(reopened.profile.id, profileId);
            const reopenedView = openSessionViewStore({ stateDirectory, workspaceDirectory })
              .loadSessionView(reopened.projection.identity)
              .find((view) => view.submissionId === stoppedSubmissionId);
            assert.ok(reopenedView);
            assert.equal(reopenedView.status, "stopped");
            assert.equal(reopenedView.effectStatus, "completed");
            assert.equal(reopenedView.effects.length, 1);
            const reopenedProviderEffect = reopenedView.effects[0];
            assert.ok(reopenedProviderEffect);
            assert.equal(reopenedProviderEffect.effectId, "__sypi_file_loop_provider_round_1__");
            assert.equal(reopenedProviderEffect.resultSequence, savedProviderEffect.resultSequence);
            assert.equal(reopenedProviderEffect.outcome, "completed");
            assert.equal(reopenedProviderEffect.recovery, "completed");
            assert.equal(
              renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
              true,
            );
            assert.equal(
              provider.requests(),
              1,
              "reopening the saved view must not replay its producer",
            );
          } finally {
            assert.equal(renderer.dispose().ok, true);
          }
        },
      });
      assert.equal(provider.requests(), 1);
    } finally {
      provider.releaseFirstResponse();
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);

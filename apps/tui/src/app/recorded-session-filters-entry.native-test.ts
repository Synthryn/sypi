import { sessionCatalogFixture } from "../../../../tests/helpers/session-catalog.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as eventHandoff } from "node:timers/promises";
import { createElement } from "react";
import {
  baseCommandId,
  dispatchStale,
  mountNode,
  mountedAction,
} from "../../../../tests/helpers/action-spy.ts";
import type { UIActionContext } from "sytui";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { parseRecordedSessionFilterPage } from "../../../../packages/runtime/src/sessions/recorded-session-filters.ts";
import { createNativeJourney } from "../../../../tests/helpers/native-journey.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

await prepareMinimalPresentation();

void test("Full and Minimal filter saved sessions while current Stop remains owned", async () => {
  for (const mode of ["full", "minimal"] as const) {
    const identity = { runtimeId: "runtime", historyId: "history", sessionId: "current" };
    const execution = { profileId: "work", runId: "run", generation: "1", configRevision: "1" };
    const stop = { identity, execution, submissionId: "active-task", status: "active" as const };
    const frame = new TextEncoder().encode(
      `${JSON.stringify({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity,
        cursor: "0",
        state: {
          submissions: [
            {
              clientId: "private-user",
              submissionId: stop.submissionId,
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
    if (replay.status !== "applied") throw new Error("invalid saved search fixture");
    const catalog = new ProfileDraftCatalog({
      profiles: new Map([
        [
          "work",
          {
            status: "available",
            definition: { id: "work", displayName: "work", revision: "1", sections: {} },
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
    type FilterPage = Awaited<
      ReturnType<NonNullable<RemoteProfilePeer["pageFilteredRecordedSessions"]>>
    >;
    type Filter = FilterPage["filter"];
    const requests: { filter: Filter; resolve: (page: FilterPage) => void }[] = [];
    const reads: unknown[] = [];
    const stops: unknown[][] = [];
    const effects: string[] = [];
    const stored = { ...identity, sessionId: "older" };
    const workspace = createClientWorkspace({
      initialSnapshot: {
        connection: "connected",
        profile: { id: "work", label: "work" },
        projection: replay.projection,
        transcript: [
          {
            id: "retained",
            kind: "assistant",
            status: "completed",
            content: "Retained transcript",
          },
        ],
      },
      initialSnapshotFrame: frame,
      initialStopTarget: stop,
      presentationMode: mode,
      profilePeer: {
        ...createProfileEditorPeer(catalog, "saved-session-filter-entry"),
        async pageSessionCatalog() {
          return sessionCatalogFixture({ sessions: [stored], nextCursor: null, truncated: false });
        },
        pageFilteredRecordedSessions(filter) {
          return new Promise<FilterPage>((resolve) => requests.push({ filter, resolve }));
        },
        async pageRecordedMessages(requestIdentity, selection) {
          reads.push({ identity: requestIdentity, selection });
          assert.deepEqual(requestIdentity, stored);
          assert.deepEqual(selection, { submissionId: "saved-7" });
          return {
            identity: stored,
            status: "available",
            submissionId: "saved-7",
            profileId: "stored-profile",
            admissionSequence: "7",
            cursor: "text-cut",
            nextCursor: null,
            messages: [
              {
                sequence: "8",
                kind: "assistant-message",
                offset: 0,
                text: "HOST EXACT saved",
                final: true,
              },
            ],
          };
        },
        async listReportedModels() {
          effects.push("models");
          throw new Error("unexpected model discovery");
        },
        async selectProfile() {
          effects.push("profile");
          throw new Error("unexpected profile switch");
        },
      },
      async sendFrame() {
        effects.push("send");
      },
      requestResync() {
        throw new Error("unexpected resync");
      },
      approvalPeer: {
        async stopSession(...args) {
          stops.push(args);
        },
        async decideApproval() {
          effects.push("approval");
        },
      },
    });
    const { renderer, registry } = mountNode(createElement(workspace.Frame), {
      // Minimal insets its content by 4 columns, so 58 leaves the 54 the view's notices need.
      viewport: { columns: mode === "full" ? 80 : 58, rows: 24 },
      actions: workspace.actions,
      keymap: workspace.keymap,
    });
    async function idle() {
      await eventHandoff();
      assert.ok((await renderer.user.idle()).ok);
    }
    const { click, searchCommands } = createNativeJourney(renderer, idle);
    async function keyboardActivate(name: string) {
      const target = renderer.screen.getByRole("button", { name }).nodeId;
      for (let tabs = 0; tabs < 30 && renderer.screen.queryFocused() !== target; tabs++) {
        assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
        await idle();
      }
      assert.equal(renderer.screen.queryFocused(), target);
      const receipt = await renderer.user.keyboard({ key: "Enter" });
      assert.ok(receipt.ok);
      await idle();
    }
    function retain(commandId: string) {
      const target = renderer.output.interaction.commandTargets.find(
        (commandTarget) => baseCommandId(commandTarget.semanticCommandId) === commandId,
      );
      assert.ok(target);
      const action = mountedAction(registry, commandId);
      const input: UIActionContext = {
        commandId: target.semanticCommandId,
        actionId: String(target.actionId),
        nodeId: String(target.nodeId),
        inputRoute: "pointer",
        gesture: "activate",
        button: "primary",
      };
      return () => action(input);
    }
    function response(filter: Filter, sessionId = "older", legacy = false): FilterPage {
      const parsed = parseRecordedSessionFilterPage({
        scope: { runtimeId: identity.runtimeId, historyId: identity.historyId },
        filter,
        cursor: "filter-cut",
        nextCursor: null,
        metadataTiming: "current-records",
        sessions: [
          {
            identity: { ...stored, sessionId },
            submissionId: "saved-7",
            profileId: legacy ? null : (filter.profileId ?? "stored-profile"),
            admissionSequence: "7",
            recovery: filter.recovery ?? "completed",
          },
        ],
      });
      assert.ok(parsed);
      return parsed;
    }
    async function entry() {
      await click("button", "Filter recorded sessions");
      await click("textbox", "Saved profile ID (empty means All)");
      assert.ok((await renderer.user.fill("stored-profile")).ok);
      await idle();
    }
    const transcript = [
      { id: "retained", kind: "assistant", status: "completed", content: "Retained transcript" },
    ];
    try {
      assert.deepEqual(workspace.session.snapshot?.transcript, transcript);
      await click("textbox", "Message input");
      assert.ok((await renderer.user.text("retained filter draft")).ok);
      await idle();
      await searchCommands("Recorded identities");
      await click("listitem", "Recorded identities");
      if (mode === "full") await keyboardActivate("Filter recorded sessions");
      else await click("button", "Filter recorded sessions");
      assert.equal(requests.length, 0);
      await click("textbox", "Saved profile ID (empty means All)");
      assert.ok((await renderer.user.fill("stored-profile")).ok);
      await idle();
      await click("button", "Recovery: All");
      assert.equal(requests.length, 0, "entry and edits do not query");
      const staleApply = retain("recordedSessionFilters.apply");
      await click("button", "Apply/Refresh");
      const staleRequest = requests[0];
      assert.ok(staleRequest);
      assert.deepEqual(staleRequest.filter, { profileId: "stored-profile", recovery: "pending" });
      // Minimal draws Stop only in the session status line, so away from it Escape is the owner.
      const targets = renderer.output.interaction.commandTargets.filter(
        (target) => baseCommandId(target.semanticCommandId) === "workspace.stop",
      );
      const receipt = await renderer.user.keyboard({ key: "Escape" });
      assert.ok(receipt.ok);
      if (mode === "full")
        assert.ok(targets.some((target) => target.commandId === receipt.value.command?.commandId));
      await idle();
      assert.deepEqual(stops, [[identity, stop.submissionId, execution]]);
      await click("button", "Close");
      await dispatchStale(staleApply);
      staleRequest.resolve(response(staleRequest.filter, "STALE"));
      await idle();
      assert.equal(requests.length, 1);
      assert.doesNotMatch(renderer.screen.captureText(), /STALE/u);
      await entry();
      await click("button", "Recovery: All");
      await click("button", "Apply/Refresh");
      const freshRequest = requests[1];
      assert.ok(freshRequest);
      freshRequest.resolve(response(freshRequest.filter));
      await idle();
      assert.match(renderer.screen.captureText(), /Current recovery records/u);
      await click("listitem", "older · pending");
      await click("button", "Read selected");
      assert.deepEqual(reads, [], "opening selected metadata does not load text");
      await click("button", "Load");
      assert.deepEqual(reads, [{ identity: stored, selection: { submissionId: "saved-7" } }]);
      assert.match(renderer.screen.captureText(), /HOST EXACT saved/u);
      assert.ok(renderer.native.applied.nativeFrame);
      await click("button", "Close");
      await click("button", "Clear All");
      assert.equal(
        renderer.screen.getByRole("textbox", {
          name: "Saved profile ID (empty means All)",
        }).node?.value,
        "",
      );
      assert.ok(renderer.screen.getByRole("button", { name: "Recovery: All" }));
      await click("button", "Apply/Refresh");
      const legacyRequest = requests[2];
      assert.ok(legacyRequest);
      assert.deepEqual(legacyRequest.filter, { profileId: null, recovery: null });
      legacyRequest.resolve(response(legacyRequest.filter, "legacy", true));
      await idle();
      await click("listitem", "legacy · completed");
      assert.match(renderer.screen.captureText(), /metadata only/u);
      const readsBeforeLegacy = reads.length;
      await renderer.user.clickTarget(
        renderer.screen.getByRole("button", { name: "Read selected" }),
      );
      await idle();
      assert.equal(reads.length, readsBeforeLegacy);
      assert.match(renderer.screen.captureText(), /metadata only/u);
      await click("button", "Apply/Refresh");
      workspace.disconnect();
      const disconnectedRequest = requests[3];
      assert.ok(disconnectedRequest);
      disconnectedRequest.resolve(response(disconnectedRequest.filter, "DISCONNECTED"));
      await idle();
      assert.doesNotMatch(renderer.screen.captureText(), /DISCONNECTED/u);
      assert.equal(workspace.session.snapshot?.connection, "disconnected");
      const libraryCloseTargets = renderer.output.interaction.commandTargets.filter(
        (target) => baseCommandId(target.semanticCommandId) === "library.close",
      );
      assert.equal(libraryCloseTargets.length, 1);
      assert.equal(
        renderer.output.interaction.commandTargets.some(
          (target) => baseCommandId(target.semanticCommandId) === "recordedSessionFilters.close",
        ),
        false,
        "disconnect disposes the filtered child and returns to Library",
      );
      const libraryClose = libraryCloseTargets[0];
      assert.ok(libraryClose);
      const closeReceipt = await renderer.user.clickTarget(
        renderer.screen.getByRole("button", { name: "Close" }),
      );
      assert.ok(closeReceipt.ok);
      assert.equal(closeReceipt.value.pointer?.activated, true);
      assert.equal(closeReceipt.value.command?.commandId, libraryClose.commandId);
      await idle();
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "retained filter draft",
      );
      assert.deepEqual(workspace.session.snapshot?.transcript, transcript);
      assert.deepEqual(effects, []);
    } finally {
      renderer.dispose();
      workspace.dispose();
    }
  }
});

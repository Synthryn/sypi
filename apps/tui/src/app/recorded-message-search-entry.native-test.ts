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
import { parseRecordedMessageSearchPage } from "../../../../packages/runtime/src/sessions/recorded-message-search.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

await prepareMinimalPresentation();

void test("Full and Minimal explicitly search saved messages while current Stop remains owned", async () => {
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
    type SearchPage = Awaited<ReturnType<NonNullable<RemoteProfilePeer["searchRecordedMessages"]>>>;
    const requests: { query: string; resolve: (page: SearchPage) => void }[] = [];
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
        ...createProfileEditorPeer(catalog, "saved-message-search-entry"),
        async pageSessionCatalog() {
          return sessionCatalogFixture({ sessions: [stored], nextCursor: null, truncated: false });
        },
        searchRecordedMessages(query) {
          return new Promise<SearchPage>((resolve) => requests.push({ query, resolve }));
        },
        async pageRecordedMessages(requestIdentity, selection) {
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
                text: "HOST EXACT needle",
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
      // Minimal insets its content by 4 columns; 58 leaves the view the width it needs.
      viewport: { columns: mode === "full" ? 80 : 58, rows: 24 },
      actions: workspace.actions,
      keymap: workspace.keymap,
    });
    let idleOk: boolean | undefined;
    function witness(query: string | undefined) {
      return JSON.stringify({
        mode: `${mode === "full" ? "Full80" : "Minimal40"}x24`,
        query,
        idleOk,
        text: renderer.screen.captureText().slice(0, 2000),
        roles: renderer.output.accessibility.nodes.slice(0, 8).map((node) => ({
          role: node.role,
          name: node.name.slice(0, 100),
          bounds: node.bounds,
        })),
      });
    }
    async function idle() {
      const receipt = await renderer.user.idle();
      idleOk = receipt.ok;
      assert.ok(receipt.ok, witness(requests.at(-1)?.query));
    }
    function waitForSavedHit(query: string) {
      return new Promise<void>((resolve, reject) => {
        let unsubscribe: (() => void) | undefined;
        let settled = false;
        let checking = false;
        const finish = (error?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          unsubscribe?.();
          if (error) reject(error);
          else resolve();
        };
        const check = () => {
          if (settled || checking) return;
          checking = true;
          void renderer.user
            .idle()
            .then((receipt) => {
              checking = false;
              idleOk = receipt.ok;
              if (!receipt.ok) finish(new Error(`native idle failed: ${witness(query)}`));
              else if (
                renderer.screen.captureText().includes("Select a match;") &&
                renderer.output.accessibility.nodes.some(
                  (node) =>
                    node.role === "listitem" && node.name === "older · assistant-message · 8",
                )
              )
                finish();
              return null;
            })
            .catch((cause: unknown) =>
              finish(new Error(`saved result check failed: ${witness(query)}`, { cause })),
            );
        };
        const timer = setTimeout(
          () => finish(new Error(`saved result timed out: ${witness(query)}`)),
          5000,
        );
        unsubscribe = workspace.subscribe(check);
        check();
      });
    }
    async function click(role: "button" | "textbox" | "listitem", name: string) {
      const receipt = await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }));
      assert.ok(receipt.ok);
      assert.equal(receipt.value.pointer?.activated, true);
      await idle();
    }
    async function clickSavedSearch() {
      const targets = renderer.output.interaction.commandTargets.filter(
        (entry) => baseCommandId(entry.semanticCommandId) === "recordedMessageSearch.search",
      );
      assert.equal(targets.length, 1);
      const target = targets[0];
      assert.ok(target);
      const parents = new Map(
        renderer.output.interaction.parents.map((entry) => [String(entry.childId), entry.parentId]),
      );
      function contains(ancestor: string, descendant: string) {
        const visited = new Set<string>();
        let current: string | null = descendant;
        while (current !== null && !visited.has(current)) {
          if (current === ancestor) return true;
          visited.add(current);
          const parent = parents.get(current);
          current = parent === null || parent === undefined ? null : String(parent);
        }
        return false;
      }
      const buttons = renderer.output.accessibility.nodes.filter(
        (node) =>
          node.role === "button" &&
          node.name === "Search" &&
          (contains(node.id, String(target.nodeId)) || contains(String(target.nodeId), node.id)),
      );
      assert.equal(buttons.length, 1, "saved search command must resolve to one public button");
      const node = buttons[0];
      assert.ok(node);
      const receipt = await renderer.user.clickTarget({
        nodeId: node.id,
        role: node.role,
        name: node.name,
        text: node.name,
        node,
      });
      assert.ok(receipt.ok);
      assert.equal(receipt.value.pointer?.activated, true);
      assert.equal(receipt.value.command?.commandId, target.commandId);
      await idle();
    }
    function retain(commandId: string) {
      const target = renderer.output.interaction.commandTargets.find(
        (entry) => baseCommandId(entry.semanticCommandId) === commandId,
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
    async function searchEntry() {
      await click("button", "Search saved messages");
      await click("textbox", "Saved text query");
      assert.ok((await renderer.user.fill("needle")).ok);
      await idle();
    }
    function response(query: string, excerpt: string): SearchPage {
      const parsed = parseRecordedMessageSearchPage(
        JSON.parse(
          JSON.stringify({
            scope: { runtimeId: identity.runtimeId, historyId: identity.historyId },
            query,
            cursor: "search-cut",
            nextCursor: null,
            hits: [
              {
                identity: stored,
                submissionId: "saved-7",
                profileId: "stored-profile",
                admissionSequence: "7",
                messageSequence: "8",
                kind: "assistant-message",
                excerpt,
                excerptTruncated: false,
              },
            ],
          }),
        ),
      );
      assert.ok(parsed);
      return parsed;
    }
    try {
      assert.deepEqual(workspace.session.snapshot?.transcript, [
        { id: "retained", kind: "assistant", status: "completed", content: "Retained transcript" },
      ]);
      await click("textbox", "Message input");
      assert.ok((await renderer.user.text("retained search draft")).ok);
      await idle();
      if (renderer.screen.queryByRole("button", { name: "Search" }))
        await click("button", "Search");
      else {
        assert.ok((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok);
        await idle();
      }
      await click("textbox", "Scoped search");
      assert.ok((await renderer.user.fill("@commands Recorded identities")).ok);
      await idle();
      await click("listitem", "Recorded identities");
      await searchEntry();
      assert.equal(requests.length, 0, "entry and typing must not search");
      const staleSearch = retain("recordedMessageSearch.search");
      await clickSavedSearch();
      assert.equal(requests.length, 1);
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
      await dispatchStale(staleSearch);
      const staleRequest = requests[0];
      assert.ok(staleRequest);
      assert.equal(staleRequest.query, "needle", witness(staleRequest.query));
      staleRequest.resolve(response("needle", "STALE needle"));
      await eventHandoff();
      await idle();
      assert.equal(requests.length, 1);
      assert.doesNotMatch(renderer.screen.captureText(), /STALE/u);
      await searchEntry();
      await clickSavedSearch();
      const freshRequest = requests[1];
      assert.ok(freshRequest);
      assert.equal(freshRequest.query, "needle", witness(freshRequest.query));
      freshRequest.resolve(response("needle", "fresh needle"));
      await eventHandoff();
      await idle();
      await waitForSavedHit(freshRequest.query);
      await click("listitem", "older · assistant-message · 8");
      assert.match(renderer.screen.captureText(), /Admission: 7/u);
      await click("button", "Read selected");
      await click("button", "Load");
      assert.match(renderer.screen.captureText(), /HOST EXACT needle/u);
      assert.ok(renderer.native.applied.nativeFrame);
      await click("button", "Close");
      await click("button", "Close");
      await searchEntry();
      await clickSavedSearch();
      workspace.disconnect();
      const disconnectedRequest = requests[2];
      assert.ok(disconnectedRequest);
      assert.equal(disconnectedRequest.query, "needle", witness(disconnectedRequest.query));
      disconnectedRequest.resolve(response("needle", "DISCONNECTED needle"));
      await eventHandoff();
      await idle();
      assert.doesNotMatch(renderer.screen.captureText(), /DISCONNECTED/u);
      assert.match(renderer.screen.captureText(), /unavailable/u);
      await click("button", "Close");
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "retained search draft",
      );
      assert.deepEqual(workspace.session.snapshot?.transcript, [
        { id: "retained", kind: "assistant", status: "completed", content: "Retained transcript" },
      ]);
      assert.deepEqual(effects, []);
    } finally {
      renderer.dispose();
      workspace.dispose();
    }
  }
});

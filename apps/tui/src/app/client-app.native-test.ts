import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ComponentTestRendererException, type testRender } from "@sytui/testing";
import { createElement } from "react";
import {
  baseCommandId,
  dispatchRefused,
  mountedAction,
  mountNode,
  type MountedNode,
} from "../../../../tests/helpers/action-spy.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  ResolutionInput,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  replayEventProjection,
  type LifecycleEvent,
} from "../../../../packages/protocol/src/event-contract.ts";
import {
  encodeRpcNotification,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import type {
  ManagedFileApprovalRequest,
  ManagedFileOwnerPort,
} from "../../../../packages/runtime/src/tools/managed-files.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import {
  createRuntimeClientPeer,
  type ClientTurnDisplayResult,
} from "../../../../packages/runtime/src/sessions/client-turn-peer.ts";
import { openJournal, type Journal } from "../../../../packages/runtime/src/storage/journal.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import {
  createRemoteProfilePeer,
  type RemoteWorkspaceSnapshot,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { createClientWorkspace } from "./client-app.tsx";
import { topBarPlan } from "./workspace-topbar.tsx";
import { prepareFullPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

type RuntimeClientSendResult = Awaited<
  ReturnType<ReturnType<typeof createRuntimeClientPeer>["sendFrame"]>
>;

const history = {
  runtimeId: "runtime-1",
  historyId: "history-1",
  sessionId: "session-1",
};
const firstExecution: ExecutionIdentity = {
  profileId: "profile-work",
  runId: "run-work",
  generation: "generation-work",
  configRevision: "revision-work",
};
const secondExecution: ExecutionIdentity = {
  profileId: "profile-research",
  runId: "run-research",
  generation: "generation-research",
  configRevision: "revision-research",
};
const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: {
    kind: "object",
    fields: { theme: { kind: "string", required: true } },
  },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

/** Settings replaces the workspace top bar, so its Session route is the command palette. */
async function showSession(renderer: ReturnType<typeof testRender>): Promise<void> {
  assert.ok((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok);
  await renderer.user.idle();
  assert.ok(
    (
      await renderer.user.clickTarget(
        renderer.screen.getByRole("textbox", { name: "Scoped search" }),
      )
    ).ok,
  );
  assert.ok((await renderer.user.fill("@commands Session")).ok);
  await renderer.user.idle();
  assert.ok(
    (await renderer.user.clickTarget(renderer.screen.getByRole("listitem", { name: "Session" })))
      .ok,
  );
  await renderer.user.idle();
}

function wireFrame(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value)}\n`);
}

function submissionIdFromFrame(frame: Uint8Array): string {
  const request = parseRpcEnvelope(frame);
  if (request.kind !== "request" || request.method !== "client.session.submit")
    throw new Error("captured frame is not a session submission");
  const params = request.params as Record<string, unknown> | undefined;
  const submissionId = params?.["sequenceId"];
  if (typeof submissionId !== "string" || submissionId.length === 0)
    throw new Error("session submission omitted its intent key");
  return submissionId;
}

function plainControlObject(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("captured RPC value is not an object");
  return { ...(value as ControlObject) };
}

function initialSnapshotFrame(): Uint8Array {
  return wireFrame({
    kind: "snapshot",
    version: { major: 1, minor: 0 },
    identity: history,
    cursor: "0",
    state: {
      submissions: [
        {
          clientId: "client-1",
          submissionId: "submission-work",
          disposition: "started",
          execution: firstExecution,
          terminal: null,
        },
      ],
      completedStreams: [],
      waitingApprovals: [],
      runtime: "active",
    },
    recent: [],
  });
}

function eventFrame(cursor: string, event: LifecycleEvent): Uint8Array {
  return wireFrame({
    kind: "event",
    version: { major: 1, minor: 0 },
    identity: history,
    cursor,
    event,
  });
}

function syntheticFunctionCall(
  itemId: string,
  callId: string,
  name: string,
  args: string,
): ControlObject {
  return {
    id: itemId,
    type: "function_call",
    call_id: callId,
    name,
    arguments: args,
  };
}

function syntheticAssistantMessage(itemId: string, text: string): ControlObject {
  return {
    id: itemId,
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text }],
  };
}

function syntheticResponse(responseId: string, output: readonly ControlObject[]): Response {
  const events: ControlObject[] = [];
  for (const [outputIndex, item] of output.entries()) {
    events.push({
      type: "response.output_item.added",
      response_id: responseId,
      output_index: outputIndex,
      item,
    });
    if (item["type"] === "function_call") {
      const itemId = item["id"];
      const args = item["arguments"];
      if (typeof itemId !== "string" || typeof args !== "string") {
        throw new Error("synthetic function call is incomplete");
      }
      events.push({
        type: "response.function_call_arguments.done",
        response_id: responseId,
        output_index: outputIndex,
        item_id: itemId,
        arguments: args,
      });
    }
    events.push({
      type: "response.output_item.done",
      response_id: responseId,
      output_index: outputIndex,
      item,
    });
  }
  events.push({
    type: "response.completed",
    response_id: responseId,
    response: { id: responseId, status: "completed", output },
  });
  const body = events
    .map((event) => {
      const type = event["type"];
      if (typeof type !== "string") throw new Error("synthetic provider event has no type");
      return `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
    })
    .join("");
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

function available(
  id: string,
  displayName: string,
  revision: string,
  sections: ProfileDefinition["sections"],
): ProfileEntry {
  return {
    status: "available",
    definition: { id, displayName, revision, sections },
  };
}

function createCatalog() {
  return new ProfileDraftCatalog({
    profiles: new Map([
      [
        "profile-work",
        available("profile-work", "Work", "work-1", {
          appearance: { local: { theme: "light" } },
        }),
      ],
      [
        "profile-research",
        available("profile-research", "Research", "research-1", {
          appearance: { local: { theme: "light" } },
        }),
      ],
    ]),
    schemas,
    builtin: {
      revision: "builtin-1",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    } satisfies ResolutionInput["builtin"],
    bindings: { credential: new Set(), model: new Set() },
  });
}

function profilePeer(catalog: ProfileDraftCatalog) {
  const clientId = "native-workspace";
  let createdId = 0;
  return {
    openDraft: (profileId: string) => {
      catalog.openDraft(clientId, profileId);
    },
    resolveDraft: (profileId: string) => catalog.resolve(clientId, profileId),
    hasUnsavedChanges: (profileId: string) => catalog.hasUnsavedChanges(clientId, profileId),
    setAppearanceTheme(profileId: string, theme: "light" | "dark"): void {
      const draft = catalog.getDraft(clientId, profileId) ?? catalog.openDraft(clientId, profileId);
      const appearance = draft.sections.appearance ?? {};
      catalog.updateDraft(clientId, profileId, {
        ...draft.sections,
        appearance: { ...appearance, local: { ...appearance.local, theme } },
      });
    },
    discardDraft: (profileId: string) => catalog.discardDraft(clientId, profileId),
    saveDraft: (profileId: string) => catalog.saveDraft(clientId, profileId),
    createProfile: (displayName: string) =>
      catalog.createProfile(`created-${++createdId}`, displayName),
    saveDraftAsCopy: (sourceProfileId: string, displayName: string) =>
      catalog.saveDraftAsCopy(clientId, sourceProfileId, `copy-${++createdId}`, displayName),
  };
}

async function profileDeletionCompletion<T>(request: Promise<T>, phase: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${phase} did not settle within 5000ms`)), 5000);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

void test("runtime approval publishes one settled workspace frame", async () => {
  const frame = initialSnapshotFrame();
  const replay = replayEventProjection(frame, []);
  assert.equal(replay.status, "applied");
  if (replay.status !== "applied") throw new Error("invalid runtime fixture");
  const workspace = createClientWorkspace({
    initialStopTarget: {
      identity: history,
      execution: firstExecution,
      submissionId: "submission-work",
      status: "active",
    },
    initialSnapshotFrame: frame,
    initialSnapshot: {
      connection: "connected",
      profile: { id: "profile-work", label: "Work" },
      projection: replay.projection,
      transcript: [],
    },
    profilePeer: profilePeer(createCatalog()),
    requestResync: (reason) => {
      throw new Error(reason);
    },
    sendFrame: async () => {
      throw new Error("an approval notice must not submit");
    },
  });
  const renderer = mountNode(createElement(workspace.Frame), {
    viewport: { columns: 60, rows: 24 },
    actions: workspace.actions,
    keymap: workspace.keymap,
  }).renderer;
  let publications = 0;
  const detach = workspace.subscribe(() => publications++);
  try {
    await renderer.user.idle();
    publications = 0;
    workspace.receiveNotification(
      encodeRpcNotification("runtime.approval.pending", {
        approvalId: "approval-a",
        approvalBinding: "binding-a",
        execution: { ...firstExecution },
        operation: "edit",
        principal: { kind: "model", provider: "responses", model: "model-a" },
        grantId: "grant-a",
        path: "original-a.txt",
        resourcePath: "/workspace-a/original-a.txt",
        expectedRevision: "file-revision-a",
        replacementDigest: "digest-a",
        replacement: "replacement-a",
      }),
    );
    assert.equal(publications, 1, "nested child updates must not render intermediate states");
    assert.ok((await renderer.user.idle()).ok);
    assert.equal(workspace.getPendingApproval()?.approvalId, "approval-a");
    assert.match(renderer.screen.captureText(), /original-a.txt/u);
  } finally {
    detach();
    renderer.dispose();
    workspace.dispose();
  }
});

void test(
  "profile deletion replies remain fenced to their runtime owner",
  { timeout: 100_000 },
  async (context) => {
    const completion = profileDeletionCompletion;
    function snapshot(runtimeId: string, profileId = "profile-work"): RemoteWorkspaceSnapshot {
      const identity = {
        runtimeId,
        historyId: `history-${runtimeId}`,
        sessionId: `session-${runtimeId}`,
      };
      const frame = wireFrame({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity,
        cursor: "0",
        state: {
          submissions: [],
          completedStreams: [],
          waitingApprovals: [],
          runtime: "active",
        },
        recent: [],
      });
      const replay = replayEventProjection(frame, []);
      assert.ok(replay.status === "applied");
      return {
        snapshotFrame: frame,
        savedSidebar: { status: "unavailable", reason: "producer-unavailable" },
        runtime: {
          connection: "connected",
          profile: {
            id: profileId,
            label: profileId === "profile-work" ? "Work" : "Research",
          },
          projection: replay.projection,
          transcript: [
            {
              id: `message-${runtimeId}`,
              kind: "assistant",
              status: "running",
              title: "assistant",
              content: `History belonging to ${runtimeId}`,
            },
          ],
        },
        profiles: [],
        providerLabel: "Configured provider",
      };
    }
    for (const stale of [true, false]) {
      const a = snapshot("runtime-A");
      const b = snapshot("runtime-B");
      const replacement = snapshot("runtime-A", "profile-research");
      const catalog = createCatalog();
      const base = createProfileEditorPeer(catalog, "native-workspace");
      let signalEntered!: () => void;
      let releaseReply!: () => void;
      const entered = new Promise<void>((resolve) => {
        signalEntered = resolve;
      });
      const release = new Promise<void>((resolve) => {
        releaseReply = resolve;
      });
      let deleteCalls = 0;
      let reply: Promise<RemoteWorkspaceSnapshot> | undefined;
      const workspace = createClientWorkspace({
        initialSnapshotFrame: a.snapshotFrame,
        initialSnapshot: a.runtime,
        profilePeer: {
          ...base,
          deleteProfile(profileId) {
            deleteCalls++;
            reply = (async () => {
              await base.deleteProfile?.(profileId);
              signalEntered();
              await release;
              return replacement;
            })();
            return reply;
          },
        },
        requestResync: (reason) => {
          throw new Error(`Unexpected resync: ${reason}`);
        },
        sendFrame: async () => {
          throw new Error("No provider request belongs to deletion");
        },
      });
      const renderer = mountNode(createElement(workspace.Frame), {
        viewport: { columns: 80, rows: 40 },
        actions: workspace.actions,
        keymap: workspace.keymap,
      }).renderer;
      async function click(name: string, commandId: string): Promise<void> {
        const result = await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name }),
        );
        assert.ok(result.ok, `Native ${name} action failed`);
        assert.equal(result.value.route, "pointer");
        assert.equal(baseCommandId(result.value.command?.commandId), commandId);
        assert.equal(result.value.pointer?.activated, true);
        await renderer.user.idle();
      }
      let failed = false;
      let primaryFailure: unknown;
      const cleanupFailures: unknown[] = [];
      try {
        assert.equal(renderer.native.acknowledgement.accepted, true);
        await click("Profiles", "workspace.profiles");
        await renderer.screen.waitForText(/Temporary preview/u);
        await click("Delete profile", "profile.delete.request");
        await click("Confirm delete", "profile.delete.confirm");
        await completion(entered, "actual A delete effect");
        assert.equal(deleteCalls, 1);
        assert.equal(catalog.getEditorState("native-workspace", "profile-work"), null);
        if (stale) {
          workspace.updateSnapshot(b.runtime, b.snapshotFrame, undefined, undefined);
          await renderer.user.idle();
          await showSession(renderer);
          const composer = renderer.screen.getByRole("textbox", {
            name: "Message input",
          });
          assert.equal((await renderer.user.clickTarget(composer)).ok, true);
          assert.equal((await renderer.user.text("B keeps this draft")).ok, true);
          await renderer.user.idle();
          const before = workspace.session.snapshot;
          assert.ok(before);
          const beforeFrame = renderer.screen.captureText();
          assert.match(beforeFrame, /History belonging to runtime-B/u);
          releaseReply();
          assert.ok(reply);
          await completion(reply, "actual stale A delete reply");
          await renderer.user.idle();
          assert.deepEqual(workspace.session.snapshot, before);
          assert.deepEqual(
            workspace.session.snapshot?.projection.identity,
            b.runtime.projection.identity,
          );
          assert.equal(workspace.session.snapshot?.profile.id, "profile-work");
          assert.equal(
            renderer.screen.getByRole("textbox", { name: "Message input" }).nodeId,
            composer.nodeId,
          );
          assert.match(renderer.screen.captureText(), /B keeps this draft/u);
          assert.match(renderer.screen.captureText(), /History belonging to runtime-B/u);
          assert.equal(renderer.screen.queryByRole("button", { name: "Close editor" }), null);
        } else {
          releaseReply();
          assert.ok(reply);
          await completion(reply, "current-owner A delete reply");
          await renderer.user.idle();
          assert.equal(workspace.session.snapshot?.profile.id, "profile-research");
          assert.deepEqual(
            workspace.session.snapshot?.projection.identity,
            a.runtime.projection.identity,
          );
          assert.ok(renderer.screen.queryByRole("textbox", { name: "Message input" }));
          assert.equal(renderer.screen.queryByRole("button", { name: "Close editor" }), null);
        }
        assert.equal(deleteCalls, 1);
      } catch (cause) {
        failed = true;
        primaryFailure = cause;
        context.diagnostic(
          JSON.stringify({
            stale,
            deleteCalls,
            identity: workspace.session.snapshot?.projection.identity,
            profile: workspace.session.snapshot?.profile,
            frame: renderer.screen.captureText().slice(0, 5000),
          }),
        );
      } finally {
        releaseReply();
        try {
          if (reply) await completion(reply, "fixture-owned delete reply cleanup");
        } catch (cause) {
          cleanupFailures.push(cause);
        }
        try {
          assert.equal(renderer.dispose().ok, true);
        } catch (cause) {
          cleanupFailures.push(cause);
        }
        try {
          workspace.dispose();
        } catch (cause) {
          cleanupFailures.push(cause);
        }
      }
      if (cleanupFailures.length)
        throw new AggregateError(
          failed ? [primaryFailure, ...cleanupFailures] : cleanupFailures,
          "Deletion owner regression or cleanup failed",
        );
      if (failed) throw primaryFailure;
    }
  },
);

void test(
  "profile deletion preparation can be withdrawn before dispatch",
  { timeout: 100_000 },
  async (context) => {
    const completion = profileDeletionCompletion;
    for (const returnBeforeRelease of [true, false]) {
      const frame = initialSnapshotFrame();
      const replay = replayEventProjection(frame, []);
      assert.ok(replay.status === "applied");
      const a: RemoteWorkspaceSnapshot = {
        snapshotFrame: frame,
        savedSidebar: { status: "unavailable", reason: "producer-unavailable" },
        runtime: {
          connection: "connected",
          profile: { id: "profile-work", label: "Work" },
          projection: replay.projection,
          transcript: [
            {
              id: "preparation-history",
              kind: "assistant",
              status: "running",
              title: "assistant",
              content: "Preparation history remains here",
            },
          ],
        },
        profiles: [],
        providerLabel: "Configured provider",
      };
      const bFrame = wireFrame({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity: {
          runtimeId: "runtime-B",
          historyId: "history-B",
          sessionId: "session-B",
        },
        cursor: "0",
        state: {
          submissions: [],
          completedStreams: [],
          waitingApprovals: [],
          runtime: "active",
        },
        recent: [],
      });
      const replayB = replayEventProjection(bFrame, []);
      assert.ok(replayB.status === "applied");
      const b = {
        ...a.runtime,
        profile: { id: "profile-research", label: "Research" },
        projection: replayB.projection,
      };
      const catalog = createCatalog();
      const base = createProfileEditorPeer(catalog, "native-workspace");
      const desiredName = "Prepared Work";
      let signalName!: () => void;
      let releaseName!: () => void;
      const nameEntered = new Promise<void>((resolve) => {
        signalName = resolve;
      });
      const nameGate = new Promise<void>((resolve) => {
        releaseName = resolve;
      });
      let heldNameReply:
        | Promise<Awaited<ReturnType<NonNullable<typeof base.updateDraftName>>>>
        | undefined;
      let typing: ReturnType<ReturnType<typeof testRender>["user"]["fill"]> | undefined;
      let deleteCalls = 0;
      let openCalls = 0;
      let signalOpen!: () => void;
      const openEntered = new Promise<void>((resolve) => {
        signalOpen = resolve;
      });
      let openRequest: ReturnType<NonNullable<typeof base.openProfileEditor>> | undefined;
      const workspace = createClientWorkspace({
        initialSnapshotFrame: a.snapshotFrame,
        initialSnapshot: a.runtime,
        profilePeer: {
          ...base,
          openProfileEditor(...args) {
            openCalls++;
            const open = base.openProfileEditor?.bind(base);
            assert.ok(open);
            const request = open(...args);
            openRequest = request;
            signalOpen();
            return request;
          },
          updateDraftName(profileId, name) {
            const update = base.updateDraftName?.bind(base);
            assert.ok(update);
            const request = (async () => {
              const result = await update(profileId, name);
              if (name === desiredName) {
                signalName();
                await nameGate;
              }
              return result;
            })();
            if (name === desiredName) heldNameReply = request;
            return request;
          },
          deleteProfile(profileId) {
            deleteCalls++;
            return base.deleteProfile?.(profileId);
          },
        },
        requestResync: (reason) => {
          throw new Error(`Unexpected resync: ${reason}`);
        },
        sendFrame: async () => {
          throw new Error("No model request belongs to preparation");
        },
      });
      let renderer: ReturnType<typeof testRender>;
      try {
        renderer = mountNode(createElement(workspace.Frame), {
          viewport: { columns: 80, rows: 40 },
          actions: workspace.actions,
          keymap: workspace.keymap,
        }).renderer;
      } catch (cause) {
        const renderFailures = [cause];
        try {
          workspace.dispose();
        } catch (cleanupFailure) {
          renderFailures.push(cleanupFailure);
        }
        if (renderFailures.length > 1) {
          // The pinned lint rule reads AggregateError options at the wrong index.
          const failure = new AggregateError(
            renderFailures,
            "Preparation render and cleanup failed",
            {
              cause,
            },
          );
          throw failure;
        }
        throw cause;
      }
      async function click(name: string, commandId: string): Promise<void> {
        const result = await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name }),
        );
        assert.ok(result.ok, `Native ${name} action failed`);
        assert.equal(result.value.route, "pointer");
        assert.equal(baseCommandId(result.value.command?.commandId), commandId);
        assert.equal(result.value.pointer?.activated, true);
        await renderer.user.idle();
      }
      let failed = false;
      let primaryFailure: unknown;
      const cleanupFailures: unknown[] = [];
      try {
        assert.equal(renderer.native.acknowledgement.accepted, true);
        await click("Profiles", "workspace.profiles");
        await completion(openEntered, "initial guarded editor open entry");
        assert.ok(openRequest);
        await completion(openRequest, "initial guarded editor open reply");
        await renderer.user.idle();
        await renderer.screen.waitForText(/Temporary preview/u);
        const initialOpens = openCalls;
        const name = renderer.screen.getByRole("textbox", {
          name: "Profile name",
        });
        assert.equal((await renderer.user.clickTarget(name)).ok, true);
        typing = renderer.user.fill(desiredName);
        await completion(
          Promise.race([
            nameEntered,
            typing.then((result) => {
              assert.ok(result.ok, "Native profile name input failed");
              return nameEntered;
            }),
          ]),
          "real name mutation entered after native input",
        );
        assert.ok((await completion(typing, "native name input")).ok);
        const guard = base.getProfileEditorState?.("profile-work")?.guard;
        assert.ok(guard);
        assert.equal(base.getDraftName?.("profile-work"), desiredName);
        await click("Delete profile", "profile.delete.request");
        await click("Confirm delete", "profile.delete.confirm");
        assert.equal(deleteCalls, 0);
        assert.ok(catalog.getDraft("native-workspace", "profile-work"));
        await showSession(renderer);
        workspace.updateSnapshot(b, bFrame, undefined, undefined);
        await renderer.user.idle();
        const composer = renderer.screen.getByRole("textbox", {
          name: "Message input",
        });
        assert.equal((await renderer.user.clickTarget(composer)).ok, true);
        assert.equal((await renderer.user.text("Keep preparation draft")).ok, true);
        await renderer.user.idle();
        const sessionBeforeRelease = workspace.session.snapshot;
        assert.ok(sessionBeforeRelease);
        assert.deepEqual(sessionBeforeRelease.projection.identity, b.projection.identity);
        if (returnBeforeRelease) {
          workspace.updateSnapshot(a.runtime, a.snapshotFrame, undefined, undefined);
          await renderer.user.idle();
          await click("Profiles", "workspace.profiles");
          assert.equal(
            renderer.screen.getByRole("button", { name: "Delete profile" }).node?.state.disabled,
            true,
          );
        }
        releaseName();
        assert.ok(heldNameReply);
        await completion(heldNameReply, "held real name mutation reply");
        await renderer.user.idle();
        if (!returnBeforeRelease) {
          await click("Profiles", "workspace.profiles");
          await renderer.screen.waitFor(
            () =>
              renderer.screen.queryByRole("button", { name: "Delete profile" })?.node?.state
                .disabled === false,
          );
          assert.doesNotMatch(
            renderer.screen.captureText(),
            /Deletion in progress|Deleting profile|Preparing profile deletion/u,
          );
          assert.equal(deleteCalls, 0);
          assert.equal(openCalls, initialOpens);
          await showSession(renderer);
          assert.deepEqual(workspace.session.snapshot, sessionBeforeRelease);
          assert.equal(
            renderer.screen.getByRole("textbox", { name: "Message input" }).nodeId,
            composer.nodeId,
          );
          assert.match(renderer.screen.captureText(), /Keep preparation draft/u);
          assert.match(renderer.screen.captureText(), /Preparation history remains here/u);
          workspace.updateSnapshot(a.runtime, a.snapshotFrame, undefined, undefined);
          await renderer.user.idle();
          await click("Profiles", "workspace.profiles");
        }
        await renderer.screen.waitFor(
          () =>
            renderer.screen.queryByRole("button", { name: "Delete profile" })?.node?.state
              .disabled === false,
        );
        assert.equal(openCalls, initialOpens, "withdrawal/reentry must not open a draft");
        assert.equal(deleteCalls, 0);
        assert.ok(catalog.getDraft("native-workspace", "profile-work"));
        assert.deepEqual(base.getProfileEditorState?.("profile-work")?.guard, guard);
        assert.equal(base.getDraftName?.("profile-work"), desiredName);
        assert.equal(base.hasUnsavedChanges("profile-work"), true);
        assert.deepEqual(
          workspace.session.snapshot?.projection.identity,
          a.runtime.projection.identity,
        );
        assert.equal(workspace.session.snapshot?.profile.id, "profile-work");
        assert.doesNotMatch(
          renderer.screen.captureText(),
          /Deletion in progress|Deleting profile|Preparing profile deletion/u,
        );
        assert.equal(
          renderer.screen.getByRole("textbox", { name: "Profile name" }).node?.state.disabled,
          false,
        );
        await showSession(renderer);
        assert.equal(
          renderer.screen.getByRole("textbox", { name: "Message input" }).nodeId,
          composer.nodeId,
        );
        assert.match(renderer.screen.captureText(), /Keep preparation draft/u);
        assert.match(renderer.screen.captureText(), /Preparation history remains here/u);
        await click("Profiles", "workspace.profiles");
        assert.equal(openCalls, initialOpens);
        await click("Save ALL profile changes", "profile.save");
        await renderer.screen.waitForText(/Saved/u);
        assert.equal(catalog.getDraft("native-workspace", "profile-work"), undefined);
        assert.equal(base.getProfileEditorState?.("profile-work")?.guard, null);
        await click("Open profile editor", "profile.editor.open");
        await renderer.screen.waitForText(/Temporary preview/u);
        assert.equal(base.getDraftName?.("profile-work"), desiredName);
        assert.equal(openCalls, initialOpens + 1);
        await click("Delete profile", "profile.delete.request");
        await click("Confirm delete", "profile.delete.confirm");
        await renderer.screen.waitForText(/Profile deleted/u);
        assert.equal(deleteCalls, 1);
        assert.equal(catalog.getEditorState("native-workspace", "profile-work"), null);
      } catch (cause) {
        failed = true;
        primaryFailure = cause;
        context.diagnostic(
          JSON.stringify({
            returnBeforeRelease,
            deleteCalls,
            openCalls,
            guard: base.getProfileEditorState?.("profile-work"),
            identity: workspace.session.snapshot?.projection.identity,
            frame: renderer.screen.captureText().slice(0, 5000),
          }),
        );
      } finally {
        releaseName();
        try {
          if (typing) assert.ok((await completion(typing, "native input cleanup")).ok);
        } catch (cause) {
          cleanupFailures.push(cause);
        }
        try {
          if (heldNameReply) await completion(heldNameReply, "name reply cleanup");
        } catch (cause) {
          cleanupFailures.push(cause);
        }
        try {
          assert.equal(renderer.dispose().ok, true);
        } catch (cause) {
          cleanupFailures.push(cause);
        }
        try {
          workspace.dispose();
        } catch (cause) {
          cleanupFailures.push(cause);
        }
      }
      if (cleanupFailures.length)
        throw new AggregateError(
          failed ? [primaryFailure, ...cleanupFailures] : cleanupFailures,
          "Preparation or cleanup failed",
        );
      if (failed) throw primaryFailure;
    }
  },
);

void test("client workspace preserves drafts across runtime and profile navigation", async (context) => {
  const frame = initialSnapshotFrame();
  const replay = replayEventProjection(frame, []);
  assert.equal(replay.status, "applied");
  if (replay.status !== "applied") throw new Error("initial runtime snapshot is invalid");

  const catalog = createCatalog();
  const sentFrames: Uint8Array[] = [];
  const resyncs: string[] = [];
  const workspace = createClientWorkspace({
    initialSnapshotFrame: frame,
    initialSnapshot: {
      connection: "connected",
      profile: { id: "profile-work", label: "Work" },
      projection: replay.projection,
      transcript: [
        {
          id: "assistant-work",
          kind: "assistant",
          status: "running",
          title: "assistant",
          content: "Work is still running",
        },
      ],
    },
    profilePeer: {
      ...profilePeer(catalog),
      getSelectionRevision: (profileId) =>
        issueClientSelectionToken({
          identity: history,
          clientId: "native-workspace",
          execution: profileId === firstExecution.profileId ? firstExecution : secondExecution,
        }),
    },
    requestResync: (reason) => resyncs.push(reason),
    sendFrame: async (outgoing) => {
      sentFrames.push(outgoing.slice());
    },
  });
  let workspaceUpdates = 0;
  const unsubscribe = workspace.subscribe(() => workspaceUpdates++);
  let renderer: ReturnType<typeof testRender>;
  let registry: MountedNode["registry"];
  try {
    ({ renderer, registry } = mountNode(createElement(workspace.Frame), {
      viewport: { columns: 40, rows: 32 },
      actions: workspace.actions,
      keymap: workspace.keymap,
    }));
  } catch (cause) {
    unsubscribe();
    workspace.dispose();
    throw cause;
  }
  let currentAction = "initial native render";
  const evidenceFrames: Record<string, string> = {};
  const evidenceBounds: Record<string, unknown> = {};

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.frame.columns, 40);
    assert.equal(renderer.frame.rows, 32);
    assert.match(renderer.screen.captureText(), /Work is still running/u);

    currentAction = "type session composer draft";
    const composer = renderer.screen.getByRole("textbox", {
      name: "Message input",
    });
    assert.equal((await renderer.user.clickTarget(composer)).ok, true);
    assert.equal((await renderer.user.text("keep this message")).ok, true);
    await renderer.user.idle();
    renderer.screen.assertFocus(composer.nodeId);

    currentAction = "navigate to Profiles";
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Profiles" })))
        .ok,
      true,
    );
    await renderer.user.idle();
    assert.match(renderer.screen.captureText(), /Profile: Work/u);

    currentAction = "type profile name and change draft theme";
    const profileName = renderer.screen.getByRole("textbox", {
      name: "New profile name",
    });
    assert.equal((await renderer.user.clickTarget(profileName)).ok, true);
    assert.equal((await renderer.user.text("Persona draft")).ok, true);
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("switch", { name: "Dark appearance" }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    assert.equal(catalog.hasUnsavedChanges("native-workspace", "profile-work"), true);
    evidenceFrames["profileDraft"] = renderer.screen.captureText();
    evidenceBounds["profileName"] = renderer.screen.getByRole("textbox", {
      name: "New profile name",
    }).node?.bounds;

    currentAction = "open Search while profile draft is unsaved";
    // Settings replaces the workspace top bar, so Search opens from its shortcut.
    assert.equal((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok, true);
    await renderer.user.idle();
    currentAction = "edit Search query";
    const searchQuery = renderer.screen.getByRole("textbox", {
      name: "Scoped search",
    });
    assert.equal((await renderer.user.clickTarget(searchQuery)).ok, true);
    assert.equal((await renderer.user.text("profile-draft")).ok, true);
    await renderer.user.idle();
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Scoped search" }).node?.value,
      "profile-draft",
    );
    assert.equal((await renderer.user.keyboard({ key: "Backspace" })).ok, true);
    await renderer.user.idle();
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Scoped search" }).node?.value,
      "profile-draf",
    );

    currentAction = "close Search with Escape";
    assert.equal((await renderer.user.keyboard({ key: "Escape" })).ok, true);
    await renderer.user.idle();
    assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);

    currentAction = "close Search with pointer control";
    assert.equal((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok, true);
    await renderer.user.idle();
    const closeSearch = renderer.screen.getByRole("button", {
      name: "Close search",
    });
    assert.equal((await renderer.user.clickTarget(closeSearch)).ok, true);
    await renderer.user.idle();
    assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "New profile name" }).node?.value,
      "Persona draft",
    );
    assert.equal(catalog.hasUnsavedChanges("native-workspace", "profile-work"), true);
    assert.equal(sentFrames.length, 0);

    currentAction = "edit the profile textbox after Search closes";
    const restoredProfileName = renderer.screen.getByRole("textbox", {
      name: "New profile name",
    });
    assert.equal((await renderer.user.clickTarget(restoredProfileName)).ok, true);
    assert.equal((await renderer.user.keyboard({ key: "End" })).ok, true);
    assert.equal((await renderer.user.text(" after Search")).ok, true);
    await renderer.user.idle();
    renderer.screen.assertFocus(restoredProfileName.nodeId);
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "New profile name" }).node?.value,
      "Persona draft after Search",
    );
    assert.equal(catalog.hasUnsavedChanges("native-workspace", "profile-work"), true);
    assert.equal(sentFrames.length, 0);

    currentAction = "project new runtime execution while Profiles is active";
    assert.deepEqual(
      workspace.session.receiveEventFrames([
        eventFrame("1", {
          kind: "submission.terminal",
          clientId: "client-1",
          submissionId: "submission-work",
          outcome: "completed",
        }),
        eventFrame("2", {
          kind: "submission.accepted",
          clientId: "client-1",
          submissionId: "submission-research",
          disposition: "started",
          execution: secondExecution,
        }),
        eventFrame("3", { kind: "runtime.quiescence", state: "active" }),
      ]),
      { status: "applied", duplicates: 0 },
    );
    const projected = workspace.session.snapshot;
    assert.ok(projected);
    currentAction = "return to Session with updated runtime context";
    assert.equal(
      workspace.session.updateRuntimeSnapshot({
        ...projected,
        profile: { id: "profile-research", label: "Research" },
        transcript: [
          {
            id: "assistant-research",
            kind: "assistant",
            status: "running",
            title: "assistant",
            content: "Research runtime context",
          },
        ],
      }).status,
      "applied",
    );
    workspace.session.setConnection("disconnected");
    workspace.session.setConnection("connected");
    await renderer.user.idle();

    assert.equal(sentFrames.length, 0);
    assert.equal(resyncs.length, 0);
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "New profile name" }).node?.value,
      "Persona draft after Search",
    );
    assert.equal(catalog.hasUnsavedChanges("native-workspace", "profile-work"), true);

    await showSession(renderer);
    const currentSession = renderer.screen.captureText();
    evidenceFrames["updatedSession"] = currentSession;
    evidenceBounds["composer"] = renderer.screen.getByRole("textbox", {
      name: "Message input",
    }).node?.bounds;
    assert.match(currentSession, /Research runtime context/u);
    assert.match(currentSession, /Research/u);
    // At this width the runtime context sits behind its details dialog.
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", {
            name: "Runtime context details",
          }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    const contextDetails = renderer.screen.captureText();
    assert.match(contextDetails, /run-research/u);
    assert.match(contextDetails, /generation-research/u);
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", {
            name: "Close runtime context details",
          }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
      "keep this message",
    );
    assert.equal(sentFrames.length, 0);

    currentAction = "edit retained composer and submit under current identity";
    const restoredComposer = renderer.screen.getByRole("textbox", {
      name: "Message input",
    });
    assert.equal((await renderer.user.clickTarget(restoredComposer)).ok, true);
    assert.equal((await renderer.user.keyboard({ key: "End" })).ok, true);
    assert.equal((await renderer.user.text(" after Search")).ok, true);
    await renderer.user.idle();
    renderer.screen.assertFocus(restoredComposer.nodeId);
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
      "keep this message after Search",
    );
    assert.equal(sentFrames.length, 0);
    assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] })).ok, true);
    assert.equal(sentFrames.length, 1);
    const sent = sentFrames[0];
    assert.ok(sent);
    const request = parseRpcEnvelope(sent);
    assert.equal(request.kind, "request");
    assert.equal(request.method, "client.session.submit");
    if (request.kind !== "request") throw new Error("submission must be a request");
    const parameters = request.params as Record<string, unknown>;
    const selectionRevision = parameters["selectionRevision"];
    const payload = parameters["payload"] as Record<string, unknown>;
    assert.equal(
      selectionRevision,
      issueClientSelectionToken({
        identity: history,
        clientId: "native-workspace",
        execution: secondExecution,
      }),
    );
    assert.equal(payload["text"], "keep this message after Search");
    await renderer.user.idle();
    assert.equal(sentFrames.length, 1);

    currentAction = "return to preserved profile draft";
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Profiles" })))
        .ok,
      true,
    );
    await renderer.user.idle();
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "New profile name" }).node?.value,
      "Persona draft after Search",
    );
    assert.equal(catalog.hasUnsavedChanges("native-workspace", "profile-work"), true);

    currentAction = "request profile close and cancel";
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name: "Close editor" }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    const closeDialog = renderer.screen.getByRole("dialog", {
      name: "Unsaved profile changes",
    });
    assert.ok(closeDialog.node?.bounds);
    assert.ok(closeDialog.node.bounds.width > 0 && closeDialog.node.bounds.height > 0);
    evidenceFrames["closePrompt"] = renderer.screen.captureText();
    evidenceBounds["closeDialog"] = closeDialog.node.bounds;
    currentAction = "cancel close and keep the Work draft";
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Cancel" }))).ok,
      true,
    );
    await renderer.user.idle();
    assert.equal(
      renderer.screen.queryByRole("dialog", {
        name: "Unsaved profile changes",
      }),
      null,
    );
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "New profile name" }).node?.value,
      "Persona draft after Search",
    );
    assert.equal(catalog.hasUnsavedChanges("native-workspace", "profile-work"), true);

    currentAction = "save the Work draft and return to Session";
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name: "Close editor" }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", {
            name: "Save ALL profile changes and close",
          }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    assert.equal(catalog.hasUnsavedChanges("native-workspace", "profile-work"), false);
    assert.match(renderer.screen.captureText(), /Research runtime context/u);

    currentAction = "reopen Research profile and edit its theme";
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Profiles" })))
        .ok,
      true,
    );
    await renderer.user.idle();
    assert.match(renderer.screen.captureText(), /Profile: Research/u);
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("switch", { name: "Dark appearance" }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    assert.equal(catalog.hasUnsavedChanges("native-workspace", "profile-research"), true);
    currentAction = "discard the Research draft and return to Session";
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name: "Close editor" }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", {
            name: "Discard ALL profile changes and close",
          }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    assert.equal(catalog.hasUnsavedChanges("native-workspace", "profile-research"), false);
    assert.equal(
      catalog.resolve("native-workspace", "profile-research").sections.appearance.values["theme"],
      "light",
    );
    assert.match(renderer.screen.captureText(), /Research runtime context/u);
    context.diagnostic(
      JSON.stringify(
        {
          viewport: {
            columns: renderer.frame.columns,
            rows: renderer.frame.rows,
          },
          frames: evidenceFrames,
          publicBounds: evidenceBounds,
          nativeAcknowledgement: renderer.native.acknowledgement,
          nativeGeometry: renderer.native.applied.geometry ?? renderer.native.geometry ?? null,
          submittedRequests: sentFrames.length,
          resyncs,
        },
        (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
        2,
      ),
    );
  } catch (cause) {
    const rendered = renderer.output.rendered;
    context.diagnostic(
      JSON.stringify(
        {
          failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
          action: currentAction,
          viewport: {
            columns: renderer.frame.columns,
            rows: renderer.frame.rows,
          },
          frame: renderer.screen.captureText(),
          publicBounds: {
            composer: renderer.screen.queryByRole("textbox", {
              name: "Message input",
            })?.node?.bounds,
            profileName: renderer.screen.queryByRole("textbox", {
              name: "New profile name",
            })?.node?.bounds,
            closeButton: renderer.screen.queryByRole("button", {
              name: "Close editor",
            })?.node?.bounds,
            closeDialog: renderer.screen.queryByRole("dialog", {
              name: "Unsaved profile changes",
            })?.node?.bounds,
          },
          layout: rendered.layout,
          hitRegions: rendered.hitRegions,
          nativeGeometry: renderer.native.applied.geometry ?? renderer.native.geometry ?? null,
        },
        (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
        2,
      ),
    );
    throw cause;
  } finally {
    const updatesAtDispose = workspaceUpdates;
    try {
      const lateSubmit = mountedAction(registry, "message.submit");
      assert.equal(renderer.dispose().ok, true);
      workspace.dispose();
      const lateSnapshot = workspace.session.snapshot;
      assert.ok(lateSnapshot);
      assert.equal(
        workspace.session.updateRuntimeSnapshot({
          ...lateSnapshot,
          profile: { id: "profile-late", label: "Late update" },
        }).status,
        "applied",
      );
      assert.deepEqual(
        workspace.session.receiveEventFrames([new TextEncoder().encode("{not-json\n")]),
        { status: "resync-required", reason: "invalid-frame" },
      );
      await dispatchRefused(lateSubmit, () => [sentFrames.length, resyncs.length]);
      workspace.session.setConnection("disconnected");
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(resyncs.length, 0);
      assert.equal(sentFrames.length, 1);
      assert.equal(workspaceUpdates, updatesAtDispose);
    } finally {
      unsubscribe();
    }
  }
  assert.equal(renderer.snapshot.status, "disposed");
});

void test("native client sends publish admitted runtime turn results", async (context) => {
  const temporary = mkdtempSync(join(tmpdir(), "sypi-native-runtime-peer-"));
  const workspaceRoot = join(temporary, "workspace");
  const allowed = join(workspaceRoot, "allowed");
  const file = join(allowed, "notes.txt");
  let journal: Journal | undefined;
  let peer: ReturnType<typeof createRuntimeClientPeer> | undefined;
  let workspace!: ReturnType<typeof createClientWorkspace>;
  let workspaceCreated = false;
  let latePeer: ReturnType<typeof createRuntimeClientPeer> | undefined;
  let lateWorkspace!: ReturnType<typeof createClientWorkspace>;
  let lateWorkspaceCreated = false;
  let unsubscribeLate: (() => void) | undefined;
  let renderer!: ReturnType<typeof testRender>;
  let registry!: MountedNode["registry"];
  let rendererCreated = false;
  let primarySend: Promise<RuntimeClientSendResult> | undefined;
  let lateDuplicate: Promise<RuntimeClientSendResult> | undefined;
  let lateDuplicateOutcome: Promise<unknown> | undefined;
  let workspaceDisposed = false;
  let lateWorkspaceUpdates = 0;
  let lateNotifications = 0;
  let uncertainPublications = 0;
  let lateUpdatesAtDispose = 0;
  let publicationStatus: string | undefined;
  let currentAction = "prepare trusted runtime and temporary workspace";
  let releaseEdit!: () => void;
  let signalApproval!: () => void;
  const approvalGate = new Promise<void>((resolve) => {
    releaseEdit = resolve;
  });
  const approvalRequested = new Promise<void>((resolve) => {
    signalApproval = resolve;
  });

  try {
    mkdirSync(allowed, { recursive: true });
    writeFileSync(file, "before\n");
    const openedJournal = await openJournal(join(temporary, "journal.sqlite"));
    journal = openedJournal;

    const catalog = createCatalog();
    const approvals: ManagedFileApprovalRequest[] = [];
    const owner: ManagedFileOwnerPort = {
      requestEdit: async (request) => {
        approvals.push(request);
        signalApproval();
        await approvalGate;
        return { approvalId: `approved-${request.callId}` };
      },
      isRevoked: () => false,
      isRevokedNow: () => false,
    };
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot,
      policy: {
        grants: [
          {
            id: "workspace-access",
            directory: "allowed",
            operations: ["read", "edit"],
          },
        ],
      },
      owner,
      profiles: catalog,
      journal,
    });
    const submit = createClientSubmitHandler({
      runtime,
      trusted: {
        identity: history,
        clientId: "native-workspace",
        execution: firstExecution,
      },
    });

    const fileRevision = `sha256:${createHash("sha256").update("before\n").digest("hex")}`;
    const providerRequests: {
      readonly body: Record<string, unknown>;
      readonly authorization: string | null;
    }[] = [];
    const fetcher: typeof fetch = async (_input, init) => {
      if (typeof init?.body !== "string") throw new Error("provider request body is missing");
      const body = JSON.parse(init.body) as Record<string, unknown>;
      providerRequests.push({
        body,
        authorization: new Headers(init.headers).get("authorization"),
      });
      if (providerRequests.length === 3) return new Response(null, { status: 503 });
      if (providerRequests.length > 3) throw new Error("unexpected provider request count");
      return syntheticResponse(
        providerRequests.length === 1 ? "response-initial" : "response-final",
        providerRequests.length === 1
          ? [
              syntheticFunctionCall(
                "item-read",
                "call-read",
                "read",
                '{"path":"allowed/notes.txt"}',
              ),
              syntheticFunctionCall(
                "item-edit",
                "call-edit",
                "edit",
                JSON.stringify({
                  path: "allowed/notes.txt",
                  expectedRevision: fileRevision,
                  replacement: "after\n",
                }),
              ),
            ]
          : [syntheticAssistantMessage("message-final", "Approved file update completed.")],
      );
    };

    const mutableSelection = {
      accountId: "synthetic-account",
      apiKey: "synthetic-runtime-key",
      model: "synthetic-model",
    };
    const boundSelection = { ...mutableSelection };
    const frame = initialSnapshotFrame();
    const replay = replayEventProjection(frame, []);
    assert.equal(replay.status, "applied");
    if (replay.status !== "applied") throw new Error("initial runtime snapshot is invalid");
    const initialSnapshot = {
      connection: "connected" as const,
      profile: { id: "profile-work", label: "Work" },
      projection: replay.projection,
      transcript: [
        {
          id: "assistant-work",
          kind: "assistant" as const,
          status: "running" as const,
          title: "assistant",
          content: "Work is still running",
        },
      ],
    };
    const published: ClientTurnDisplayResult[] = [];
    const promotions = new Map<string, Promise<void>>();
    const peerFactory = (
      onPublish: (result: ClientTurnDisplayResult) => boolean,
      submissionHandler: ReturnType<typeof createClientSubmitHandler> = submit,
    ) =>
      createRuntimeClientPeer({
        submit: async (request) => {
          const result = await submissionHandler(request);
          if (result.admitted) {
            const scope = result.admitted.admission.scope;
            const key = JSON.stringify(scope);
            let promotion = promotions.get(key);
            if (!promotion) {
              promotion = (async () => {
                const receipt = await openedJournal.readQueue(scope);
                if (receipt?.state === "queued")
                  await openedJournal.transitionQueue({
                    scope,
                    expectedVersion: receipt.version,
                    state: "running",
                  });
              })();
              promotions.set(key, promotion);
            }
            await promotion;
          }
          return result;
        },
        selection: boundSelection,
        journal: openedJournal,
        maxModelRequests: 3,
        fetcher,
        publish: onPublish,
      });

    peer = peerFactory((result) => {
      published.push(result);
      if (workspaceDisposed || !workspaceCreated) return false;
      const current = workspace.session.snapshot;
      if (
        !current ||
        current.projection.identity.runtimeId !== result.identity.runtimeId ||
        current.projection.identity.historyId !== result.identity.historyId ||
        current.projection.identity.sessionId !== result.identity.sessionId
      ) {
        return false;
      }
      const completed = result.status === "completed";
      const content =
        result.status === "completed"
          ? result.text
          : result.status === "provider-failed"
            ? "Request accepted; assistant response failed."
            : result.status === "reconciliation-required"
              ? "Request accepted; run needs reconciliation."
              : result.status === "continuation-required"
                ? "Request accepted; assistant continuation is required."
                : "Request accepted; assistant tool batch was invalid.";
      const entry = {
        id: `assistant-${result.sequence}`,
        kind: "assistant" as const,
        status: completed ? ("completed" as const) : ("failed" as const),
        title: "assistant",
        content,
      };
      publicationStatus = workspace.session.updateRuntimeSnapshot({
        ...current,
        transcript: [...current.transcript, entry],
      }).status;
      return publicationStatus === "applied";
    });
    mutableSelection.apiKey = "mutated-after-peer-binding";

    const sentFrames: Uint8Array[] = [];
    workspace = createClientWorkspace({
      initialSnapshotFrame: frame,
      initialSnapshot,
      profilePeer: {
        ...createProfileEditorPeer(catalog, "native-workspace"),
        getSelectionRevision: (profileId) =>
          issueClientSelectionToken({
            identity: history,
            clientId: "native-workspace",
            execution: profileId === firstExecution.profileId ? firstExecution : secondExecution,
          }),
      },
      requestResync: () => {
        throw new Error("native runtime client requested an unexpected resync");
      },
      sendFrame: (outgoing) => {
        sentFrames.push(outgoing.slice());
        primarySend = peer?.sendFrame(outgoing) ?? Promise.reject(new Error("peer unavailable"));
        return primarySend;
      },
    });
    workspaceCreated = true;
    ({ renderer, registry } = mountNode(createElement(workspace.Frame), {
      viewport: { columns: 40, rows: 32 },
      actions: workspace.actions,
      keymap: workspace.keymap,
    }));
    rendererCreated = true;
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.frame.columns, 40);
    assert.equal(renderer.frame.rows, 32);
    const hasVisibleText = (expected: string): boolean =>
      renderer.screen.captureText().replace(/\s+/gu, "").includes(expected.replace(/\s+/gu, ""));

    currentAction = "type a message and pointer-send it through the runtime peer";
    const message = "Read notes and apply the approved edit.";
    // The composer card at 40 columns clips the closing "it." (its `px-1` takes effect).
    const visibleDraft = message.slice(0, -3);
    const composer = renderer.screen.getByRole("textbox", {
      name: "Message input",
    });
    assert.equal((await renderer.user.clickTarget(composer)).ok, true);
    assert.equal((await renderer.user.text(message)).ok, true);
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "send" }))).ok,
      true,
    );
    await renderer.user.idle();
    assert.equal(sentFrames.length, 1);
    const sentFrame = sentFrames[0];
    assert.ok(sentFrame);
    const sentRequest = parseRpcEnvelope(sentFrame);
    assert.equal(sentRequest.kind, "request");
    if (sentRequest.kind !== "request") throw new Error("native send was not a request");
    assert.equal(sentRequest.method, "client.session.submit");
    assert.equal(JSON.stringify(sentRequest.params).includes("synthetic-runtime-key"), false);
    const sentParameters = sentRequest.params as Record<string, unknown>;
    assert.deepEqual(Object.keys(sentParameters).toSorted(), [
      "payload",
      "selectionRevision",
      "sequenceId",
    ]);
    const firstSubmissionId = submissionIdFromFrame(sentFrame);
    assert.equal(sentParameters["sequenceId"], firstSubmissionId);
    assert.match(
      firstSubmissionId,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
    assert.equal(
      sentParameters["selectionRevision"],
      issueClientSelectionToken({
        identity: history,
        clientId: "native-workspace",
        execution: firstExecution,
      }),
    );
    assert.equal((sentParameters["payload"] as Record<string, unknown>)["text"], message);

    currentAction = "hold for the explicit edit approval and preserve the composer draft";
    await Promise.race([
      approvalRequested,
      primarySend?.then(() => {
        throw new Error("runtime turn finished before requesting edit approval");
      }),
    ]);
    await renderer.user.idle();
    assert.ok(hasVisibleText(visibleDraft));
    assert.equal(approvals.length, 1);

    currentAction = "edit an unsaved profile draft while runtime work is admitted";
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Profiles" })))
        .ok,
      true,
    );
    await renderer.user.idle();
    const profileName = renderer.screen.getByRole("textbox", {
      name: "New profile name",
    });
    assert.equal((await renderer.user.clickTarget(profileName)).ok, true);
    assert.equal((await renderer.user.text("Persona draft")).ok, true);
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("switch", { name: "Dark appearance" }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    assert.equal(catalog.hasUnsavedChanges("native-workspace", "profile-work"), true);
    assert.equal(
      catalog.resolve("native-workspace", "profile-work").sections.appearance.values["theme"],
      "dark",
    );

    currentAction = "verify pending draft then return to Profiles before completion";
    await showSession(renderer);
    assert.ok(hasVisibleText(visibleDraft));
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Profiles" })))
        .ok,
      true,
    );
    await renderer.user.idle();

    currentAction = "start a duplicate on a peer and dispose its workspace before completion";
    latePeer = peerFactory(() => {
      lateNotifications++;
      return false;
    });
    lateWorkspace = createClientWorkspace({
      initialSnapshotFrame: frame,
      initialSnapshot,
      profilePeer: createProfileEditorPeer(createCatalog(), "native-workspace"),
      requestResync: () => {
        throw new Error("disposed workspace requested an unexpected resync");
      },
      sendFrame: latePeer.sendFrame,
    });
    lateWorkspaceCreated = true;
    unsubscribeLate = lateWorkspace.subscribe(() => lateWorkspaceUpdates++);
    lateDuplicate = latePeer.sendFrame(sentFrame);
    lateDuplicateOutcome = lateDuplicate.then(
      () => undefined,
      (cause: unknown) => cause,
    );
    lateWorkspace.dispose();
    latePeer.dispose();
    lateUpdatesAtDispose = lateWorkspaceUpdates;

    currentAction = "complete the approved read/edit turn while Profiles remains open";
    releaseEdit();
    assert.ok(primarySend);
    await primarySend;
    assert.ok(lateDuplicateOutcome);
    assert.match(String(await lateDuplicateOutcome), /runtime client peer is disposed/u);
    await renderer.user.idle();
    assert.equal(readFileSync(file, "utf8"), "after\n");
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0]?.callId, "call-edit");
    assert.equal(approvals[0]?.journalScope.clientId, "native-workspace");
    assert.equal(approvals[0]?.journalScope.submissionId, firstSubmissionId);
    assert.equal(approvals[0]?.execution.profileId, "profile-work");
    assert.equal(providerRequests.length, 2);
    assert.deepEqual(
      providerRequests.map(({ authorization }) => authorization),
      ["Bearer synthetic-runtime-key", "Bearer synthetic-runtime-key"],
    );
    const continuation = providerRequests[1]?.body["input"];
    assert.ok(Array.isArray(continuation));
    assert.match(JSON.stringify(continuation), /before/u);
    assert.equal(published.length, 1);
    const display = published[0];
    assert.ok(display);
    assert.deepEqual(display.identity, history);
    assert.equal(display.clientId, "native-workspace");
    assert.equal(display.submissionId, firstSubmissionId);
    assert.equal(display.profileId, "profile-work");
    assert.equal(display.status, "completed");
    assert.deepEqual(Object.keys(display).toSorted(), [
      "clientId",
      "identity",
      "profileId",
      "sequence",
      "status",
      "submissionId",
      "text",
    ]);
    assert.equal(display.text, "Approved file update completed.");
    assert.ok(display.sequence.length > 0);
    assert.equal(JSON.stringify(display).includes("synthetic-runtime-key"), false);
    assert.equal(JSON.stringify(display).includes("workspace-access"), false);
    assert.equal(publicationStatus, "applied");
    assert.equal(lateNotifications, 0);
    assert.equal(lateWorkspaceUpdates, lateUpdatesAtDispose);
    assert.equal(catalog.hasUnsavedChanges("native-workspace", "profile-work"), true);
    assert.equal(
      catalog.resolve("native-workspace", "profile-work").sections.appearance.values["theme"],
      "dark",
    );
    assert.ok(hasVisibleText("Persona draft"));

    currentAction = "replay the duplicate frame without repeating effects or publication";
    await peer.sendFrame(sentFrame);
    assert.equal(providerRequests.length, 2);
    assert.equal(approvals.length, 1);
    assert.equal(published.length, 1);

    currentAction =
      "show the result in the current workspace and verify accepted send clears draft";
    await showSession(renderer);
    assert.ok(hasVisibleText("Approved file update completed."));
    assert.ok(!hasVisibleText(visibleDraft));

    currentAction = "acknowledge an admitted provider failure without retaining a retryable draft";
    const failedMessage = "Keep this accepted turn out of the retry draft.";
    const failedComposer = renderer.screen.getByRole("textbox", {
      name: "Message input",
    });
    assert.equal((await renderer.user.clickTarget(failedComposer)).ok, true);
    assert.equal((await renderer.user.text(failedMessage)).ok, true);
    assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] })).ok, true);
    assert.ok(primarySend);
    await primarySend;
    await renderer.user.idle();
    assert.equal(providerRequests.length, 3);
    assert.equal(approvals.length, 1);
    assert.equal(readFileSync(file, "utf8"), "after\n");
    assert.deepEqual(
      providerRequests.map(({ authorization }) => authorization),
      [
        "Bearer synthetic-runtime-key",
        "Bearer synthetic-runtime-key",
        "Bearer synthetic-runtime-key",
      ],
    );
    assert.equal(published.length, 2);
    const failedTurn = published[1];
    assert.ok(failedTurn);
    const failedFrame = sentFrames[1];
    assert.ok(failedFrame);
    const failedSubmissionId = submissionIdFromFrame(failedFrame);
    assert.notEqual(failedSubmissionId, firstSubmissionId);
    assert.equal(failedTurn.submissionId, failedSubmissionId);
    assert.equal(failedTurn.status, "reconciliation-required");
    assert.equal("text" in failedTurn, false);
    assert.deepEqual(Object.keys(failedTurn).toSorted(), [
      "clientId",
      "identity",
      "profileId",
      "sequence",
      "status",
      "submissionId",
    ]);
    assert.equal(JSON.stringify(failedTurn).includes("synthetic-runtime-key"), false);
    assert.ok(hasVisibleText("Request accepted; run needs reconciliation."));
    assert.ok(!hasVisibleText("Keep this accepted turn out of the retry draft."));

    currentAction = "refuse a stale execution claim and preserve its composer draft";
    assert.deepEqual(
      workspace.session.receiveEventFrames([
        eventFrame("1", {
          kind: "submission.terminal",
          clientId: "client-1",
          submissionId: "submission-work",
          outcome: "completed",
        }),
        eventFrame("2", {
          kind: "submission.accepted",
          clientId: "client-1",
          submissionId: firstSubmissionId,
          disposition: "started",
          execution: firstExecution,
        }),
        eventFrame("3", {
          kind: "submission.terminal",
          clientId: "client-1",
          submissionId: firstSubmissionId,
          outcome: "completed",
        }),
        eventFrame("4", {
          kind: "submission.accepted",
          clientId: "client-1",
          submissionId: "submission-research",
          disposition: "started",
          execution: secondExecution,
        }),
        eventFrame("5", { kind: "runtime.quiescence", state: "active" }),
      ]),
      { status: "applied", duplicates: 0 },
    );
    const current = workspace.session.snapshot;
    assert.ok(current);
    assert.equal(
      workspace.session.updateRuntimeSnapshot({
        ...current,
        profile: { id: "profile-research", label: "Research" },
      }).status,
      "applied",
    );
    await renderer.user.idle();
    const refusedDraft = "keep this draft after refusal";
    const refusedComposer = renderer.screen.getByRole("textbox", {
      name: "Message input",
    });
    assert.equal((await renderer.user.clickTarget(refusedComposer)).ok, true);
    assert.equal((await renderer.user.text(refusedDraft)).ok, true);
    assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] })).ok, true);
    assert.ok(primarySend);
    await assert.rejects(primarySend, /runtime did not admit client submission/u);
    await renderer.user.idle();
    assert.ok(hasVisibleText("keep this draft after refusal"));
    assert.equal(providerRequests.length, 3);
    assert.equal(approvals.length, 1);
    assert.equal(published.length, 2);

    currentAction = "preserve a journaled admission whose runtime setup failed";
    const missingWorkspaceRoot = join(temporary, "missing-workspace");
    assert.equal(existsSync(missingWorkspaceRoot), false);
    const uncertainRuntime = new RuntimeFileExecutionOwner({
      workspaceRoot: missingWorkspaceRoot,
      policy: {
        grants: [
          {
            id: "workspace-access",
            directory: "allowed",
            operations: ["read", "edit"],
          },
        ],
      },
      owner,
      profiles: catalog,
      journal: openedJournal,
    });
    const uncertainSubmit = createClientSubmitHandler({
      runtime: uncertainRuntime,
      trusted: {
        identity: history,
        clientId: "native-workspace",
        execution: secondExecution,
      },
    });
    peer?.dispose();
    peer = peerFactory(() => {
      uncertainPublications++;
      return false;
    }, uncertainSubmit);

    const uncertainComposer = renderer.screen.getByRole("textbox", {
      name: "Message input",
    });
    assert.equal((await renderer.user.clickTarget(uncertainComposer)).ok, true);
    assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] })).ok, true);
    assert.ok(primarySend);
    assert.equal(sentFrames.length, 4);
    const uncertainFrame = sentFrames[3];
    assert.ok(uncertainFrame);
    const uncertainSubmissionId = submissionIdFromFrame(uncertainFrame);
    const admissionAcknowledgment = await primarySend;
    assert.ok(admissionAcknowledgment);
    assert.equal(admissionAcknowledgment.status, "reconciliation-required");
    assert.deepEqual(admissionAcknowledgment, {
      status: "reconciliation-required",
      sequenceId: uncertainSubmissionId,
    });
    await renderer.user.idle();
    const uncertainRequest = parseRpcEnvelope(uncertainFrame);
    assert.equal(uncertainRequest.kind, "request");
    if (uncertainRequest.kind !== "request") throw new Error("uncertain send was not a request");
    const uncertainParameters = uncertainRequest.params as Record<string, unknown>;
    assert.equal(uncertainParameters["sequenceId"], uncertainSubmissionId);
    assert.equal(admissionAcknowledgment.sequenceId, uncertainSubmissionId);
    assert.equal(
      uncertainParameters["selectionRevision"],
      issueClientSelectionToken({
        identity: history,
        clientId: "native-workspace",
        execution: secondExecution,
      }),
    );
    assert.equal((uncertainParameters["payload"] as Record<string, unknown>)["text"], refusedDraft);
    const recordedAdmission = await openedJournal.readSubmission({
      identity: history,
      clientId: "native-workspace",
      submissionId: admissionAcknowledgment.sequenceId,
    });
    assert.ok(recordedAdmission);
    assert.equal(recordedAdmission.scope.submissionId, uncertainSubmissionId);
    assert.equal(recordedAdmission.recovery, "pending");
    assert.equal(recordedAdmission.effects.length, 0);
    const sequenceAfterUncertainAdmission = await openedJournal.lastSequence();
    assert.ok(hasVisibleText(refusedDraft));
    assert.ok(hasVisibleText("Admission uncertain · reconcile"));

    currentAction = "retain the uncertain key and draft through profile navigation and reconnect";
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Profiles" })))
        .ok,
      true,
    );
    await renderer.user.idle();
    await showSession(renderer);
    workspace.session.setConnection("disconnected");
    workspace.session.setConnection("connected");
    await renderer.user.idle();
    assert.ok(hasVisibleText(refusedDraft));
    assert.ok(hasVisibleText("Admission uncertain · reconcile"));

    currentAction = "block a second ordinary Send without allocating another admission key";
    void mountedAction(registry, "message.submit")();
    await renderer.user.idle();
    assert.equal(sentFrames.length, 4);
    assert.equal(await openedJournal.lastSequence(), sequenceAfterUncertainAdmission);
    assert.equal(providerRequests.length, 3);
    assert.equal(approvals.length, 1);
    assert.equal(published.length, 2);
    assert.equal(uncertainPublications, 0);
    assert.ok(hasVisibleText(refusedDraft));
    assert.ok(hasVisibleText("Admission uncertain · reconcile"));
  } catch (cause) {
    context.diagnostic(
      JSON.stringify(
        {
          action: currentAction,
          failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
          componentRendererError:
            cause instanceof ComponentTestRendererException ? cause.error : null,
          viewport: rendererCreated
            ? { columns: renderer.frame.columns, rows: renderer.frame.rows }
            : null,
          frame: rendererCreated ? renderer.screen.captureText() : null,
          nativeAcknowledgement: rendererCreated ? renderer.native.acknowledgement : null,
        },
        (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
        2,
      ),
    );
    throw cause;
  } finally {
    releaseEdit();
    await Promise.allSettled(
      [primarySend, lateDuplicate].filter(
        (pending): pending is Promise<RuntimeClientSendResult> => pending !== undefined,
      ),
    );
    if (unsubscribeLate) unsubscribeLate();
    if (rendererCreated) assert.equal(renderer.dispose().ok, true);
    workspaceDisposed = true;
    if (workspaceCreated) workspace.dispose();
    peer?.dispose();
    if (lateWorkspaceCreated) lateWorkspace.dispose();
    latePeer?.dispose();
    try {
      await journal?.close();
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  }
  assert.equal(renderer.snapshot.status, "disposed");
});

void test("Full toolbar preserves its content viewport and Stop controls", async () => {
  for (const viewport of [
    { columns: 120, rows: 40 },
    { columns: 100, rows: 32 },
    { columns: 80, rows: 24 },
    { columns: 40, rows: 24 },
  ]) {
    const frame = initialSnapshotFrame();
    const replay = replayEventProjection(frame, []);
    assert.equal(replay.status, "applied");
    if (replay.status !== "applied") throw new Error("initial runtime snapshot is invalid");
    const stopCalls: ControlObject[] = [];
    const peer = createRemoteProfilePeer({
      sendFrame(outgoing) {
        const call = parseRpcEnvelope(outgoing);
        if (call.kind !== "request" || call.method !== "client.session.stop")
          throw new Error("unexpected toolbar control request");
        const params = plainControlObject(call.params);
        stopCalls.push(params);
        return Promise.resolve(
          encodeRpcResponse(call.id, {
            result: { status: "pending", ...params },
          }),
        );
      },
      onFrame: () => () => {},
      close: async () => {},
    });
    const workspace = createClientWorkspace({
      initialSnapshotFrame: frame,
      initialSnapshot: {
        connection: "connected",
        profile: { id: "profile-work", label: "Work" },
        projection: replay.projection,
        transcript: [
          {
            id: "toolbar-content",
            kind: "assistant",
            status: "running",
            title: "assistant",
            content: "Toolbar body remains visible",
          },
        ],
      },
      profilePeer: profilePeer(createCatalog()),
      presentationMode: "full",
      commandPeer: peer,
      approvalPeer: peer,
      initialStopTarget: {
        identity: history,
        submissionId: "submission-work",
        execution: firstExecution,
        status: "active",
      },
      requestResync: (reason) => {
        throw new Error(`unexpected resync: ${reason}`);
      },
      sendFrame: async () => {
        throw new Error("toolbar must not submit a message");
      },
    });
    const renderer = mountNode(createElement(workspace.Frame), {
      viewport,
      actions: workspace.actions,
      keymap: workspace.keymap,
    }).renderer;
    try {
      assert.equal(renderer.native.acknowledgement.accepted, true);
      const plan = topBarPlan(viewport.columns, viewport.rows);
      const boundsFor = (name: string) => {
        const bounds = renderer.screen.getByRole("button", { name }).node?.bounds;
        assert.ok(bounds, `${name} has native bounds`);
        // The kit SearchField is the bordered field itself: three rows unless the bar is compact.
        assert.equal(
          bounds.height,
          name === "Search" && !plan.compact ? 3 : 1,
          `${name} occupies its toolbar rows`,
        );
        assert.ok(
          bounds.column >= 0 && bounds.column + bounds.width <= viewport.columns,
          `${name} fits horizontally`,
        );
        return bounds;
      };
      const topRows = plan.rows;
      const top = ["Search", "Session", "Profiles"].map(boundsFor);
      const footer = ["Stop"].map(boundsFor);
      const controls = [...top, ...footer];
      assert.equal(controls.length, 4, "every control is measured");
      for (let index = 0; index < controls.length; index++) {
        // test-lint-allow vacuous-universal: the last control has no later controls to pair with; controls.length is asserted above.
        for (const other of controls.slice(index + 1)) {
          const current = controls[index];
          assert.ok(current && other);
          assert.ok(
            current.row + current.height <= other.row ||
              other.row + other.height <= current.row ||
              current.column + current.width <= other.column ||
              other.column + other.width <= current.column,
            "control hit targets do not overlap",
          );
        }
      }
      // The top bar keeps its controls on one line inside its own rows; the footer sits below the content.
      const [search, ...buttons] = top;
      assert.ok(search);
      assert.equal(
        new Set(buttons.map((bounds) => bounds.row)).size,
        1,
        "top bar buttons share a row",
      );
      assert.equal(buttons.length, 2, "top bar has both buttons");
      assert.ok(
        buttons.every(
          (bounds) => bounds.row >= search.row && bounds.row < search.row + search.height,
        ),
        "top bar buttons sit within the search field's rows",
      );
      assert.ok(
        Math.max(...top.map((bounds) => bounds.row)) < topRows,
        "top bar stays in its rows",
      );
      const footerRows = new Set(footer.map((bounds) => bounds.row));
      // Footer controls flow across the full width: one row when wide, at most three at 40 columns.
      assert.ok(
        footerRows.size <= (viewport.columns >= 100 ? 1 : viewport.columns >= 80 ? 2 : 3),
        `footer controls use ${footerRows.size} rows`,
      );
      const footerTop = Math.min(...footerRows);
      assert.ok(footerTop >= viewport.rows - 4, "footer controls stay at the bottom");
      const assertContentVisible = () => {
        const composer = renderer.screen.getByRole("textbox", {
          name: "Message input",
        }).node?.bounds;
        assert.ok(composer);
        assert.ok(
          composer.row >= topRows && composer.row + composer.height <= footerTop,
          "message input stays between the top bar and footer",
        );
        const painted = renderer.screen.captureText();
        assert.match(painted, /Toolbar body remains visible/u);
        // The footer no longer prints the connection; a connected workspace enables Search.
        assert.equal(
          renderer.screen.getByRole("button", { name: "Search" }).node?.state.disabled,
          false,
        );
        // Approvals and Commands are palette destinations, not idle footer buttons.
        assert.doesNotMatch(painted, /Approvals|Next:/u);
      };
      assertContentVisible();
      assert.equal(
        renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
        false,
      );
      assert.equal(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Stop" }))).ok,
        true,
      );
      await renderer.user.idle();
      assert.equal(stopCalls.length, 1);
      assert.deepEqual({ ...plainControlObject(stopCalls[0]?.["identity"]) }, history);
      assert.equal(stopCalls[0]?.["submissionId"], "submission-work");
      assert.deepEqual({ ...plainControlObject(stopCalls[0]?.["execution"]) }, firstExecution);
      assertContentVisible();
      assert.equal(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Profiles" })))
          .ok,
        true,
      );
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /Profile: Work/u);
    } finally {
      try {
        assert.equal(renderer.dispose().ok, true);
      } finally {
        workspace.dispose();
      }
    }
  }
});

void test("workspace Stop targets current request and waits for terminal", async () => {
  const frame = wireFrame({
    kind: "snapshot",
    version: { major: 1, minor: 0 },
    identity: history,
    cursor: "0",
    state: {
      submissions: [
        {
          clientId: "client-1",
          submissionId: "ready-placeholder",
          disposition: "started",
          execution: firstExecution,
          terminal: null,
        },
      ],
      completedStreams: [],
      waitingApprovals: [],
      runtime: "active",
    },
    recent: [],
  });
  const replay = replayEventProjection(frame, []);
  assert.equal(replay.status, "applied");
  if (replay.status !== "applied") throw new Error("initial runtime snapshot is invalid");

  const stopCalls: ControlObject[] = [];
  let acknowledgeFirst!: () => void;
  const approvalPeer = createRemoteProfilePeer({
    sendFrame(outgoing) {
      const call = parseRpcEnvelope(outgoing);
      if (
        call.kind !== "request" ||
        call.method !== "client.session.stop" ||
        !call.params ||
        Array.isArray(call.params)
      )
        throw new Error("control connection received a non-stop request");
      const params = call.params as ControlObject;
      if (!params["identity"] || typeof params["submissionId"] !== "string" || !params["execution"])
        throw new Error("stop request omitted its target identity");
      stopCalls.push({
        identity: plainControlObject(params["identity"]),
        submissionId: params["submissionId"],
        execution: plainControlObject(params["execution"]),
      });
      const response = encodeRpcResponse(call.id, {
        result: {
          status: "pending",
          identity: params["identity"],
          submissionId: params["submissionId"],
          execution: params["execution"],
        },
      });
      if (stopCalls.length === 1) {
        return new Promise<Uint8Array>((resolve) => {
          acknowledgeFirst = () => resolve(response);
        });
      }
      return Promise.resolve(response);
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  const workspace = createClientWorkspace({
    initialSnapshotFrame: frame,
    initialSnapshot: {
      connection: "connected",
      profile: { id: "profile-work", label: "Work" },
      projection: replay.projection,
      transcript: [],
    },
    profilePeer: profilePeer(createCatalog()),
    requestResync: (reason) => {
      throw new Error(`unexpected runtime resync: ${reason}`);
    },
    sendFrame: async () => {
      throw new Error("Stop must not submit a message");
    },
    approvalPeer,
  });
  const renderer = mountNode(createElement(workspace.Frame), {
    viewport: { columns: 60, rows: 36 },
    actions: workspace.actions,
    keymap: workspace.keymap,
  }).renderer;
  const workspacePaint = (): string => renderer.screen.captureText();
  function receiveStopState(
    submissionId: string,
    execution: ExecutionIdentity,
    status: "active" | "stopping",
  ): void {
    workspace.receiveNotification(
      encodeRpcNotification("runtime.session.stop.state", {
        snapshot: {
          activeStop: {
            identity: { ...history },
            submissionId,
            execution: { ...execution },
            status,
          },
        },
      }),
    );
  }
  function receiveStoppedTerminal(submissionId: string, execution: ExecutionIdentity): void {
    workspace.receiveNotification(
      encodeRpcNotification("runtime.session.terminal", {
        identity: { ...history },
        submissionId,
        execution: { ...execution },
        status: "stopped",
        outcomeUnknown: true,
        snapshot: {},
      }),
    );
  }
  async function focusStopButton(): Promise<void> {
    const stopButton = renderer.screen.getByRole("button", { name: "Stop" });
    assert.ok(stopButton.nodeId);
    for (
      let attempts = 0;
      attempts < 16 && renderer.screen.queryFocused() !== stopButton.nodeId;
      attempts++
    ) {
      assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
      await renderer.user.idle();
    }
    assert.equal(renderer.screen.queryFocused(), stopButton.nodeId);
  }

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled, true);
    const composer = renderer.screen.getByRole("textbox", {
      name: "Message input",
    });
    assert.equal((await renderer.user.clickTarget(composer)).ok, true);
    assert.equal((await renderer.user.text("keep this draft")).ok, true);
    await renderer.user.idle();

    assert.deepEqual(
      workspace.session.receiveEventFrames([
        eventFrame("1", {
          kind: "submission.accepted",
          clientId: "client-1",
          submissionId: "submission-work",
          disposition: "started",
          execution: firstExecution,
        }),
        eventFrame("2", { kind: "runtime.quiescence", state: "active" }),
      ]),
      { status: "applied", duplicates: 0 },
    );
    await renderer.user.idle();
    assert.equal(renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled, true);
    receiveStopState("submission-work", firstExecution, "active");
    await renderer.user.idle();
    assert.equal(renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled, false);

    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Stop" }))).ok,
      true,
    );
    await renderer.user.idle();
    assert.deepEqual(stopCalls, [
      {
        identity: history,
        submissionId: "submission-work",
        execution: firstExecution,
      },
    ]);
    assert.match(renderer.screen.captureText(), /Requesting stop/u);
    assert.doesNotMatch(renderer.screen.captureText(), /Stopped · outcome unknown/u);
    receiveStopState("submission-work", firstExecution, "stopping");
    await renderer.user.idle();
    assert.match(workspacePaint(), /^\s*Stop pending\s*$/mu);

    assert.deepEqual(
      workspace.session.receiveEventFrames([
        eventFrame("3", {
          kind: "submission.terminal",
          clientId: "client-1",
          submissionId: "submission-work",
          outcome: "cancelled",
        }),
        eventFrame("4", {
          kind: "stream.completed",
          execution: firstExecution,
        }),
        eventFrame("5", {
          kind: "submission.accepted",
          clientId: "client-1",
          submissionId: "ready-after-work",
          disposition: "started",
          execution: secondExecution,
        }),
        eventFrame("6", { kind: "runtime.quiescence", state: "active" }),
      ]),
      { status: "applied", duplicates: 0 },
    );
    await renderer.user.idle();
    acknowledgeFirst();
    await renderer.user.idle();
    assert.match(workspacePaint(), /^\s*Stop pending\s*$/mu);
    assert.equal(renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled, true);

    receiveStoppedTerminal("submission-work", firstExecution);
    await renderer.user.idle();
    assert.match(workspacePaint(), /^\s*Stopped · outcome unknown\s*$/mu);
    assert.equal(renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled, true);

    assert.deepEqual(
      workspace.session.receiveEventFrames([
        eventFrame("7", {
          kind: "submission.accepted",
          clientId: "client-1",
          submissionId: "submission-research",
          disposition: "started",
          execution: secondExecution,
        }),
        eventFrame("8", { kind: "runtime.quiescence", state: "active" }),
      ]),
      { status: "applied", duplicates: 0 },
    );
    await renderer.user.idle();
    assert.equal(renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled, true);
    receiveStopState("submission-research", secondExecution, "active");
    await renderer.user.idle();
    assert.equal(renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled, false);

    await focusStopButton();
    const keyboardStop = await renderer.user.keyboard({ key: "Enter" });
    assert.equal(keyboardStop.ok, true);
    await renderer.user.idle();
    assert.deepEqual(stopCalls, [
      {
        identity: history,
        submissionId: "submission-work",
        execution: firstExecution,
      },
      {
        identity: history,
        submissionId: "submission-research",
        execution: secondExecution,
      },
    ]);
    assert.match(workspacePaint(), /^\s*Stop pending\s*$/mu);
    assert.doesNotMatch(workspacePaint(), /^\s*Stopped · outcome unknown\s*$/mu);
    receiveStopState("submission-research", secondExecution, "stopping");
    await renderer.user.idle();
    assert.match(workspacePaint(), /^\s*Stop pending\s*$/mu);

    receiveStoppedTerminal("submission-work", firstExecution);
    await renderer.user.idle();
    assert.match(workspacePaint(), /^\s*Stop pending\s*$/mu);
    assert.doesNotMatch(workspacePaint(), /^\s*Stopped · outcome unknown\s*$/mu);

    receiveStoppedTerminal("submission-research", secondExecution);
    await renderer.user.idle();
    assert.match(workspacePaint(), /^\s*Stopped · outcome unknown\s*$/mu);
    assert.match(
      renderer.screen.captureText(),
      /SYPI\s+· outcome unknown[^\n]*\n[^\n]*No reply was saved before Stop/u,
    );
    assert.match(renderer.screen.captureText(), /keep this draft/u);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    workspace.dispose();
  }
});

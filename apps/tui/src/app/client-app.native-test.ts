import assert from "node:assert/strict";
import test from "node:test";

import { testRender } from "@sytui/testing";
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
import { parseRpcEnvelope } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import { createClientWorkspace } from "./client-app.tsx";

const history = { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" };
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
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function wireFrame(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value)}\n`);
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

function available(
  id: string,
  displayName: string,
  revision: string,
  sections: ProfileDefinition["sections"],
): ProfileEntry {
  return { status: "available", definition: { id, displayName, revision, sections } };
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
    profilePeer: profilePeer(catalog),
    requestResync: (reason) => resyncs.push(reason),
    sendFrame: async (outgoing) => {
      sentFrames.push(outgoing.slice());
    },
  });
  let workspaceUpdates = 0;
  const unsubscribe = workspace.source.subscribe(() => workspaceUpdates++);
  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = testRender(workspace.source, {
      viewport: { columns: 40, rows: 32 },
      actions: workspace.actions,
    });
  } catch (cause) {
    unsubscribe();
    workspace.source.dispose();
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
    const composer = renderer.screen.getByRole("textbox", { name: "Message input" });
    assert.equal((await renderer.user.clickTarget(composer)).ok, true);
    assert.equal((await renderer.user.text("keep this message")).ok, true);
    await renderer.user.idle();

    currentAction = "navigate to Profiles";
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Profiles" })))
        .ok,
      true,
    );
    await renderer.user.idle();
    assert.match(renderer.screen.captureText(), /Profile: Work/u);

    currentAction = "type profile name and change draft theme";
    const profileName = renderer.screen.getByRole("textbox", { name: "New profile name" });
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

    currentAction = "project new runtime execution while Profiles is active";
    assert.deepEqual(
      workspace.session.receiveEventFrames([
        eventFrame("1", {
          kind: "submission.terminal",
          submissionId: "submission-work",
          outcome: "completed",
        }),
        eventFrame("2", {
          kind: "submission.accepted",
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
    assert.match(renderer.screen.captureText(), /Persona draft/u);
    assert.equal(catalog.hasUnsavedChanges("native-workspace", "profile-work"), true);

    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Session" })))
        .ok,
      true,
    );
    await renderer.user.idle();
    const currentSession = renderer.screen.captureText();
    evidenceFrames["updatedSession"] = currentSession;
    evidenceBounds["composer"] = renderer.screen.getByRole("textbox", {
      name: "Message input",
    }).node?.bounds;
    assert.match(currentSession, /Research runtime context/u);
    assert.match(currentSession, /Research/u);
    assert.match(currentSession, /run-research/u);
    assert.match(currentSession, /generation-research/u);
    assert.match(currentSession, /keep this message/u);
    assert.equal(sentFrames.length, 0);

    currentAction = "submit retained composer under current execution identity";
    const restoredComposer = renderer.screen.getByRole("textbox", { name: "Message input" });
    assert.equal((await renderer.user.clickTarget(restoredComposer)).ok, true);
    assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] })).ok, true);
    assert.equal(sentFrames.length, 1);
    const sent = sentFrames[0];
    assert.ok(sent);
    const request = parseRpcEnvelope(sent);
    assert.equal(request.kind, "request");
    assert.equal(request.method, "client.session.submit");
    if (request.kind !== "request") throw new Error("submission must be a request");
    const parameters = request.params as Record<string, unknown>;
    const execution = parameters["execution"] as Record<string, unknown>;
    const payload = parameters["payload"] as Record<string, unknown>;
    assert.deepEqual(
      {
        profileId: execution["profileId"],
        runId: execution["runId"],
        generation: execution["generation"],
        configRevision: execution["configRevision"],
      },
      secondExecution,
    );
    assert.equal(payload["text"], "keep this message");
    await renderer.user.idle();
    assert.equal(sentFrames.length, 1);

    currentAction = "return to preserved profile draft";
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Profiles" })))
        .ok,
      true,
    );
    await renderer.user.idle();
    assert.match(renderer.screen.captureText(), /Persona draft/u);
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
    assert.match(renderer.screen.captureText(), /Save changes before closing\?/u);
    evidenceFrames["closePrompt"] = renderer.screen.captureText();
    evidenceBounds["closeDialog"] = renderer.screen.getByRole("dialog", {
      name: "Unsaved profile changes",
    }).node?.bounds;
    currentAction = "cancel close and keep the Work draft";
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Cancel" }))).ok,
      true,
    );
    await renderer.user.idle();
    assert.match(renderer.screen.captureText(), /Persona draft/u);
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
          renderer.screen.getByRole("button", { name: "Save and close" }),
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
          renderer.screen.getByRole("button", { name: "Discard changes" }),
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
          viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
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
          viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
          frame: renderer.screen.captureText(),
          publicBounds: {
            composer: renderer.screen.queryByRole("textbox", { name: "Message input" })?.node
              ?.bounds,
            profileName: renderer.screen.queryByRole("textbox", { name: "New profile name" })?.node
              ?.bounds,
            closeButton: renderer.screen.queryByRole("button", { name: "Close editor" })?.node
              ?.bounds,
            closeDialog: renderer.screen.queryByRole("dialog", { name: "Unsaved profile changes" })
              ?.node?.bounds,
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
      assert.equal(renderer.dispose().ok, true);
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
      workspace.actions["message.submit"]();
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

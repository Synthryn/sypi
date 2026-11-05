import assert from "node:assert/strict";
import test from "node:test";

import type { ComponentTestRenderer } from "@sytui/testing";
import { createElement } from "react";
import { renderNode } from "../../../../tests/helpers/react-view.ts";
import {
  replayEventProjection,
  type EventHistoryIdentity,
  type EventProjection,
  type LifecycleEvent,
} from "../../../../packages/protocol/src/event-contract.ts";
import { encodeRpcNotification } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  ResolutionInput,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import type { PrivateRuntimeSnapshot } from "../../../../packages/runtime/src/service/application.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import {
  selectPresentation,
  prepareFullPresentation,
  prepareMinimalPresentation,
} from "../presentation/select.ts";
import { createClientWorkspace } from "./client-app.tsx";
await prepareFullPresentation();

await prepareMinimalPresentation();

const history: EventHistoryIdentity = {
  runtimeId: "runtime-usage",
  historyId: "history-usage",
  sessionId: "session-usage",
};
const firstExecution: ExecutionIdentity = {
  profileId: "profile-work",
  runId: "run-work",
  generation: "generation-work",
  configRevision: "revision-work",
};
const nextExecution: ExecutionIdentity = {
  profileId: "profile-work",
  runId: "run-next",
  generation: "generation-next",
  configRevision: "revision-next",
};
const readyExecution: ExecutionIdentity = {
  profileId: "profile-work",
  runId: "run-ready",
  generation: "generation-ready",
  configRevision: "revision-ready",
};
const queuedExecution: ExecutionIdentity = {
  profileId: "profile-work",
  runId: "run-queued",
  generation: "generation-queued",
  configRevision: "revision-queued",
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
          clientId: "usage-client",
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

function snapshotFrame(projection: EventProjection): Uint8Array {
  return wireFrame({
    kind: "snapshot",
    version: projection.version,
    identity: projection.identity,
    cursor: projection.cursor,
    state: {
      submissions: projection.submissions,
      completedStreams: projection.completedStreams,
      waitingApprovals: projection.waitingApprovals,
      runtime: projection.runtime,
    },
    recent: projection.recent,
  });
}

function createCatalog(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: "profile-work",
    displayName: "Work",
    revision: "work-1",
    sections: { appearance: { local: { theme: "light" } } },
  };
  const profile: ProfileEntry = { status: "available", definition };
  return new ProfileDraftCatalog({
    profiles: new Map([[profile.definition.id, profile]]),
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

function usageNotice(
  identity = history,
  submissionId = "submission-work",
  execution = firstExecution,
) {
  return encodeRpcNotification("runtime.session.usage", {
    identity: { ...identity },
    submissionId,
    execution: { ...execution },
    calls: [
      {
        request: 1,
        provider: "responses",
        inputTokens: null,
        outputTokens: 0,
        totalTokens: 0,
        cachedInputTokens: 0,
        reasoningOutputTokens: -1,
        debug_extension: "raw provider extension",
      },
    ],
  });
}

void test("private usage remains informational and request targeted", async () => {
  for (const presentationMode of ["full", "minimal"] as const) {
    const frame = initialSnapshotFrame();
    const replay = replayEventProjection(frame, []);
    assert.equal(replay.status, "applied");
    if (replay.status !== "applied") throw new Error("initial usage snapshot is invalid");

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
            id: "assistant-submission-work",
            kind: "assistant",
            status: "completed",
            title: "assistant",
            content: "Saved answer",
          },
        ],
      },
      profilePeer: createProfileEditorPeer(createCatalog(), "usage-test"),
      requestResync: (reason) => resyncs.push(reason),
      sendFrame: async (outgoing) => {
        sentFrames.push(outgoing.slice());
      },
      presentationMode,
      presentation: selectPresentation(presentationMode),
    });
    let renderer: ComponentTestRenderer;
    try {
      renderer = renderNode(createElement(workspace.Frame), {
        viewport: { columns: 180, rows: 32 },
        actions: workspace.actions,
        keymap: workspace.keymap,
      });
    } catch (cause) {
      workspace.dispose();
      throw cause;
    }

    try {
      assert.equal(renderer.native.acknowledgement.accepted, true);
      const wrongSession = { ...history, sessionId: "another-session" };
      workspace.receiveNotification(usageNotice(wrongSession));
      await renderer.user.idle();
      assert.doesNotMatch(renderer.screen.captureText(), /Usage #1/u);

      workspace.receiveNotification(usageNotice(history, "older-submission"));
      await renderer.user.idle();
      assert.doesNotMatch(renderer.screen.captureText(), /Usage #1/u);

      workspace.receiveNotification(
        usageNotice(history, "submission-work", { ...firstExecution, runId: "other-run" }),
      );
      await renderer.user.idle();
      assert.doesNotMatch(renderer.screen.captureText(), /Usage #1/u);

      workspace.receiveNotification(usageNotice());
      await renderer.user.idle();
      let visible = renderer.screen.captureText();
      assert.match(visible, /Usage #1 Responses/u);
      assert.match(visible, /input unknown/u);
      assert.match(visible, /output 0/u);
      assert.match(visible, /total 0/u);
      assert.match(visible, /cached input 0/u);
      assert.match(visible, /reasoning output unknown/u);
      assert.match(visible, /Saved answer/u);
      assert.doesNotMatch(visible, /raw provider extension/u);
      assert.equal(sentFrames.length, 0);

      assert.deepEqual(
        workspace.session.receiveEventFrames([
          eventFrame("1", {
            kind: "submission.accepted",
            clientId: "usage-client",
            submissionId: "submission-queued",
            disposition: "queued",
            execution: queuedExecution,
          }),
        ]),
        { status: "applied", duplicates: 0 },
      );
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /Usage #1 Responses/u);

      assert.deepEqual(
        workspace.session.receiveEventFrames([
          eventFrame("2", {
            kind: "submission.terminal",
            clientId: "usage-client",
            submissionId: "submission-work",
            outcome: "completed",
          }),
          eventFrame("3", { kind: "stream.completed", execution: firstExecution }),
          eventFrame("4", {
            kind: "submission.accepted",
            clientId: "usage-client",
            submissionId: "ready-placeholder",
            disposition: "started",
            execution: readyExecution,
          }),
        ]),
        { status: "applied", duplicates: 0 },
      );
      await renderer.user.idle();
      visible = renderer.screen.captureText();
      assert.match(visible, /Usage #1 Responses/u);
      assert.match(visible, /Saved answer/u);

      const completedSnapshot = workspace.session.snapshot;
      assert.ok(completedSnapshot);
      const terminalSnapshot = {
        savedSidebar: {
          producer: { epoch: "00000000-0000-4000-8000-000000000001", sequence: 1 },
          state: {
            profileId: "profile-work",
            status: "unavailable",
            reason: "runtime-unavailable",
          },
        },
        frame: new TextDecoder().decode(snapshotFrame(completedSnapshot.projection)),
        profile: { id: "profile-work", label: "Work" },
        profiles: [{ id: "profile-work", label: "Work", revision: "work-1" }],
        transcript: [
          {
            id: "assistant-submission-work",
            kind: "assistant",
            status: "completed",
            title: "assistant",
            content: "Saved answer",
          },
        ],
        providerLabel: "Synthetic Responses",
        nextDestination: {
          profileId: "profile-work",
          status: "configured",
          family: "responses",
          model: "synthetic-model",
        },
      } satisfies PrivateRuntimeSnapshot;

      workspace.receiveNotification(
        encodeRpcNotification("runtime.session.terminal", {
          identity: { ...history },
          clientId: "usage-client",
          submissionId: "submission-work",
          execution: { ...firstExecution },
          status: "completed",
          text: "Saved answer",
          snapshot: terminalSnapshot,
        }),
      );
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /Usage #1 Responses/u);

      workspace.updateSnapshot(
        completedSnapshot,
        snapshotFrame(completedSnapshot.projection),
        undefined,
        undefined,
      );
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /Usage #1 Responses/u);

      assert.deepEqual(
        workspace.session.receiveEventFrames([
          eventFrame("5", {
            kind: "submission.accepted",
            clientId: "usage-client",
            submissionId: "submission-next",
            disposition: "started",
            execution: nextExecution,
          }),
        ]),
        { status: "applied", duplicates: 0 },
      );
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /Usage #1 Responses/u);

      workspace.receiveNotification(
        encodeRpcNotification("runtime.session.stop.state", {
          snapshot: {
            activeStop: {
              identity: { ...history },
              submissionId: "submission-next",
              execution: { ...nextExecution },
              status: "active",
            },
          },
        }),
      );
      await renderer.user.idle();
      assert.doesNotMatch(renderer.screen.captureText(), /Usage #1/u);

      workspace.receiveNotification(usageNotice());
      await renderer.user.idle();
      assert.doesNotMatch(renderer.screen.captureText(), /Usage #1/u);
      assert.equal(sentFrames.length, 0);
      assert.deepEqual(resyncs, []);
    } finally {
      assert.equal(renderer.dispose().ok, true);
      workspace.dispose();
    }
  }
});

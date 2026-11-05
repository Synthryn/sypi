import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { mountNode } from "../../../../tests/helpers/action-spy.ts";
import { createNativeJourney } from "../../../../tests/helpers/native-journey.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  replayEventProjection,
  type EventHistoryIdentity,
} from "../../../../packages/protocol/src/event-contract.ts";
import {
  encodeRpcNotification,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { PrivateLocalConnection } from "../../../../packages/client/src/local-connection.ts";
import type { PrivateRuntimeApproval } from "../../../../packages/runtime/src/service/application.ts";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

const identity: EventHistoryIdentity = {
  runtimeId: "runtime-bedrock-approval",
  historyId: "history-bedrock-approval",
  sessionId: "profile-bedrock-approval",
};
const execution: ExecutionIdentity = {
  profileId: identity.sessionId,
  runId: "run-bedrock-approval",
  generation: "generation-bedrock-approval",
  configRevision: "revision-bedrock-approval",
};
const approval = {
  approvalId: "bedrock-approval-7",
  approvalBinding: "bedrock-binding-7",
  operation: "edit",
  principal: {
    kind: "model",
    provider: "bedrock-converse",
    model: "amazon.nova-lite-v1:0",
  },
  execution: {
    profileId: execution.profileId,
    runId: execution.runId,
    generation: execution.generation,
    configRevision: execution.configRevision,
  },
  grantId: "bedrock-edit-grant",
  path: "allowed/notes.txt",
  resourcePath: "/private/workspace/allowed/notes.txt",
  expectedRevision: `sha256:${"0f".repeat(32)}`,
  replacementDigest: `sha256:${"f0".repeat(32)}`,
  replacement: "approved native Bedrock edit\n",
} satisfies PrivateRuntimeApproval & ControlObject;

function approvalControl(value: PrivateRuntimeApproval): ControlObject {
  const principal = value.principal;
  const operation = value.operation;
  if (!principal || !operation) throw new Error("Bedrock approval omitted its model principal");
  return {
    approvalId: value.approvalId,
    approvalBinding: value.approvalBinding,
    operation,
    principal: { kind: principal.kind, provider: principal.provider, model: principal.model },
    execution: {
      profileId: value.execution.profileId,
      runId: value.execution.runId,
      generation: value.execution.generation,
      configRevision: value.execution.configRevision,
    },
    grantId: value.grantId,
    path: value.path,
    resourcePath: value.resourcePath,
    expectedRevision: value.expectedRevision,
    replacementDigest: value.replacementDigest,
    replacement: value.replacement,
  };
}

function snapshotFrame(): Uint8Array {
  return new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity,
      cursor: "0",
      state: {
        submissions: [
          {
            clientId: "private-user",
            submissionId: "ready-bedrock-approval",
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
}

function approvalProfilePeer() {
  return {
    openDraft: () => undefined,
    resolveDraft: () => {
      throw new Error("approval proof must not open a profile draft");
    },
    hasUnsavedChanges: () => false,
    setAppearanceTheme: () => undefined,
    discardDraft: () => false,
    saveDraft: () => {
      throw new Error("approval proof must not save a profile draft");
    },
    createProfile: () => {
      throw new Error("approval proof must not create a profile");
    },
    saveDraftAsCopy: () => {
      throw new Error("approval proof must not copy a profile");
    },
  };
}

function remoteSnapshot(frame: Uint8Array, includeApproval: boolean): ControlObject {
  return {
    frame: new TextDecoder().decode(frame),
    profile: { id: identity.sessionId, label: "Bedrock Work" },
    profiles: [],
    transcript: [],
    providerLabel: "Native Bedrock Converse",
    nextDestination: {
      profileId: identity.sessionId,
      status: "configured",
      family: "bedrock-converse",
      model: "amazon.nova-lite-v1:0",
    },
    ...(includeApproval ? { pendingApproval: approvalControl(approval) } : {}),
  };
}

function record(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return value as ControlObject;
}

void test("native Bedrock approval preserves caller identity and destination", async () => {
  const frame = snapshotFrame();
  const replay = replayEventProjection(frame, []);
  assert.equal(replay.status, "applied");
  if (replay.status !== "applied") throw new Error("Bedrock runtime snapshot is invalid");

  let openedSnapshots = 0;
  const connection: PrivateLocalConnection = {
    async sendFrame(outgoing) {
      const request = parseRpcEnvelope(outgoing);
      assert.equal(request.kind, "request");
      if (request.kind !== "request" || request.method !== "client.runtime.open") {
        throw new Error("destination proof received an unexpected client request");
      }
      openedSnapshots++;
      return encodeRpcResponse(request.id, {
        result: remoteSnapshot(frame, openedSnapshots > 1),
      });
    },
    onFrame: () => () => {},
    close: async () => undefined,
  };
  const remote = createRemoteProfilePeer(connection);
  const firstSnapshot = await remote.openWorkspace();
  const resyncs: string[] = [];
  const decisions: {
    readonly approval: PrivateRuntimeApproval;
    readonly decision: "deny" | "allow-once" | "always-workspace" | "always-all";
  }[] = [];
  const workspace = createClientWorkspace({
    initialSnapshotFrame: frame,
    initialSnapshot: firstSnapshot.runtime,
    profilePeer: approvalProfilePeer(),
    requestResync: (reason) => resyncs.push(reason),
    sendFrame: async () => {
      throw new Error("approval proof must not submit a message");
    },
    approvalPeer: {
      decideApproval: async (target, decision) => {
        decisions.push({ approval: target, decision });
      },
      stopSession: async () => undefined,
    },
  });
  const renderer = mountNode(createElement(workspace.Frame), {
    viewport: { columns: 120, rows: 32 },
    actions: workspace.actions,
    keymap: workspace.keymap,
  }).renderer;

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    workspace.updateSnapshot(
      firstSnapshot.runtime,
      firstSnapshot.snapshotFrame,
      firstSnapshot.pendingApproval,
      firstSnapshot.activeStop,
      firstSnapshot.nextDestination,
    );
    await renderer.user.idle();
    const destination = renderer.screen.captureText();
    assert.match(destination, /Next: Bedrock Converse · amazon\.nova-lite-v1:0/u);
    assert.doesNotMatch(destination, /Next: Responses|Next: Messages|Next: unknown/u);

    const openedApproval = await remote.openWorkspace();
    assert.ok(openedApproval.pendingApproval);
    assert.deepEqual(
      JSON.parse(
        JSON.stringify({
          principal: openedApproval.pendingApproval.principal,
          execution: openedApproval.pendingApproval.execution,
        }),
      ),
      { principal: approval.principal, execution },
    );

    const decodedApproval = approvalControl(openedApproval.pendingApproval);
    const unknownApproval: ControlObject = {
      ...decodedApproval,
      principal: {
        ...record(decodedApproval["principal"]),
        provider: "unrecognized-provider",
      },
    };
    workspace.receiveNotification(
      encodeRpcNotification("runtime.approval.pending", unknownApproval),
    );
    await renderer.user.idle();
    assert.equal(workspace.getPendingApproval(), null);
    assert.deepEqual(resyncs, []);

    // Full shows Approvals in the footer only while one is pending; the palette reaches the view.
    const journey = createNativeJourney(renderer);
    await journey.searchCommands("Approvals");
    await journey.click("listitem", "Approvals");
    workspace.receiveNotification(
      encodeRpcNotification("runtime.approval.pending", decodedApproval),
    );
    await renderer.user.idle();
    assert.deepEqual(
      JSON.parse(JSON.stringify(workspace.getPendingApproval())),
      JSON.parse(JSON.stringify(openedApproval.pendingApproval)),
    );

    const approveButton = renderer.screen.getByRole("button", { name: "Approve this file edit" });
    assert.equal((await renderer.user.clickTarget(approveButton)).ok, true);
    await renderer.user.idle();
    assert.deepEqual(
      JSON.parse(JSON.stringify(decisions)),
      JSON.parse(
        JSON.stringify([{ approval: openedApproval.pendingApproval, decision: "allow-once" }]),
      ),
    );
    assert.equal(workspace.getPendingApproval(), null);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    workspace.dispose();
    await connection.close();
  }
});

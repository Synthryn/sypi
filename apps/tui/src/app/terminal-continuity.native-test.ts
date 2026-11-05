import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderNode } from "../../../../tests/helpers/react-view.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { encodeRpcNotification } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type { PrivateRuntimeApproval } from "../../../../packages/runtime/src/service/application.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

const identity = { runtimeId: "runtime-a", historyId: "history-a", sessionId: "session-a" };
const execution = {
  profileId: "profile-a",
  runId: "run-a",
  generation: "generation-a",
  configRevision: "revision-a",
};
const target = { identity, execution, submissionId: "submission-a", status: "active" as const };
const approval: PrivateRuntimeApproval = {
  approvalId: "approval-a",
  approvalBinding: "binding-a",
  execution,
  operation: "edit",
  principal: { kind: "model", provider: "responses", model: "model-a" },
  grantId: "grant-a",
  path: "original-a.txt",
  resourcePath: "/workspace-a/original-a.txt",
  expectedRevision: "file-revision-a",
  replacementDigest: "digest-a",
  replacement: "replacement-a",
};

function snapshot(owner = identity, profileId = "profile-a", cursor = "0") {
  const frame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity: owner,
      cursor,
      state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "active" },
      recent: [],
    })}\n`,
  );
  const replay = replayEventProjection(frame, []);
  assert.equal(replay.status, "applied");
  if (replay.status !== "applied") throw new Error("invalid test snapshot");
  return {
    frame,
    runtime: {
      connection: "connected" as const,
      profile: { id: profileId, label: profileId },
      projection: replay.projection,
      transcript: [],
    },
  };
}

void test(
  "settled file decisions reconcile the next approval received before acknowledgement",
  { timeout: 60_000 },
  async () => {
    const initial = snapshot();
    const fresh = snapshot(identity, "profile-a", "1");
    const nextApproval: PrivateRuntimeApproval = {
      ...approval,
      approvalId: "approval-b",
      approvalBinding: "binding-b",
      path: "next-b.txt",
      resourcePath: "/workspace-a/next-b.txt",
      expectedRevision: "file-revision-b",
      replacementDigest: "digest-b",
      replacement: "replacement-b",
    };
    const decisions: {
      target: PrivateRuntimeApproval;
      decision: "deny" | "allow-once" | "always-workspace" | "always-all";
    }[] = [];
    const resyncs: string[] = [];
    let acknowledgeA!: () => void;
    const decisionResponse = new Promise<void>((resolve) => {
      acknowledgeA = resolve;
    });
    let serveFresh = false;
    let refreshServed!: () => void;
    const refreshRequested = new Promise<void>((resolve) => {
      refreshServed = resolve;
    });
    const workspace = createClientWorkspace({
      initialSnapshotFrame: initial.frame,
      initialSnapshot: initial.runtime,
      initialApproval: approval,
      initialStopTarget: target,
      profilePeer: createProfileEditorPeer(catalog(), "decision-order-client"),
      requestResync: (reason) => {
        resyncs.push(reason);
        if (serveFresh) {
          workspace.updateSnapshot(fresh.runtime, fresh.frame, nextApproval, target);
          if (reason === "runtime-pending-approval-refresh") refreshServed();
        }
      },
      sendFrame: async () => {
        throw new Error("file decisions must not submit a turn");
      },
      approvalPeer: {
        stopSession: async () => {
          throw new Error("file decisions must not stop a turn");
        },
        decideApproval: async (value, decision) => {
          decisions.push({ target: value, decision });
          if (value.approvalId === approval.approvalId) await decisionResponse;
        },
      },
    });
    const renderer = renderNode(createElement(workspace.Frame), {
      viewport: { columns: 100, rows: 42 },
      actions: workspace.actions,
    });
    try {
      assert.equal(renderer.native.acknowledgement.accepted, true);
      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("button", { name: "Approve this file edit" }),
          )
        ).ok,
        true,
      );
      await renderer.user.idle();
      assert.deepEqual(decisions, [{ target: approval, decision: "allow-once" }]);
      workspace.receiveNotification(
        encodeRpcNotification("runtime.approval.pending", {
          approvalId: nextApproval.approvalId,
          approvalBinding: nextApproval.approvalBinding,
          operation: "edit",
          principal: { kind: "model", provider: "responses", model: "model-a" },
          execution: { ...execution },
          grantId: nextApproval.grantId,
          path: nextApproval.path,
          resourcePath: nextApproval.resourcePath,
          expectedRevision: nextApproval.expectedRevision,
          replacementDigest: nextApproval.replacementDigest,
          replacement: nextApproval.replacement,
        }),
      );
      workspace.updateSnapshot(fresh.runtime, fresh.frame, nextApproval, target);
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /original-a.txt/u);
      assert.doesNotMatch(renderer.screen.captureText(), /next-b.txt/u);
      assert.equal(
        renderer.screen.getByRole("button", { name: "Approve this file edit" }).node?.state
          .disabled,
        true,
      );
      assert.deepEqual([...resyncs], ["pending-file-approval-owner-conflict"]);
      assert.equal(decisions.length, 1);
      serveFresh = true;
      acknowledgeA();
      // The acknowledgement settles through several promise hops before the refresh is requested.
      await refreshRequested;
      await renderer.user.idle();
      assert.deepEqual(
        [...resyncs],
        ["pending-file-approval-owner-conflict", "runtime-pending-approval-refresh"],
      );
      assert.match(renderer.screen.captureText(), /next-b.txt/u);
      assert.doesNotMatch(renderer.screen.captureText(), /original-a.txt/u);
      const approveB = renderer.screen.getByRole("button", { name: "Approve this file edit" });
      assert.equal(approveB.node?.state.disabled, false);
      assert.equal((await renderer.user.clickTarget(approveB)).ok, true);
      await renderer.user.idle();
      assert.deepEqual(decisions, [
        { target: approval, decision: "allow-once" },
        { target: nextApproval, decision: "allow-once" },
      ]);
      assert.match(renderer.screen.captureText(), /No pending file approval/u);
    } finally {
      acknowledgeA();
      assert.equal(renderer.dispose().ok, true);
      workspace.dispose();
    }
  },
);

function catalog() {
  return new ProfileDraftCatalog({
    profiles: new Map(
      ["profile-a", "profile-b"].map((id) => [
        id,
        {
          status: "available" as const,
          definition: {
            id,
            displayName: id,
            revision: "1",
            sections: { appearance: { local: { theme: "light" } } },
          },
        },
      ]),
    ),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "1",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
}

void test(
  "unrelated terminals preserve original approval and displayed history until matching completion",
  { timeout: 60_000 },
  async () => {
    const initial = snapshot();
    const resyncs: string[] = [];
    const stops: unknown[] = [];
    const decisions: unknown[] = [];
    const workspace = createClientWorkspace({
      initialSnapshotFrame: initial.frame,
      initialSnapshot: initial.runtime,
      initialApproval: approval,
      initialStopTarget: target,
      profilePeer: createProfileEditorPeer(catalog(), "terminal-client"),
      requestResync: (reason) => resyncs.push(reason),
      sendFrame: async () => {
        throw new Error("terminal handling must not submit work");
      },
      approvalPeer: {
        stopSession: async (...args) => {
          stops.push(args);
        },
        decideApproval: async (...args) => {
          decisions.push(args);
        },
      },
    });
    const renderer = renderNode(createElement(workspace.Frame), {
      viewport: { columns: 100, rows: 42 },
      actions: workspace.actions,
    });
    const terminal = (overrides: Record<string, unknown> = {}) =>
      workspace.receiveNotification(
        encodeRpcNotification("runtime.session.terminal", {
          identity,
          execution,
          submissionId: target.submissionId,
          status: "stopped",
          outcomeUnknown: true,
          snapshot: {},
          text: "original A result",
          ...overrides,
        }),
      );
    try {
      assert.equal(renderer.native.acknowledgement.accepted, true);
      workspace.receiveNotification(
        encodeRpcNotification("runtime.approval.pending", {
          approvalId: approval.approvalId,
          approvalBinding: approval.approvalBinding,
          operation: "edit",
          principal: { kind: "model", provider: "responses", model: "model-a" },
          execution: { ...approval.execution },
          grantId: approval.grantId,
          path: approval.path,
          resourcePath: approval.resourcePath,
          expectedRevision: approval.expectedRevision,
          replacementDigest: approval.replacementDigest,
          replacement: approval.replacement,
        }),
      );
      const other = snapshot(
        { runtimeId: "runtime-b", historyId: "history-b", sessionId: "session-b" },
        "profile-b",
      );
      workspace.updateSnapshot(other.runtime, other.frame, undefined, undefined);
      workspace.updateSnapshot(other.runtime, other.frame, undefined, undefined);
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /original-a.txt/u);
      assert.equal(resyncs.length, 0);
      assert.equal(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Stop" }))).ok,
        true,
      );
      await renderer.user.idle();
      assert.deepEqual(stops, [[identity, target.submissionId, execution]]);
      for (const wrong of [
        { submissionId: "other-submission" },
        { execution: { ...execution, runId: "other-run" } },
        { execution: { ...execution, generation: "other-generation" } },
        { identity: { ...identity, historyId: "other-history" } },
        { identity: { ...identity, runtimeId: "other-runtime" } },
        { execution: null },
      ]) {
        terminal(wrong);
        await renderer.user.idle();
        assert.match(renderer.screen.captureText(), /original-a.txt/u);
        assert.match(renderer.screen.captureText(), /Stop pending/u);
        assert.doesNotMatch(renderer.screen.captureText(), /Finished under/u);
        assert.doesNotMatch(renderer.screen.captureText(), /original A result/u);
      }
      terminal();
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /No pending file approval/u);
      assert.match(renderer.screen.captureText(), /Stopped · outcome unknown/u);
      assert.doesNotMatch(renderer.screen.captureText(), /original A result/u);
      assert.deepEqual(decisions, []);
      assert.ok(resyncs.includes("invalid-runtime-terminal-target"));
      await workspace.actions["workspace.session"]?.();
      terminal({
        identity: other.runtime.projection.identity,
        execution: { ...execution, profileId: "profile-b" },
        submissionId: "submission-b",
        status: "completed",
        text: "legitimate B result",
      });
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /legitimate B result/u);
      assert.doesNotMatch(renderer.screen.captureText(), /original A result/u);
    } finally {
      assert.equal(renderer.dispose().ok, true);
      workspace.dispose();
    }
  },
);

void test(
  "terminal without a captured approval submission retains the decision for resynchronization",
  { timeout: 60_000 },
  async () => {
    const initial = snapshot();
    const resyncs: string[] = [];
    const stops: unknown[] = [];
    const workspace = createClientWorkspace({
      initialSnapshotFrame: initial.frame,
      initialSnapshot: initial.runtime,
      initialApproval: approval,
      profilePeer: createProfileEditorPeer(catalog(), "unknown-client"),
      requestResync: (reason) => resyncs.push(reason),
      sendFrame: async () => {},
      approvalPeer: {
        stopSession: async (...args) => {
          stops.push(args);
        },
        decideApproval: async () => {
          throw new Error("no decision was requested");
        },
      },
    });
    const renderer = renderNode(createElement(workspace.Frame), {
      viewport: { columns: 100, rows: 42 },
      actions: workspace.actions,
    });
    try {
      workspace.receiveNotification(
        encodeRpcNotification("runtime.session.terminal", {
          identity,
          execution,
          submissionId: target.submissionId,
          status: "completed",
          snapshot: {},
          text: "received result",
        }),
      );
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /original-a.txt/u);
      assert.ok(resyncs.includes("pending-file-approval-owner-unresolved"));
      await workspace.actions["workspace.session"]?.();
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /received result/u);
      const other = snapshot(
        { runtimeId: "runtime-b", historyId: "history-b", sessionId: "session-b" },
        "profile-b",
      );
      const otherStop = {
        ...target,
        identity: other.runtime.projection.identity,
        execution: { ...execution, profileId: "profile-b" },
        submissionId: "submission-b",
      };
      workspace.updateSnapshot(other.runtime, other.frame, undefined, otherStop);
      workspace.updateSnapshot(other.runtime, other.frame, undefined, otherStop);
      workspace.receiveNotification(
        encodeRpcNotification("runtime.session.stop.state", {
          snapshot: {
            activeStop: {
              identity: { ...otherStop.identity },
              execution: { ...otherStop.execution },
              submissionId: otherStop.submissionId,
              status: otherStop.status,
            },
          },
        }),
      );
      await workspace.actions["workspace.approvals"]?.();
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /original-a.txt/u);
      assert.match(renderer.screen.captureText(), /task association unavailable/u);
      assert.equal(
        renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
        true,
      );
      await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Stop" }));
      await renderer.user.idle();
      assert.deepEqual(stops, []);
      assert.deepEqual(resyncs, ["pending-file-approval-owner-unresolved"]);
    } finally {
      assert.equal(renderer.dispose().ok, true);
      workspace.dispose();
    }
  },
);

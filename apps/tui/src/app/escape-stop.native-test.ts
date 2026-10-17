import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@sytui/testing";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import {
  encodeRpcNotification,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type { PrivateRuntimeCommandApproval } from "../../../../packages/runtime/src/service/application.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import { createClientWorkspace } from "./client-app.tsx";

const identity = {
  runtimeId: "runtime-escape",
  historyId: "history-escape",
  sessionId: "session-escape",
};
const execution = {
  profileId: "work",
  runId: "run-work",
  generation: "generation-work",
  configRevision: "revision-work",
};
const target = { identity, execution, submissionId: "original-work", status: "active" as const };
const approval: PrivateRuntimeCommandApproval = {
  approvalId: "pending-command",
  callId: "call-command",
  grantId: "workspace-check",
  execution,
  mode: "always-ask",
  reason: "always-ask",
  rationale: "Check the workspace",
  action: {
    executable: "/usr/bin/true",
    argv: [],
    cwd: "/workspace",
    environment: [],
    redacted: false,
    truncated: false,
  },
  bindings: {
    action: "a".repeat(64),
    context: "b".repeat(64),
    policy: "c".repeat(64),
    decision: "d".repeat(64),
  },
};

function fixture(withDecision = false) {
  const frame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity,
      cursor: "0",
      state: {
        submissions: [
          { submissionId: target.submissionId, disposition: "started", execution, terminal: null },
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
  if (replay.status !== "applied") throw new Error("invalid Escape fixture");
  const snapshot = {
    connection: "connected" as const,
    profile: { id: "work", label: "Work" },
    projection: replay.projection,
    transcript: [
      {
        id: "received-result",
        kind: "assistant" as const,
        status: "completed" as const,
        content: "Retained completed result",
      },
    ],
  };
  const catalog = new ProfileDraftCatalog({
    profiles: new Map(
      ["work", "personal"].map((id) => [
        id,
        {
          status: "available" as const,
          definition: { id, displayName: id, revision: "1", sections: {} },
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
  const stops: unknown[][] = [];
  const decisions: unknown[][] = [];
  const sent: Uint8Array[] = [];
  const workspace = createClientWorkspace({
    initialSnapshot: snapshot,
    initialSnapshotFrame: frame,
    initialStopTarget: target,
    profilePeer: createProfileEditorPeer(catalog, "escape-stop-test"),
    requestResync: (reason) => {
      throw new Error(`unexpected resync: ${reason}`);
    },
    sendFrame: async (outgoing) => {
      sent.push(outgoing.slice());
    },
    approvalPeer: {
      stopSession: async (...args) => {
        stops.push(args);
      },
      decideApproval: async (...args) => {
        decisions.push(args);
      },
    },
    ...(withDecision
      ? {
          initialCommandState: {
            settings: {
              mode: "always-ask" as const,
              reviewer: { provider: "openai-responses" as const, model: "independent-reviewer" },
              grants: [],
            },
            pendingApproval: approval,
            activeStop: target,
          },
          commandPeer: {
            decideCommandApproval: async (...args: unknown[]) => {
              decisions.push(args);
            },
            setCommandApprovalMode: async () => {
              throw new Error("Escape must not change mode");
            },
            revokeCommandGrant: async () => {
              throw new Error("Escape must not revoke grants");
            },
          },
        }
      : {}),
  });
  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = testRender(workspace.source, {
      viewport: { columns: 110, rows: 48 },
      actions: workspace.actions,
    });
  } catch (cause) {
    workspace.source.dispose();
    throw cause;
  }
  return {
    workspace,
    renderer,
    stops,
    decisions,
    sent,
    snapshot,
    frame,
    async click(name: string) {
      assert.ok(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
      );
      await renderer.user.idle();
    },
    async focusEditor() {
      assert.ok(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("textbox", { name: "Message input" }),
          )
        ).ok,
      );
    },
    terminal(submissionId: string) {
      workspace.receiveNotification(
        encodeRpcNotification("runtime.session.terminal", {
          identity,
          execution,
          submissionId,
          status: "stopped",
          snapshot: {},
        }),
      );
    },
    dispose() {
      try {
        assert.ok(renderer.dispose().ok);
      } finally {
        workspace.source.dispose();
      }
    },
  };
}

void test(
  "session Escape targets original work without clearing history or draft",
  { timeout: 15_000 },
  async () => {
    const current = fixture();
    const { workspace, renderer } = current;
    try {
      assert.equal(renderer.native.acknowledgement.accepted, true);
      await current.focusEditor();
      assert.ok((await renderer.user.text("continue after checking results")).ok);
      workspace.updateSnapshot(
        { ...current.snapshot, profile: { id: "personal", label: "Personal" } },
        current.frame,
        undefined,
        target,
      );
      await renderer.user.idle();
      await current.focusEditor();
      const escape = await renderer.user.keyboard({ key: "Escape" });
      assert.ok(escape.ok);
      if (escape.ok) assert.equal(escape.value.command?.commandId, "workspace.stop");
      await renderer.user.idle();
      assert.deepEqual(current.stops, [[identity, target.submissionId, execution]]);
      assert.match(renderer.screen.captureText(), /Stop pending/u);
      assert.match(renderer.screen.captureText(), /continue after checking results/u);
      assert.match(renderer.screen.captureText(), /Retained completed result/u);
      const inputId = renderer.screen.getByRole("textbox", { name: "Message input" }).nodeId;
      const input = renderer.output.scene.nodes.find((node) => node.id === inputId);
      assert.equal(input?.props.kind, "input");
      if (input?.props.kind === "input") {
        assert.equal(input.props.value, "continue after checking results");
      }
      assert.deepEqual(current.sent, []);
      await renderer.user.keyboard({ key: "Escape" });
      current.terminal("unrelated-work");
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /Stop pending/u);
      assert.equal(current.stops.length, 1);
      current.terminal(target.submissionId);
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /Stopped · reconcile/u);
      assert.equal(current.stops.length, 1);
      assert.deepEqual(current.decisions, []);
      workspace.updateSnapshot(current.snapshot, current.frame, undefined, undefined);
      await renderer.user.idle();
      await current.focusEditor();
      assert.ok((await renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] })).ok);
      await renderer.user.idle();
      assert.equal(current.sent.length, 1);
      const outgoing = current.sent[0];
      assert.ok(outgoing);
      const submitted = parseRpcEnvelope(outgoing);
      assert.equal(submitted.kind, "request");
      if (submitted.kind === "request") {
        assert.equal(submitted.method, "client.session.submit");
        const params = submitted.params;
        assert.ok(params && !Array.isArray(params));
        assert.deepEqual((params as Record<string, unknown>)["payload"], {
          text: "continue after checking results",
        });
      }
    } finally {
      current.dispose();
    }
  },
);

void test(
  "modal Escape cannot cancel background work or replace pending decisions",
  { timeout: 15_000 },
  async () => {
    const current = fixture(true);
    const { workspace, renderer } = current;
    try {
      assert.equal(renderer.native.acknowledgement.accepted, true);
      await current.click("Profiles");
      await current.click("Delete profile");
      assert.ok(renderer.screen.getByRole("dialog", { name: "Delete profile" }));
      const escape = await renderer.user.keyboard({ key: "Escape" });
      assert.ok(escape.ok);
      if (escape.ok) assert.equal(escape.value.command?.commandId, "profile.delete.dismiss");
      await renderer.user.idle();
      assert.equal(renderer.screen.queryByRole("dialog", { name: "Delete profile" }), null);
      assert.deepEqual(current.stops, []);
      assert.deepEqual(current.decisions, []);
      assert.deepEqual(current.sent, []);
      await current.click("Commands");
      assert.match(renderer.screen.captureText(), /call-command/u);
      await renderer.user.keyboard({ key: "Escape" });
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /call-command/u);
      assert.deepEqual(current.stops, []);
      assert.deepEqual(current.decisions, []);
      await current.click("Stop");
      assert.deepEqual(current.stops, [[identity, target.submissionId, execution]]);
      assert.deepEqual(current.decisions, []);
      assert.match(renderer.screen.captureText(), /Stop pending/u);
      assert.match(renderer.screen.captureText(), /call-command/u);
      workspace.disconnect();
      await current.click("Session");
      await current.focusEditor();
      await renderer.user.keyboard({ key: "Escape" });
      await renderer.user.idle();
      assert.equal(current.stops.length, 1);
      assert.deepEqual(current.sent, []);
      workspace.source.dispose();
      await workspace.actions["workspace.stop"]?.();
      assert.equal(current.stops.length, 1);
    } finally {
      current.dispose();
    }
  },
);

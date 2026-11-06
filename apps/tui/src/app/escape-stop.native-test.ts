import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { testRender } from "@sytui/testing";
import { createElement } from "react";
import { renderNode } from "../../../../tests/helpers/react-view.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/main.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import {
  encodeRpcNotification,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  PrivateRuntimeApproval,
  PrivateRuntimeCommandApproval,
} from "../../../../packages/runtime/src/service/application.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import {
  prepareFullPresentation,
  prepareMinimalPresentation,
  type PresentationMode,
} from "../presentation/select.ts";
import { createClientWorkspace } from "./client-app.tsx";
await prepareFullPresentation();

await prepareMinimalPresentation();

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

const fileApproval: PrivateRuntimeApproval = {
  approvalId: "pending-file",
  approvalBinding: "file-binding",
  grantId: "workspace-files",
  execution,
  path: "notes.txt",
  resourcePath: "/workspace/notes.txt",
  expectedRevision: `sha256:${"a".repeat(64)}`,
  replacementDigest: `sha256:${"b".repeat(64)}`,
  replacement: "Retained proposed file change",
};

function fixture(
  withDecision: boolean | "file" = false,
  mode: PresentationMode = "full",
  child = false,
  withStopTarget = true,
) {
  const frame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity,
      cursor: "0",
      state: {
        submissions: [
          {
            clientId: "client-1",
            submissionId: target.submissionId,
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
  if (replay.status !== "applied") throw new Error("invalid Escape fixture");
  const snapshot = {
    connection: "connected" as const,
    selectionRevision: "selection-work",
    profile: { id: "work", label: "Work" },
    projection: replay.projection,
    ...(child
      ? {
          queue: {
            epoch: "epoch",
            cursor: "1",
            providerCapacity: 1 as const,
            paused: false,
            mode: "fifo" as const,
            controller: null,
            approvals: [],
            waitingApprovals: [],
            rows: [],
            children: [
              {
                parent: { identity, execution, submissionId: target.submissionId },
                child: {
                  identity: { ...identity, sessionId: "child" },
                  execution: { ...execution, runId: "child-run" },
                  submissionId: "child-submission",
                },
                roleLabel: "Reviewer",
                lifecycle: "running" as const,
                outcome: null,
                retirement: "active" as const,
                handoff: null,
              },
            ],
          },
        }
      : {}),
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
    presentationMode: mode,
    initialSnapshot: snapshot,
    initialSnapshotFrame: frame,
    ...(withStopTarget ? { initialStopTarget: target } : {}),
    profilePeer: {
      ...createProfileEditorPeer(catalog, "escape-stop-test"),
      async listReportedModels() {
        throw new Error("Unexpected model catalogue request");
      },
    },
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
    ...(withDecision === "file" ? { initialApproval: fileApproval } : {}),
    ...(withDecision === true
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
    renderer = renderNode(createElement(workspace.Frame), {
      viewport: mode === "minimal" ? { columns: 120, rows: 40 } : { columns: 110, rows: 44 },
      actions: workspace.actions,
      keymap: workspace.keymap,
    });
  } catch (cause) {
    workspace.dispose();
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
    /** The topbar control by command id: once Settings is open its nav also has a "Profiles" button. */
    topbar(commandId: string) {
      const entry = renderer.output.interaction.commandTargets.find((candidate) =>
        candidate.semanticCommandId.includes(commandId),
      );
      const node = renderer.accessibility.nodes.find(
        (candidate) => candidate.id === String(entry?.nodeId),
      );
      assert.ok(node, `no control mounted for ${commandId}`);
      return { nodeId: node.id, role: node.role, name: node.name ?? null, text: "", node };
    },
    async click(name: string) {
      const clicked = await renderer.user.clickTarget(
        name === "Profiles"
          ? this.topbar("workspace.profiles")
          : renderer.screen.getByRole("button", { name }),
      );
      if (!clicked.ok)
        throw new Error(`${clicked.error.code}: ${clicked.error.received.join(", ")}`);
      await renderer.user.idle();
    },
    // Minimal has no menu buttons and Full has no Approvals button: those destinations live in the Ctrl+P palette.
    async palette(name: string) {
      if (renderer.screen.queryByRole("textbox", { name: "Message input" }))
        await this.focusEditor();
      assert.ok((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok);
      await renderer.user.idle();
      assert.ok(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("textbox", { name: "Scoped search" }),
          )
        ).ok,
      );
      assert.ok((await renderer.user.fill(`@commands ${name}`)).ok);
      await renderer.user.idle();
      assert.ok(
        (await renderer.user.clickTarget(renderer.screen.getByRole("listitem", { name }))).ok,
      );
      await renderer.user.idle();
    },
    async go(name: string) {
      if (mode === "minimal" || name === "Approvals") await this.palette(name);
      else await this.click(name);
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
    terminal(submissionId: string, stoppedText?: string) {
      workspace.receiveNotification(
        encodeRpcNotification("runtime.session.terminal", {
          identity,
          execution,
          submissionId,
          status: "stopped",
          ...(stoppedText === undefined ? { outcomeUnknown: true } : { text: stoppedText }),
          snapshot: {},
        }),
      );
    },
    dispose() {
      try {
        assert.ok(renderer.dispose().ok);
      } finally {
        workspace.dispose();
      }
    },
  };
}

void test(
  "session Escape targets original work without clearing history or draft",
  { timeout: 150_000 },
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
      assert.match(renderer.screen.captureText(), /Stopped · outcome unknown/u);
      assert.equal(current.stops.length, 1);
      assert.deepEqual(current.decisions, []);
      const nextExecution = {
        ...execution,
        runId: "run-after-stop",
        generation: "generation-after-stop",
        configRevision: "revision-after-stop",
      };
      const reconciledFrame = new TextEncoder().encode(
        `${JSON.stringify({
          kind: "snapshot",
          version: { major: 1, minor: 0 },
          identity,
          cursor: "4",
          state: {
            submissions: [
              {
                clientId: "client-1",
                submissionId: target.submissionId,
                disposition: "started",
                execution,
                terminal: "cancelled",
              },
              {
                clientId: "client-1",
                submissionId: "ready-after-stop",
                disposition: "started",
                execution: nextExecution,
                terminal: null,
              },
            ],
            completedStreams: [execution],
            waitingApprovals: [],
            runtime: "active",
          },
          recent: [],
        })}\n`,
      );
      const reconciled = replayEventProjection(reconciledFrame, []);
      assert.equal(reconciled.status, "applied");
      if (reconciled.status !== "applied") throw new Error("invalid reconciled Escape fixture");
      assert.deepEqual(reconciled.projection.identity, identity);
      workspace.updateSnapshot(
        {
          ...current.snapshot,
          projection: reconciled.projection,
          selectionRevision: JSON.stringify(nextExecution),
        },
        reconciledFrame,
        undefined,
        undefined,
      );
      await renderer.user.idle();
      assert.deepEqual(current.sent, []);
      assert.match(renderer.screen.captureText(), /Retained completed result/u);
      await current.focusEditor();
      const nextInputId = renderer.screen.getByRole("textbox", { name: "Message input" }).nodeId;
      const nextInput = renderer.output.scene.nodes.find((node) => node.id === nextInputId);
      assert.equal(nextInput?.props.kind, "input");
      if (nextInput?.props.kind === "input") {
        assert.equal(nextInput.props.value, "continue after checking results");
      }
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
        assert.equal(
          (params as Record<string, unknown>)["selectionRevision"],
          JSON.stringify(nextExecution),
        );
        const payload = (params as Record<string, unknown>)["payload"];
        assert.ok(payload && typeof payload === "object" && !Array.isArray(payload));
        assert.deepEqual(
          { ...payload },
          {
            text: "continue after checking results",
          },
        );
      }
    } finally {
      current.dispose();
    }
  },
);

void test(
  "modal Escape cannot cancel background work or replace pending decisions",
  { timeout: 150_000 },
  async () => {
    const current = fixture(true);
    const { workspace, renderer } = current;
    try {
      assert.equal(renderer.native.acknowledgement.accepted, true);
      await current.click("Session");
      await current.focusEditor();
      assert.ok((await renderer.user.text("review before continuing")).ok);
      await current.click("Profiles"); // opens the Profiles section of Settings
      await renderer.screen.waitFor(() =>
        renderer.screen.getByRole("button", { name: "Delete profile" }),
      );
      await current.click("Delete profile");
      assert.ok(renderer.screen.getByRole("dialog", { name: "Delete profile" }));
      const escape = await renderer.user.keyboard({ key: "Escape" });
      assert.ok(escape.ok);
      await renderer.user.idle();
      assert.equal(renderer.screen.queryByRole("dialog", { name: "Delete profile" }), null);
      assert.deepEqual(current.stops, []);
      assert.deepEqual(current.decisions, []);
      assert.deepEqual(current.sent, []);
      await current.click("Commands");
      const details = renderer.screen.getByRole("region", { name: "command approval details" });
      assert.ok(details.nodeId);
      const press = async (key: string) => {
        const result = await renderer.user.keyboard(key);
        if (!result.ok)
          throw new Error(`${result.error.code}: ${result.error.received.join(", ")}`);
        await renderer.user.idle();
        return result.value;
      };
      const scrollPlacement = () => {
        const placement = renderer.native.applied.geometry?.placements.find(
          (candidate) => candidate.node === details.nodeId,
        );
        assert.ok(placement, "native geometry must include command approval details");
        return placement;
      };
      const assertCommandDisclosure = async () => {
        for (let tabs = 0; tabs < 32 && renderer.screen.queryFocused() !== details.nodeId; tabs++) {
          await press("Tab");
        }
        renderer.screen.assertFocus(details.nodeId);
        const top = scrollPlacement();
        assert.equal(top.scrollOffset.rows, 0);
        const bottomRow = Math.max(0, top.scrollExtent.height - top.contentRect.height);
        assert.ok(
          bottomRow > top.scrollOffset.rows,
          "command details must require native scrolling",
        );
        const end = await press("End");
        assert.equal(end.command?.commandId, "command-approval.scroll");
        const bottom = scrollPlacement();
        assert.equal(bottom.scrollOffset.rows, bottomRow);
        assert.ok(bottom.scrollOffset.rows > top.scrollOffset.rows);
        const raster = renderer.screen.captureText().replace(/[\s│╭╮╰╯─]+/gu, "");
        for (const field of [
          `Profile: ${execution.profileId}`,
          `Run: ${execution.runId}`,
          `Generation: ${execution.generation}`,
          `Configuration: ${execution.configRevision}`,
          `Call: ${approval.callId}`,
          `Action binding: ${approval.bindings.action}`,
          `Context binding: ${approval.bindings.context}`,
          `Policy binding: ${approval.bindings.policy}`,
          `Decision binding: ${approval.bindings.decision}`,
        ]) {
          assert.ok(
            raster.includes(field.replace(/\s+/gu, "")),
            `native disclosure must show ${field}`,
          );
        }
        const home = await press("Home");
        assert.equal(home.command?.commandId, "command-approval.scroll");
        assert.equal(scrollPlacement().scrollOffset.rows, 0);
      };
      await assertCommandDisclosure();
      const modeButton = renderer.screen.getByRole("button", { name: "Select Auto-approve mode" });
      assert.ok(modeButton.nodeId);
      for (
        let tabs = 0;
        tabs < 16 && renderer.screen.queryFocused() !== modeButton.nodeId;
        tabs++
      ) {
        assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
        await renderer.user.idle();
      }
      assert.equal(renderer.screen.queryFocused(), modeButton.nodeId);
      const approvalEscape = await renderer.user.keyboard({ key: "Escape" });
      assert.ok(approvalEscape.ok);
      await renderer.user.idle();
      await assertCommandDisclosure();
      assert.deepEqual(current.stops, [[identity, target.submissionId, execution]]);
      assert.deepEqual(current.decisions, []);
      assert.match(renderer.screen.captureText(), /Stop pending/u);
      const stopButton = renderer.screen.getByRole("button", { name: "Stop" });
      assert.equal(stopButton.node?.state.disabled, true);
      await renderer.user.clickTarget(stopButton);
      await renderer.user.idle();
      assert.equal(current.stops.length, 1);
      current.terminal("unrelated-work");
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /Stop pending/u);
      await assertCommandDisclosure();
      assert.deepEqual(current.decisions, []);
      current.terminal(target.submissionId);
      await renderer.user.idle();
      assert.match(renderer.screen.captureText(), /Stopped · outcome unknown/u);
      await assertCommandDisclosure();
      assert.deepEqual(current.decisions, []);
      workspace.disconnect();
      await renderer.user.idle();
      await current.click("Session");
      await current.focusEditor();
      assert.match(renderer.screen.captureText(), /review before continuing/u);
      assert.match(renderer.screen.captureText(), /Retained completed result/u);
      await renderer.user.keyboard({ key: "Escape" });
      await renderer.user.idle();
      assert.equal(current.stops.length, 1);
      assert.deepEqual(current.sent, []);
      workspace.dispose();
      await workspace.actions["workspace.stop"]?.();
      assert.equal(current.stops.length, 1);
    } finally {
      current.dispose();
    }
  },
);

void test(
  "toolbar Escape stops the captured task from the enabled Stop button",
  { timeout: 150_000 },
  async () => {
    const current = fixture();
    const { renderer } = current;
    try {
      assert.equal(renderer.native.acknowledgement.accepted, true);
      await current.focusEditor();
      assert.ok((await renderer.user.text("retain toolbar draft")).ok);
      const stop = renderer.screen.getByRole("button", { name: "Stop" });
      assert.ok(stop.nodeId);
      assert.equal(stop.node?.state.disabled, false);
      for (let tabs = 0; tabs < 16 && renderer.screen.queryFocused() !== stop.nodeId; tabs++) {
        assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
        await renderer.user.idle();
      }
      assert.equal(renderer.screen.queryFocused(), stop.nodeId);
      assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
      await renderer.user.idle();
      assert.deepEqual(current.stops, [[identity, target.submissionId, execution]]);
      assert.deepEqual(current.decisions, []);
      assert.deepEqual(current.sent, []);
      assert.match(renderer.screen.captureText(), /Stop pending/u);
      assert.match(renderer.screen.captureText(), /retain toolbar draft/u);
      assert.match(renderer.screen.captureText(), /Retained completed result/u);
      await renderer.user.keyboard({ key: "Escape" });
      await renderer.user.idle();
      assert.equal(current.stops.length, 1);
      current.terminal(target.submissionId, "Partial answer before stop");
      await renderer.user.idle();
      const settled = renderer.screen.captureText();
      assert.match(settled, /^\s*Stopped\s*$/mu);
      assert.doesNotMatch(settled, /outcome unknown/u);
      assert.match(settled, /SYPI · stopped[\s│]*\n[\s│]*Partial answer before stop/u);
      assert.match(settled, /retain toolbar draft/u);
    } finally {
      current.dispose();
    }
  },
);

void test(
  "file approval Escape preserves the decision until the matching task terminal",
  { timeout: 150_000 },
  async () => {
    const current = fixture("file");
    const { renderer, workspace } = current;
    try {
      assert.equal(renderer.native.acknowledgement.accepted, true);
      await current.click("Session");
      await current.focusEditor();
      assert.ok((await renderer.user.text("retain file approval draft")).ok);
      await current.click("Approvals");
      const details = renderer.screen.getByRole("region", { name: "approval details" });
      assert.ok(details.nodeId);
      for (let tabs = 0; tabs < 16 && renderer.screen.queryFocused() !== details.nodeId; tabs++) {
        assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
        await renderer.user.idle();
      }
      assert.equal(renderer.screen.queryFocused(), details.nodeId);
      assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
      await renderer.user.idle();
      assert.deepEqual(current.stops, [[identity, target.submissionId, execution]]);
      assert.deepEqual(current.decisions, []);
      assert.deepEqual(current.sent, []);
      assert.match(renderer.screen.captureText(), /Stop pending/u);
      assert.deepEqual(workspace.getPendingApproval(), fileApproval);
      current.terminal("unrelated-work");
      await renderer.user.idle();
      assert.deepEqual(workspace.getPendingApproval(), fileApproval);
      assert.match(renderer.screen.captureText(), /Stop pending/u);
      assert.deepEqual(current.decisions, []);
      current.terminal(target.submissionId);
      await renderer.user.idle();
      assert.equal(workspace.getPendingApproval(), null);
      assert.match(renderer.screen.captureText(), /Stopped · outcome unknown/u);
      assert.deepEqual(current.decisions, []);
      assert.deepEqual(current.sent, []);
      await current.click("Session");
      assert.match(renderer.screen.captureText(), /retain file approval draft/u);
      assert.match(renderer.screen.captureText(), /Retained completed result/u);
    } finally {
      current.dispose();
    }
  },
);

void test(
  "a notified file approval returns to the session once Stop settles it",
  { timeout: 120_000 },
  async () => {
    for (const mode of ["full", "minimal"] as const) {
      const current = fixture(false, mode);
      const { renderer, workspace } = current;
      const pending = encodeRpcNotification("runtime.approval.pending", {
        approvalId: fileApproval.approvalId,
        approvalBinding: fileApproval.approvalBinding,
        operation: "edit",
        principal: { kind: "model", provider: "responses", model: "model-a" },
        grantId: fileApproval.grantId,
        execution,
        path: fileApproval.path,
        resourcePath: fileApproval.resourcePath,
        expectedRevision: fileApproval.expectedRevision,
        replacementDigest: fileApproval.replacementDigest,
        replacement: fileApproval.replacement,
      });
      const showsSession = () =>
        renderer.screen.queryByRole("region", { name: "approval details" }) === null &&
        /Retained completed result/u.test(renderer.screen.captureText());
      try {
        assert.equal(renderer.native.acknowledgement.accepted, true);
        if (mode === "minimal") {
          assert.equal(
            renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
            false,
          );
          await current.go("Profiles");
          await renderer.screen.waitFor(() =>
            renderer.screen.getByRole("button", { name: "Delete profile" }),
          );
          await current.click("Delete profile");
          assert.ok(renderer.screen.getByRole("dialog", { name: "Delete profile" }));
          assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
          await renderer.user.idle();
          assert.equal(renderer.screen.queryByRole("dialog", { name: "Delete profile" }), null);
          assert.deepEqual(current.stops, [], "Escape dismisses an overlay before stopping work");
          assert.equal(workspace.getPendingApproval(), null);
          await current.go("Session");
        }
        workspace.receiveNotification(pending);
        await renderer.user.idle();
        assert.ok(workspace.getPendingApproval());
        assert.ok(renderer.screen.getByRole("region", { name: "approval details" }));
        assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
        await renderer.user.idle();
        assert.equal(current.stops.length, 1);
        assert.ok(workspace.getPendingApproval(), "Stop alone must not settle the approval");
        current.terminal("unrelated-work");
        await renderer.user.idle();
        assert.ok(workspace.getPendingApproval());
        assert.ok(renderer.screen.getByRole("region", { name: "approval details" }));
        current.terminal(target.submissionId);
        await renderer.user.idle();
        assert.equal(workspace.getPendingApproval(), null);
        assert.ok(showsSession(), "settling the approval must return to the session");

        // A later visit to Approvals is the user's choice and stays until they leave it.
        await current.go("Approvals");
        assert.equal(showsSession(), false);
        await current.go("Session");
        assert.ok(showsSession(), "Session pointer activation");
        await current.go("Approvals");
        if (mode === "minimal") {
          await current.go("Session");
          assert.ok(showsSession(), "Session palette activation");
          assert.deepEqual(current.decisions, []);
          continue;
        }
        const session = renderer.screen.getByRole("button", { name: "Session" });
        assert.ok(session.nodeId);
        for (let tabs = 0; tabs < 24 && renderer.screen.queryFocused() !== session.nodeId; tabs++) {
          assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
          await renderer.user.idle();
        }
        assert.equal(renderer.screen.queryFocused(), session.nodeId);
        assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
        await renderer.user.idle();
        assert.ok(showsSession(), "Session keyboard activation");
        assert.deepEqual(current.decisions, []);
      } finally {
        current.dispose();
      }
    }
  },
);

void test(
  "Profiles remains pointer accessible across repeated Session navigation",
  { timeout: 180_000 },
  async () => {
    for (const mode of ["full", "minimal"] as const) {
      const current = fixture(false, mode);
      const { renderer } = current;
      try {
        if (mode === "minimal") {
          for (let visit = 0; visit < 3; visit++) {
            await current.palette("Profiles");
            await renderer.screen.waitFor(() =>
              renderer.screen.getByRole("textbox", { name: "New profile name" }),
            );
            await current.palette("Session");
            renderer.screen.getByRole("textbox", { name: "Message input" });
            assert.equal(
              renderer.screen.queryByRole("textbox", { name: "New profile name" }),
              null,
            );
          }
          assert.deepEqual(current.stops, []);
          continue;
        }
        const assertSelection = (selected: "Profiles" | "Session") => {
          for (const name of ["Profiles", "Session"] as const) {
            const button =
              name === "Profiles"
                ? current.topbar("workspace.profiles")
                : renderer.screen.getByRole("button", { name });
            assert.equal(button.node?.state.selected, name === selected);
            assert.equal(button.node?.state.disabled, false);
          }
        };
        assertSelection("Session");
        for (let visit = 0; visit < 3; visit++) {
          const profiles = current.topbar("workspace.profiles");
          assert.equal(profiles.node?.state.disabled, false);
          const opened = await renderer.user.clickTarget(profiles);
          assert.ok(opened.ok);
          assert.equal(opened.value.route, "pointer");
          assert.equal(opened.value.pointer?.activated, true);
          assert.equal(opened.value.command?.commandId, "workspace.profiles");
          await renderer.screen.waitFor(() =>
            renderer.screen.getByRole("textbox", { name: "New profile name" }),
          );
          assertSelection("Profiles");
          const reselected = await renderer.user.clickTarget(current.topbar("workspace.profiles"));
          assert.ok(reselected.ok);
          assert.equal(reselected.value.route, "pointer");
          assert.equal(reselected.value.pointer?.activated, true);
          assert.equal(reselected.value.command?.commandId, "workspace.profiles");
          await renderer.user.idle();
          assertSelection("Profiles");
          await current.click("Session");
          renderer.screen.getByRole("textbox", { name: "Message input" });
          assert.equal(renderer.screen.queryByRole("textbox", { name: "New profile name" }), null);
          assertSelection("Session");
          await current.click("Session");
          assertSelection("Session");
        }
        assert.deepEqual(current.stops, []);
        assert.deepEqual(current.decisions, []);
        assert.deepEqual(current.sent, []);
      } finally {
        current.dispose();
      }
    }
  },
);

for (const mode of ["full", "minimal"] as const) {
  for (const operation of ["read", "edit", "create"] as const) {
    void test(
      `${mode} child ${operation} consent keeps parent Escape Stop`,
      { timeout: 150_000 },
      async () => {
        const current = fixture(false, mode, true, operation !== "create");
        const { workspace, renderer } = current;
        const childExecution = { ...execution, runId: "child-run" };
        try {
          workspace.receiveNotification(
            encodeRpcNotification("runtime.approval.pending", {
              ...fileApproval,
              execution: childExecution,
              operation,
              principal: { kind: "model", provider: "responses", model: "model-a" },
            }),
          );
          await renderer.user.idle();
          assert.deepEqual(workspace.getPendingApproval()?.execution, childExecution);
          // Minimal shows its Stop control only on the session view; Escape is probed below.
          if (mode === "full")
            assert.equal(
              renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
              operation === "create",
            );
          assert.deepEqual(current.stops, []);
          workspace.receiveNotification(
            encodeRpcNotification("runtime.session.stop.state", {
              snapshot: { activeStop: target },
            }),
          );
          await renderer.user.idle();
          if (mode === "full")
            assert.equal(
              renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
              false,
            );
          assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
          await renderer.user.idle();
          assert.deepEqual(current.stops, [[identity, target.submissionId, execution]]);
          assert.deepEqual(current.decisions, []);
          assert.deepEqual(workspace.getPendingApproval()?.execution, childExecution);
          current.terminal(target.submissionId);
          await renderer.user.idle();
          assert.equal(workspace.getPendingApproval(), null);
        } finally {
          current.dispose();
        }
      },
    );
  }
}

const encode = (value: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`);
for (const mode of ["full", "minimal"] as const) {
  void test(
    `${mode} Escape stops streaming and Enter continues retained context`,
    { timeout: 100_000 },
    async () => {
      const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-es-"));
      const stateDirectory = join(directory, "s");
      const workspaceDirectory = join(directory, "w");
      mkdirSync(stateDirectory, { mode: 0o700 });
      mkdirSync(workspaceDirectory, { mode: 0o700 });
      const requests: Record<string, unknown>[] = [];
      const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
      const terminals: unknown[] = [];
      const application = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory,
        provider: {
          kind: "responses",
          label: "Continuity fixture",
          credentialReference: "continuity-credential",
          modelReference: "continuity-model",
          selection: { accountId: "continuity", apiKey: "synthetic-key", model: "model" },
          fetcher: async (_url, init) => {
            assert.equal(typeof init?.body, "string");
            requests.push(JSON.parse(init?.body as string) as Record<string, unknown>);
            const number = requests.length;
            return new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controllers.push(controller);
                  controller.enqueue(
                    encode({
                      type: "response.output_item.added",
                      output_index: 0,
                      item: {
                        id: `answer-${number}`,
                        type: "message",
                        role: "assistant",
                        content: [],
                      },
                    }),
                  );
                  controller.enqueue(
                    encode({
                      type: "response.output_text.delta",
                      item_id: `answer-${number}`,
                      output_index: 0,
                      content_index: 0,
                      delta:
                        number === 1
                          ? "Retained partial answer"
                          : "Continuing with earlier context",
                    }),
                  );
                  const abort = () => controller.error(new Error("Provider interrupted"));
                  if (init?.signal?.aborted) abort();
                  else init?.signal?.addEventListener("abort", abort, { once: true });
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            );
          },
        },
      });
      const connection = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      const peer = createRemoteProfilePeer(connection);
      let opened = await peer.openWorkspace();
      await peer.loadDraft(opened.runtime.profile.id);
      opened = await peer.openWorkspace();
      assert.ok(opened.runtime.queue);
      assert.equal(typeof peer.followQueue, "function", "remote peer must follow the queue");
      await peer.followQueue?.(opened.runtime.queue);
      const workspace = createClientWorkspace({
        presentationMode: mode,
        initialSnapshot: opened.runtime,
        initialSnapshotFrame: opened.snapshotFrame,
        profilePeer: peer,
        queuePeer: peer,
        approvalPeer: peer,
        sendFrame: async (frame) => {
          await connection.sendFrame(frame);
        },
        requestResync: (reason) => {
          throw new Error(reason);
        },
      });
      const detach = connection.onFrame((frame) => {
        workspace.receiveNotification(frame);
        const notice = parseRpcEnvelope(frame);
        if (notice.kind === "notification" && notice.method === "runtime.session.terminal")
          terminals.push((notice.params as Record<string, unknown>)["status"]);
      });
      const renderer = renderNode(createElement(workspace.Frame), {
        viewport: { columns: 120, rows: 44 },
        actions: workspace.actions,
        keymap: workspace.keymap,
      });
      const wait = (ready: () => boolean, description: string) =>
        waitForNativeWorkspace(workspace, renderer, ready, description);
      const submit = async (text: string) => {
        assert.ok(
          (
            await renderer.user.clickTarget(
              renderer.screen.getByRole("textbox", { name: "Message input" }),
            )
          ).ok,
        );
        assert.ok((await renderer.user.text(text)).ok);
        assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
      };
      try {
        assert.equal(renderer.native.acknowledgement.accepted, true);
        await submit("Remember the amber lighthouse");
        await wait(
          () => renderer.screen.captureText().includes("Retained partial answer"),
          "first streamed answer",
        );
        assert.deepEqual(terminals, []);
        assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
        await wait(() => terminals.length === 1, "stopped terminal");
        assert.deepEqual(terminals, ["stopped"]);
        await wait(() => renderer.screen.captureText().includes("Stopped"), "stopped presentation");
        await submit("Continue the lighthouse discussion");
        await wait(
          () => renderer.screen.captureText().includes("Continuing with earlier context"),
          "next streamed answer",
        );
        assert.equal(requests.length, 2);
        assert.deepEqual(terminals, ["stopped"], "second reply is still streaming");
        const context = JSON.stringify(requests[1]?.["input"]);
        assert.match(context, /Remember the amber lighthouse/u);
        assert.match(context, /Retained partial answer/u);
        assert.match(context, /Continue the lighthouse discussion/u);
        assert.match(renderer.screen.captureText(), /Retained partial answer/u);
        const controller = controllers[1];
        assert.ok(controller);
        controller.enqueue(
          encode({
            type: "response.output_text.done",
            item_id: "answer-2",
            output_index: 0,
            content_index: 0,
            text: "Continuing with earlier context",
          }),
        );
        controller.enqueue(
          encode({
            type: "response.output_item.done",
            output_index: 0,
            item: {
              id: "answer-2",
              type: "message",
              role: "assistant",
              status: "completed",
              content: [{ type: "output_text", text: "Continuing with earlier context" }],
            },
          }),
        );
        controller.enqueue(
          encode({
            type: "response.completed",
            response: {
              id: "continued",
              status: "completed",
              output: [
                {
                  id: "answer-2",
                  type: "message",
                  role: "assistant",
                  status: "completed",
                  content: [{ type: "output_text", text: "Continuing with earlier context" }],
                },
              ],
            },
          }),
        );
        controller.close();
        await wait(() => terminals.length === 2, "continued terminal");
        assert.deepEqual(terminals, ["stopped", "completed"]);
      } finally {
        for (const controller of controllers) {
          controller.error(new Error("Fixture cleanup"));
        }
        detach();
        assert.ok(renderer.dispose().ok);
        workspace.dispose();
        await connection.close();
        await application.waitForActiveDispatches();
        await application.close();
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
}

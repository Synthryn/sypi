import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { mountNode } from "../../../../tests/helpers/action-spy.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  replayEventProjection,
  type EventHistoryIdentity,
} from "../../../../packages/protocol/src/event-contract.ts";
import { encodeRpcNotification } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import type {
  PrivateRuntimeApproval,
  PrivateRuntimeCommandApproval,
  PrivateRuntimeCommandState,
} from "../../../../packages/runtime/src/service/application.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import type { RuntimeCommandSettingsSummary } from "../../../../packages/runtime/src/sessions/command-execution.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

const identity: EventHistoryIdentity = {
  runtimeId: "runtime-command-ui",
  historyId: "history-command-ui",
  sessionId: "session-command-ui",
};
const execution: ExecutionIdentity = {
  profileId: "profile-command-ui",
  runId: "run-command-ui",
  generation: "generation-command-ui",
  configRevision: "revision-command-ui",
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

function catalog(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: execution.profileId,
    displayName: "Command UI",
    revision: "profile-command-ui-v1",
    sections: { appearance: { local: { theme: "light" } } },
  };
  const entry: ProfileEntry = { status: "available", definition };
  return new ProfileDraftCatalog({
    profiles: new Map([[execution.profileId, entry]]),
    schemas,
    builtin: {
      revision: "builtin-command-ui-v1",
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

void test("private command approval controls preserve exact action and Stop", async () => {
  const frame = wireFrame({
    kind: "snapshot",
    version: { major: 1, minor: 0 },
    identity,
    cursor: "0",
    state: {
      submissions: [
        {
          clientId: "private-user",
          submissionId: "submission-command-ui",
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
  });
  const replay = replayEventProjection(frame, []);
  assert.equal(replay.status, "applied");
  if (replay.status !== "applied") throw new Error("initial command UI snapshot is invalid");

  const settings: RuntimeCommandSettingsSummary = {
    mode: "always-ask",
    reviewer: { provider: "openai-responses", model: "independent-command-reviewer" },
    grants: [
      {
        id: "node-workspace",
        executable: "/usr/bin/node",
        directory: ".",
        requireUserApproval: false,
        revoked: false,
      },
    ],
  };
  const approval: PrivateRuntimeCommandApproval = {
    approvalId: "approval-command-exact",
    callId: "call-command-exact",
    grantId: "node-workspace",
    execution,
    mode: "always-ask",
    reason: "always-ask",
    rationale: "Run the requested check and report only its result.",
    action: {
      executable: "/usr/bin/node",
      argv: ["-e", "process.stdout.write('checked\\n')"],
      cwd: "/workspace/project",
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
  const activeStop = {
    identity,
    submissionId: "submission-command-ui",
    execution,
    status: "active" as const,
  };
  const initialCommandState: PrivateRuntimeCommandState = {
    settings,
    pendingApproval: approval,
    activeStop,
  };
  const decisions: { readonly target: unknown; readonly decision: string }[] = [];
  const modeChanges: string[] = [];
  const revokedGrants: string[] = [];
  const stops: ControlObject[] = [];
  const commandResyncs: string[] = [];
  let currentSettings = settings;
  const commandPeer = {
    async decideCommandApproval(
      target: {
        readonly approvalId: string;
        readonly callId: string;
        readonly execution: ExecutionIdentity;
        readonly binding: string;
      },
      decision: "deny" | "allow-once" | "always-workspace" | "always-all",
    ): Promise<void> {
      decisions.push({ target, decision });
      if (decisions.length === 1) throw new Error("synthetic command response loss");
    },
    async setCommandApprovalMode(
      mode: RuntimeCommandSettingsSummary["mode"],
    ): Promise<RuntimeCommandSettingsSummary> {
      modeChanges.push(mode);
      currentSettings = { ...currentSettings, mode };
      return currentSettings;
    },
    async revokeCommandGrant(grantId: string): Promise<RuntimeCommandSettingsSummary> {
      revokedGrants.push(grantId);
      currentSettings = {
        ...currentSettings,
        grants: currentSettings.grants.map((grant) =>
          grant.id === grantId ? { ...grant, revoked: true } : grant,
        ),
      };
      return currentSettings;
    },
  };
  const approvalPeer = {
    async decideApproval(
      _approval: PrivateRuntimeApproval,
      _decision: "deny" | "allow-once" | "always-workspace" | "always-all",
    ): Promise<void> {},
    async stopSession(
      stopIdentity: EventHistoryIdentity,
      submissionId: string,
      stopExecution: ExecutionIdentity,
    ): Promise<void> {
      stops.push({
        identity: { ...stopIdentity },
        submissionId,
        execution: { ...stopExecution },
      });
    },
  };
  const workspace = createClientWorkspace({
    initialSnapshotFrame: frame,
    initialSnapshot: {
      connection: "connected",
      profile: { id: execution.profileId, label: "Command UI" },
      projection: replay.projection,
      transcript: [],
    },
    profilePeer: createProfileEditorPeer(catalog(), "command-ui-test"),
    requestResync: (reason) => {
      throw new Error(`unexpected profile resynchronization: ${reason}`);
    },
    requestCommandResync: (reason) => commandResyncs.push(reason),
    sendFrame: async () => {
      throw new Error("command approval UI must not submit a conversation message");
    },
    initialCommandState,
    initialStopTarget: activeStop,
    commandPeer,
    approvalPeer,
  });
  const renderer = mountNode(createElement(workspace.Frame), {
    viewport: { columns: 104, rows: 72 },
    actions: workspace.actions,
  }).renderer;

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    const capture = (): string =>
      renderer.screen
        .captureText()
        .replace(/[│╭╮╰╯─]+/gu, " ")
        .replace(/\s+/gu, " ");
    let text = capture();
    assert.match(text, /Always ask \(default\)/u);
    assert.match(text, /Auto-approve/u);
    assert.match(text, /Approve all \(danger\)/u);
    assert.match(text, /Selected independent reviewer: openai-responses/u);
    assert.match(text, /Mode at admission: Always ask/u);
    assert.match(text, /Profile: profile-command-ui/u);
    assert.match(text, /Run: run-command-ui/u);
    assert.match(text, /call-command-exact/u);
    assert.match(text, /Decision binding: d{64}/u);
    assert.match(text, /Run the requested check and report only its result/u);
    assert.match(text, /checked/u);

    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name: "Select Approve all (danger) mode" }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    text = capture();
    assert.deepEqual(modeChanges, ["approve-all"]);
    assert.match(text, /DANGER:/u);
    assert.match(text, /Mode at admission: Always ask/u);

    const approveButton = renderer.screen.getByRole("button", {
      name: "Approve this exact command",
    });
    assert.equal((await renderer.user.clickTarget(approveButton)).ok, true);
    await renderer.user.idle();
    assert.deepEqual(commandResyncs, ["command-decision-outcome-unknown"]);
    assert.equal(
      renderer.screen.getByRole("button", { name: "Approve this exact command" }).node?.state
        .disabled,
      true,
    );
    workspace.updateCommandState(
      { settings: currentSettings, pendingApproval: approval, activeStop },
      { reconciled: true },
    );
    await renderer.user.idle();
    assert.equal(
      renderer.screen.getByRole("button", { name: "Approve this exact command" }).node?.state
        .disabled,
      false,
    );
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name: "Approve this exact command" }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    assert.deepEqual(decisions, [
      {
        target: {
          approvalId: approval.approvalId,
          callId: approval.callId,
          execution,
          binding: approval.bindings.decision,
        },
        decision: "allow-once",
      },
      {
        target: {
          approvalId: approval.approvalId,
          callId: approval.callId,
          execution,
          binding: approval.bindings.decision,
        },
        decision: "allow-once",
      },
    ]);

    workspace.receiveNotification(
      encodeRpcNotification("runtime.command.result", {
        identity: {
          runtimeId: identity.runtimeId,
          historyId: identity.historyId,
          sessionId: identity.sessionId,
        },
        submissionId: activeStop.submissionId,
        callId: approval.callId,
        execution: {
          profileId: execution.profileId,
          runId: execution.runId,
          generation: execution.generation,
          configRevision: execution.configRevision,
        },
        status: "completed",
        action: {
          executable: "/usr/bin/node",
          argv: ["-e", "process.stdout.write('checked\\n')"],
          cwd: "/workspace/project",
          environment: [],
          redacted: false,
          truncated: false,
        },
        stdout: {
          text: "api-key=[redacted]",
          redacted: true,
          transformed: true,
          truncated: false,
        },
        stderr: {
          text: "checked stderr",
          redacted: false,
          transformed: false,
          truncated: false,
        },
        exitCode: 0,
        signal: null,
        cleanup: {
          status: "complete",
          scope: "posix-process-group-only",
          groupEmpty: true,
          stdioClosed: true,
          detachedDescendants: "not_certified",
          signalSent: null,
        },
        decision: {
          mode: "approve-all",
          source: "mode",
          binding: "e".repeat(64),
          actionBinding: approval.bindings.action,
          contextBinding: approval.bindings.context,
          policyBinding: approval.bindings.policy,
        },
      }),
    );
    await renderer.user.idle();
    assert.match(capture(), /Command call-command-exact/u);
    assert.match(capture(), /api-key=\[redacted\]/u);
    assert.match(capture(), /checked stderr/u);
    assert.match(capture(), /Cleanup complete/u);
    assert.doesNotMatch(capture(), /native-output-secret/u);

    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Stop" }))).ok,
      true,
    );
    await renderer.user.idle();
    assert.deepEqual(stops, [
      {
        identity,
        submissionId: activeStop.submissionId,
        execution,
      },
    ]);

    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name: "Revoke grant node-workspace" }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    assert.deepEqual(revokedGrants, ["node-workspace"]);
    assert.match(capture(), /revoked/u);

    const fileApproval: PrivateRuntimeApproval = {
      approvalId: "file-approval-after-commands",
      approvalBinding: "file-approval-binding",
      operation: "edit",
      principal: { kind: "model", provider: "responses", model: "file-model" },
      execution: {
        profileId: execution.profileId,
        runId: execution.runId,
        generation: execution.generation,
        configRevision: execution.configRevision,
      },
      grantId: "workspace-files",
      path: "notes.txt",
      resourcePath: "allowed/notes.txt",
      expectedRevision: `sha256:${"a".repeat(64)}`,
      replacementDigest: `sha256:${"b".repeat(64)}`,
      replacement: "updated note\n",
    };
    workspace.updateSnapshot(
      {
        connection: "connected",
        profile: { id: execution.profileId, label: "Command UI" },
        projection: replay.projection,
        transcript: [],
      },
      frame,
      fileApproval,
      activeStop,
      undefined,
    );
    await renderer.user.idle();
    assert.equal(
      renderer.screen.getByRole("button", { name: "Approve this file edit" }).node?.state.disabled,
      false,
    );

    workspace.receiveNotification(
      encodeRpcNotification("runtime.session.terminal", {
        identity: {
          runtimeId: identity.runtimeId,
          historyId: identity.historyId,
          sessionId: identity.sessionId,
        },
        submissionId: "file-decision-settled",
        execution: {
          profileId: execution.profileId,
          runId: execution.runId,
          generation: execution.generation,
          configRevision: execution.configRevision,
        },
        status: "completed",
        snapshot: {},
      }),
    );
    await renderer.user.idle();
    // The footer shows Commands only while one is pending and the palette is closed behind a file
    // approval, so the view is selected through its workspace action.
    await workspace.actions["workspace.commands"]?.();
    await renderer.user.idle();

    const otherExecution: ExecutionIdentity = {
      profileId: "profile-command-other",
      runId: "run-command-other",
      generation: "generation-command-other",
      configRevision: "revision-command-other",
    };
    const otherIdentity = { ...identity, sessionId: "session-command-other" };
    const otherFrame = wireFrame({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity: otherIdentity,
      cursor: "0",
      state: {
        submissions: [
          {
            clientId: "private-user",
            submissionId: "submission-command-other",
            disposition: "started",
            execution: otherExecution,
            terminal: null,
          },
        ],
        completedStreams: [],
        waitingApprovals: [],
        runtime: "active",
      },
      recent: [],
    });
    const otherReplay = replayEventProjection(otherFrame, []);
    assert.equal(otherReplay.status, "applied");
    if (otherReplay.status !== "applied") throw new Error("replacement snapshot is invalid");
    workspace.updateSnapshot(
      {
        connection: "connected",
        profile: { id: otherExecution.profileId, label: "Other profile" },
        projection: otherReplay.projection,
        transcript: [],
      },
      otherFrame,
      undefined,
      undefined,
    );
    await renderer.user.idle();
    assert.doesNotMatch(capture(), /api-key=\[redacted\]/u);

    workspace.receiveNotification(
      encodeRpcNotification("runtime.command.result", {
        identity: {
          runtimeId: identity.runtimeId,
          historyId: identity.historyId,
          sessionId: identity.sessionId,
        },
        submissionId: activeStop.submissionId,
        callId: approval.callId,
        execution: {
          profileId: execution.profileId,
          runId: execution.runId,
          generation: execution.generation,
          configRevision: execution.configRevision,
        },
        status: "denied",
        action: {
          executable: "/usr/bin/node",
          argv: ["-e", "process.stdout.write('checked\\n')"],
          cwd: "/workspace/project",
          environment: [],
          redacted: false,
          truncated: false,
        },
        reason: "policy",
      }),
    );
    await renderer.user.idle();
    assert.equal(commandResyncs.at(-1), "stale-command-result-target");
    assert.doesNotMatch(capture(), /api-key=\[redacted\]/u);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    workspace.dispose();
  }
});

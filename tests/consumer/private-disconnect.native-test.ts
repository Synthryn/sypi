import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ComponentTestRenderer } from "@sytui/testing";
import { testRender } from "../helpers/sypi-test-render.ts";
import type { UIActionContext, UIActionHandler, UIActionRegistry } from "@sytui/jsx";
import { createElement } from "react";
import {
  baseCommandId,
  dispatchRefused,
  keyboardContext,
  renderNodeSpied,
} from "../helpers/action-spy.ts";
import { borrowRoot } from "../helpers/react-view.ts";
import { createNativeJourney } from "../helpers/native-journey.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import {
  replayEventProjection,
  type EventHistoryIdentity,
} from "../../packages/protocol/src/event-contract.ts";
import {
  encodeRpcNotification,
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import { ProfileDraftCatalog } from "../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileEntry,
  ResolutionInput,
  SectionSchemas,
} from "../../packages/runtime/src/profiles/resolve.ts";
import { openPrivateProfileStore } from "../../packages/runtime/src/profiles/private-store.ts";
import { startPrivateLocalService } from "../../packages/runtime/src/service/local-service.ts";
import type { PrivateRuntimeApproval } from "../../packages/runtime/src/service/application.ts";
import type { ExecutionIdentity } from "../../packages/protocol/src/handshake-contract.ts";
import { createClientWorkspace } from "../../apps/tui/src/app/client-app.tsx";
import {
  runPrivateNativeApplication,
  type PrivateNativeWorkspace,
} from "../../apps/tui/src/main.tsx";
import { createProfileEditorPeer } from "../../apps/tui/src/profiles/catalog-peer.ts";
import { createPrivateProviderFixture } from "../fixtures/private-provider.ts";
import {
  enterNativeWorkspace,
  waitForNativeWorkspace as waitForWorkspace,
} from "../helpers/native-workspace.ts";
import { prepareFullPresentation } from "../../apps/tui/src/presentation/select.ts";

await prepareFullPresentation();

function controlObject(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("private RPC parameters were not an object");
  return value as ControlObject;
}

/** The handler a mounted control owns for `base` right now, called the way a press calls it. */
function captureMounted(
  renderer: ComponentTestRenderer,
  registry: UIActionRegistry,
  base: string,
): () => void | Promise<void> {
  const target = renderer.output.interaction.commandTargets.find(
    (candidate) => baseCommandId(candidate.semanticCommandId) === base,
  );
  assert.ok(target, `${base} has no mounted control`);
  const handler = registry.getHandler(target.semanticCommandId);
  assert.ok(handler, `${base} has no registered handler`);
  return () =>
    handler({
      commandId: target.semanticCommandId,
      actionId: String(target.actionId),
      nodeId: String(target.nodeId),
      inputRoute: "pointer",
      gesture: "activate",
      button: "primary",
    });
}

void test("socket loss disables stale controls and keeps drafts", { timeout: 60_000 }, async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-disconnect-"));
  const workspaceDirectory = join(temporary, "workspace");
  const stateDirectory = join(temporary, "private-state");
  const allowedDirectory = join(workspaceDirectory, "allowed");
  const file = join(allowedDirectory, "notes.txt");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(allowedDirectory, { mode: 0o700 });
  writeFileSync(file, "before\n", { mode: 0o600 });

  const provider = createPrivateProviderFixture();
  try {
    await runPrivateNativeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
      grants: [
        {
          id: "fixture-files",
          directory: "allowed",
          operations: ["read", "edit"],
        },
      ],
      runUi: async (workspace, runtime) => {
        if (!runtime) throw new Error("disconnect test requires an owned runtime");
        const renderer = testRender(borrowRoot(workspace.source), {
          viewport: { columns: 100, rows: 42 },
          actionRegistry: workspace.source.actionRegistry,
          keymap: workspace.keymap,
        });
        const journey = createNativeJourney(renderer);
        await enterNativeWorkspace(workspace, renderer);
        try {
          assert.equal(renderer.native.acknowledgement.accepted, true);
          const profileId = workspace.session.snapshot?.profile.id;
          assert.ok(profileId);
          assert.equal(workspace.session.snapshot?.connection, "connected");

          const composer = renderer.screen.getByRole("textbox", {
            name: "Message input",
          });
          assert.equal(composer.node?.state.disabled, false);
          assert.equal(
            renderer.screen.getByRole("button", { name: "send" }).node?.state.disabled,
            false,
          );
          const lateSubmit = captureMounted(
            renderer,
            workspace.source.actionRegistry,
            "message.submit",
          );
          assert.equal((await renderer.user.clickTarget(composer)).ok, true);
          assert.equal((await renderer.user.text("Keep this unsent message.")).ok, true);
          await renderer.user.idle();
          assert.match(renderer.screen.captureText(), /Keep this unsent message\./u);

          const profileTab = renderer.screen.getByRole("button", {
            name: "Profiles",
          });
          assert.equal((await renderer.user.clickTarget(profileTab)).ok, true);
          await waitForWorkspace(
            workspace,
            renderer,
            () =>
              renderer.screen.getByRole("button", {
                name: "Save ALL profile changes",
              }).node?.state.disabled === false,
            "connected profile editor load",
          );
          const profileName = renderer.screen.getByRole("textbox", {
            name: "New profile name",
          });
          assert.equal((await renderer.user.clickTarget(profileName)).ok, true);
          assert.equal((await renderer.user.text("Create while connected")).ok, true);
          const create = renderer.screen.getByRole("button", {
            name: "Create profile",
          });
          assert.equal(create.node?.state.disabled, false);
          assert.equal((await renderer.user.clickTarget(create)).ok, true);
          await waitForWorkspace(
            workspace,
            renderer,
            () =>
              workspace.session.snapshot?.profile.id !== profileId &&
              renderer.screen.getByRole("button", {
                name: "Save ALL profile changes",
              }).node?.state.disabled === false,
            "connected profile creation and load",
          );
          const selectedProfileId = workspace.session.snapshot?.profile.id;
          assert.ok(selectedProfileId);
          assert.equal(workspace.session.snapshot?.connection, "connected");

          const offlineDraft = renderer.screen.getByRole("textbox", {
            name: "New profile name",
          });
          assert.equal((await renderer.user.clickTarget(offlineDraft)).ok, true);
          assert.equal((await renderer.user.text("Keep this profile draft.")).ok, true);
          await renderer.user.idle();
          assert.match(renderer.screen.captureText(), /Keep this profile draft\./u);
          const profilesBeforeLoss = openPrivateProfileStore({
            stateDirectory,
            workspaceDirectory,
          }).listProfiles();
          const originalFile = readFileSync(file, "utf8");
          assert.equal(provider.requests(), 0);

          const lateActions = [
            "profile.create",
            "profile.save",
            "profile.delete.request",
            "workspace.stop",
          ].map((base) => captureMounted(renderer, workspace.source.actionRegistry, base));
          // Settings hides the top bar and a disconnected palette cannot open, so leave it while connected.
          await journey.showSession();
          await runtime.close();
          await waitForWorkspace(
            workspace,
            renderer,
            () => workspace.session.snapshot?.connection === "disconnected",
            "owned socket loss",
          );
          assert.equal(workspace.session.snapshot?.profile.id, selectedProfileId);
          assert.equal(workspace.session.snapshot?.connection, "disconnected");
          const preservedComposer = renderer.screen.getByRole("textbox", {
            name: "Message input",
          });
          // SYPI-77 disables submission routes, not local draft editing.
          assert.equal(preservedComposer.node?.state.disabled, false);
          assert.match(renderer.screen.captureText(), /Keep this unsent message\./u);
          assert.match(renderer.screen.captureText(), /Disconnected · draft kept/u);
          assert.equal(
            renderer.screen.getByRole("button", { name: "send" }).node?.state.disabled,
            true,
          );
          assert.equal((await renderer.user.clickTarget(preservedComposer)).ok, true);
          assert.equal((await renderer.user.text(" Offline edit.")).ok, true);
          assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
          await renderer.user.idle();
          // The composer wraps the trailing period onto its own row between the box borders.
          assert.match(
            renderer.screen.captureText(),
            /Keep this unsent message\. Offline edit[\s│]*\./u,
          );
          assert.equal(provider.requests(), 0);
          assert.equal(workspace.session.snapshot?.profile.id, selectedProfileId);

          // The loss leaves the Profiles tab reachable; the draft there must stay but be disabled.
          assert.equal(
            (
              await renderer.user.clickTarget(
                renderer.screen.getByRole("button", { name: "Profiles" }),
              )
            ).ok,
            true,
          );
          await renderer.user.idle();
          const offlineCreate = renderer.screen.getByRole("button", {
            name: "Create profile",
          });
          const offlineSave = renderer.screen.getByRole("button", {
            name: "Save ALL profile changes",
          });
          const offlineDelete = renderer.screen.getByRole("button", {
            name: "Delete profile",
          });
          assert.equal(offlineCreate.node?.state.disabled, true);
          assert.equal(offlineSave.node?.state.disabled, true);
          assert.equal(offlineDelete.node?.state.disabled, true);
          assert.equal(
            renderer.screen.getByRole("textbox", { name: "New profile name" }).node?.state.disabled,
            true,
          );
          assert.match(renderer.screen.captureText(), /Keep this profile draft\./u);

          // A disabled control registers no handler, so a late caller holds the one it captured
          // while the control was live; the owner must refuse it after the loss.
          for (const late of [...lateActions, lateSubmit])
            await dispatchRefused(late, () => [
              openPrivateProfileStore({ stateDirectory, workspaceDirectory }).listProfiles(),
              readFileSync(file, "utf8"),
              provider.requests(),
            ]);

          const profilesAfterLoss = openPrivateProfileStore({
            stateDirectory,
            workspaceDirectory,
          }).listProfiles();
          assert.deepEqual(profilesAfterLoss, profilesBeforeLoss);
          assert.equal(readFileSync(file, "utf8"), originalFile);
          assert.equal(provider.requests(), 0);
        } finally {
          renderer.dispose();
        }
      },
    });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

/** `decide` presses both consent buttons before the socket drops; otherwise none is pressed. */
async function runTargetedControls(decide: boolean): Promise<void> {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-disconnect-"));
  try {
    const controlDirectory = join(temporary, "targeted-controls");
    const controlWorkspaceDirectory = join(controlDirectory, "workspace");
    const controlStateDirectory = join(controlDirectory, "private-state");
    mkdirSync(controlDirectory, { mode: 0o700 });
    mkdirSync(controlWorkspaceDirectory, { mode: 0o700 });
    mkdirSync(controlStateDirectory, { mode: 0o700 });

    const controlSchemas: SectionSchemas = {
      authReferences: { kind: "object", fields: {} },
      appearance: {
        kind: "object",
        fields: { theme: { kind: "string", required: true } },
      },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    };
    const controlBuiltin = {
      revision: "builtin-1",
      sections: {
        authReferences: {},
        appearance: { theme: "light" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    } satisfies ResolutionInput["builtin"];
    const controlProfile: ProfileEntry = {
      status: "available",
      definition: {
        id: "profile-work",
        displayName: "Work",
        revision: "work-1",
        sections: { appearance: { local: { theme: "light" } } },
      },
    };
    const controlCatalog = new ProfileDraftCatalog({
      profiles: new Map([["profile-work", controlProfile]]),
      schemas: controlSchemas,
      builtin: controlBuiltin,
      bindings: { credential: new Set(), model: new Set() },
    });
    const controlIdentity: EventHistoryIdentity = {
      runtimeId: "runtime-controls",
      historyId: "history-controls",
      sessionId: "profile-work",
    };
    const controlExecution: ExecutionIdentity = {
      profileId: "profile-work",
      runId: "run-controls",
      generation: "generation-controls",
      configRevision: "revision-controls",
    };
    const readySubmissionId = "ready-controls";
    const controlSnapshotFrame = new TextEncoder().encode(
      `${JSON.stringify({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity: controlIdentity,
        cursor: "0",
        state: {
          submissions: [
            {
              clientId: "private-user",
              submissionId: readySubmissionId,
              disposition: "started",
              execution: controlExecution,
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
    const controlProjection = replayEventProjection(controlSnapshotFrame, []);
    assert.equal(controlProjection.status, "applied");
    if (controlProjection.status !== "applied")
      throw new Error("target-control snapshot was rejected");
    const controlApproval = {
      approvalId: "approval-controls",
      approvalBinding: "binding-controls",
      operation: "edit",
      principal: {
        kind: "model",
        provider: "responses",
        model: "private-fixture-model",
      },
      grantId: "grant-controls",
      path: "allowed/notes.txt",
      resourcePath: "allowed/notes.txt",
      expectedRevision: "sha256:before",
      replacementDigest: "sha256:replacement",
      replacement: "after\n",
      execution: controlExecution,
    } satisfies PrivateRuntimeApproval;
    const controlStop = {
      identity: controlIdentity,
      submissionId: readySubmissionId,
      execution: controlExecution,
      status: "active" as const,
    };

    let workspaceConnectionId: string | undefined;
    let triggerConnectionId: string | undefined;
    let workspaceSendFrame: ((frame: Uint8Array) => boolean) | undefined;
    const workspaceMethods: string[] = [];
    const effects: string[] = [];
    const postLossRequests: string[] = [];
    const streamedText = "Live response text before completion.";
    const completedText = "Completed reply survives private socket loss.";
    let releaseArm!: () => void;
    const armGate = new Promise<void>((resolve) => {
      releaseArm = resolve;
    });
    let startArm!: () => void;
    const armStarted = new Promise<void>((resolve) => {
      startArm = resolve;
    });
    let markWorkspaceSettled!: () => void;
    const workspaceSettled = new Promise<void>((resolve) => {
      markWorkspaceSettled = resolve;
    });
    let markTriggerSettled!: () => void;
    const triggerSettled = new Promise<void>((resolve) => {
      markTriggerSettled = resolve;
    });
    let controlService: Awaited<ReturnType<typeof startPrivateLocalService>> | undefined;
    let rawWorkspaceConnection: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
    let triggerConnection: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
    let disconnectWorkspace: (() => void) | undefined;
    let unsubscribeFrames: (() => void) | undefined;
    let workspace: PrivateNativeWorkspace | undefined;
    let renderer: ReturnType<typeof testRender> | undefined;
    const replayable = new Set([
      "consent.file",
      "approval.approve",
      "approval.deny",
      "workspace.stop",
      "message.submit",
    ]);
    const replays: {
      commandId: string;
      handler: UIActionHandler;
      context: UIActionContext;
    }[] = [];
    let armRequest: Promise<Uint8Array> | undefined;
    let dropRequest: Promise<Uint8Array> | undefined;
    let workspaceSubmit: Promise<void> | undefined;
    let disconnected = false;
    try {
      controlService = await startPrivateLocalService({
        stateDirectory: controlStateDirectory,
        workspaceDirectory: controlWorkspaceDirectory,
        onConnectionSettled: (connectionId) => {
          if (connectionId === workspaceConnectionId) markWorkspaceSettled();
          if (connectionId === triggerConnectionId) markTriggerSettled();
        },
        dispatch: async (frame, principal, sendFrame, connectionId) => {
          const call = parseRpcEnvelope(frame);
          if (principal !== "user" || call.kind !== "request")
            throw new Error("target-control fixture received a non-user request");
          if (call.method === "client.session.submit") {
            if (workspaceConnectionId && workspaceConnectionId !== connectionId)
              throw new Error("workspace submission changed its server-owned connection");
            workspaceConnectionId = connectionId;
            workspaceMethods.push(call.method);
            const params = controlObject(call.params);
            const submissionId = params["sequenceId"];
            if (typeof submissionId !== "string")
              throw new Error("workspace submission omitted its identity");
            if (
              !sendFrame(
                encodeRpcNotification("runtime.session.progress", {
                  identity: controlIdentity,
                  execution: controlExecution,
                  submissionId,
                  profileId: controlIdentity.sessionId,
                  text: streamedText,
                }),
              )
            )
              throw new Error("workspace stream notification was not delivered");
            if (
              !sendFrame(
                encodeRpcNotification("runtime.session.terminal", {
                  submissionId,
                  identity: { ...controlIdentity },
                  execution: { ...controlExecution },
                  status: "completed",
                  text: completedText,
                  snapshot: {},
                }),
              )
            )
              throw new Error("workspace completion notification was not delivered");
            if (
              !sendFrame(
                encodeRpcNotification("runtime.approval.pending", {
                  ...controlApproval,
                  execution: { ...controlExecution },
                }),
              )
            )
              throw new Error("pending approval notification was not delivered");
            return encodeRpcResponse(call.id, {
              result: { status: "admitted" },
            });
          }
          if (call.method === "client.approval.offers.get") {
            if (connectionId !== workspaceConnectionId)
              throw new Error("consent offers did not use the workspace-owned connection");
            workspaceMethods.push(call.method);
            return encodeRpcResponse(call.id, {
              result: {
                approvalId: controlApproval.approvalId,
                profileId: controlExecution.profileId,
                workspaceId: controlWorkspaceDirectory,
                incarnation: "disconnect-controls",
                epoch: 0,
                revision: "offers-1",
                defaultOfferId: "edit",
                persistentUnavailableReason: null,
                offers: [
                  {
                    id: "edit",
                    selector: {
                      family: "file",
                      operations: ["edit"],
                      resource: { kind: "exact", path: controlApproval.path },
                    },
                    scope: {
                      kind: "workspace",
                      workspaceId: controlWorkspaceDirectory,
                    },
                    highRisk: false,
                    risk: "Edits replace workspace file contents.",
                  },
                ],
              },
            });
          }
          if (call.method === "test.arm-workspace-drop") {
            if (connectionId !== workspaceConnectionId)
              throw new Error("fault arm did not use the workspace-owned connection");
            workspaceMethods.push(call.method);
            workspaceSendFrame = sendFrame;
            startArm();
            await armGate;
            return encodeRpcResponse(call.id, {
              result: { status: "armed" },
            });
          }
          if (call.method === "client.approval.decide") {
            if (connectionId !== workspaceConnectionId)
              throw new Error("approval did not use the workspace-owned connection");
            workspaceMethods.push(call.method);
            effects.push("approval");
            return encodeRpcResponse(call.id, {
              result: { status: "approved" },
            });
          }
          if (call.method === "client.session.stop") {
            if (connectionId !== workspaceConnectionId)
              throw new Error("Stop did not use the workspace-owned connection");
            workspaceMethods.push(call.method);
            effects.push("stop");
            const params = controlObject(call.params);
            return encodeRpcResponse(call.id, {
              result: {
                status: "pending",
                identity: params["identity"],
                submissionId: params["submissionId"],
                execution: params["execution"],
              },
            });
          }
          if (call.method === "test.drop-workspace") {
            triggerConnectionId = connectionId;
            const sendToWorkspace = workspaceSendFrame;
            if (
              !workspaceConnectionId ||
              connectionId === workspaceConnectionId ||
              !sendToWorkspace
            )
              throw new Error("selected workspace connection was not armed");
            if (
              sendToWorkspace(
                encodeRpcResponse(call.id, {
                  result: { invalidServerMessage: true },
                }),
              )
            )
              throw new Error("workspace fault frame did not close its owned socket");
            releaseArm();
            await workspaceSettled;
            return encodeRpcResponse(call.id, {
              result: { status: "dropped" },
            });
          }
          return encodeRpcResponse(call.id, {
            error: { code: -32601, message: "method not found" },
          });
        },
      });
      const workspaceTransport = await connectPrivateLocalService({
        socketPath: controlService.socketPath,
        credentialPath: controlService.credentialPaths.user,
      });
      rawWorkspaceConnection = workspaceTransport;
      const observedConnection: PrivateLocalConnection = {
        sendFrame(frame) {
          const call = parseRpcEnvelope(frame);
          if (disconnected && call.kind === "request") postLossRequests.push(call.method);
          return workspaceTransport.sendFrame(frame);
        },
        onFrame: (listener) => workspaceTransport.onFrame(listener),
        onDisconnect: (listener) => workspaceTransport.onDisconnect?.(listener) ?? (() => {}),
        close: () => workspaceTransport.close(),
      };
      triggerConnection = await connectPrivateLocalService({
        socketPath: controlService.socketPath,
        credentialPath: controlService.credentialPaths.user,
      });
      workspace = createClientWorkspace({
        initialSnapshotFrame: controlSnapshotFrame,
        initialSnapshot: {
          connection: "connected",
          selectionRevision: "disconnect-controls-selection",
          profile: { id: "profile-work", label: "Work" },
          projection: controlProjection.projection,
          transcript: [],
        },
        profilePeer: createProfileEditorPeer(controlCatalog, "disconnect-controls"),
        requestResync: (reason) => {
          throw new Error(`unexpected target-control resync: ${reason}`);
        },
        sendFrame(frame) {
          const request = parseRpcEnvelope(frame);
          if (request.kind !== "request" || request.method !== "client.session.submit")
            return Promise.reject(new Error("target-control composer sent an unexpected request"));
          const response = observedConnection.sendFrame(frame).then((responseFrame) => {
            const reply = parseRpcEnvelope(responseFrame);
            if (reply.kind !== "response" || "error" in reply)
              throw new Error("target-control submission was not acknowledged");
            if (
              !reply.result ||
              typeof reply.result !== "object" ||
              Array.isArray(reply.result) ||
              Reflect.get(reply.result, "status") !== "admitted"
            )
              throw new Error("target-control submission returned an invalid outcome");
            return undefined;
          });
          workspaceSubmit = response;
          return response;
        },
        approvalPeer: createRemoteProfilePeer(observedConnection),
        initialStopTarget: controlStop,
      });
      unsubscribeFrames = observedConnection.onFrame((frame) =>
        workspace?.receiveNotification(frame),
      );
      const onDisconnect = observedConnection.onDisconnect;
      if (!onDisconnect) throw new Error("target-control client omitted its disconnect signal");
      disconnectWorkspace = onDisconnect(() => {
        disconnected = true;
        workspace?.disconnect();
      });
      renderer = renderNodeSpied(
        createElement(workspace.Frame),
        { viewport: { columns: 100, rows: 42 }, actions: workspace.actions },
        (commandId, handler) => {
          const base = baseCommandId(commandId) ?? commandId;
          if (!replayable.has(base.split(":")[0] ?? base)) return handler;
          replays.push({
            commandId,
            handler,
            context: keyboardContext(commandId),
          });
          return (context) => {
            replays.push({ commandId, handler, context });
            return handler(context);
          };
        },
      ).renderer;
      assert.equal(renderer.native.acknowledgement.accepted, true);
      assert.equal(workspace.session.snapshot?.connection, "connected");
      await renderer.user.idle();

      const sessionTab = renderer.screen.getByRole("button", {
        name: "Session",
      });
      assert.equal((await renderer.user.clickTarget(sessionTab)).ok, true);
      const composer = renderer.screen.getByRole("textbox", {
        name: "Message input",
      });
      assert.equal((await renderer.user.clickTarget(composer)).ok, true);
      assert.equal((await renderer.user.text("Request one controlled stream.")).ok, true);
      const send = renderer.screen.getByRole("button", { name: "send" });
      assert.equal(send.node?.state.disabled, false);
      const sent = await renderer.user.clickTarget(send);
      assert.equal(sent.ok, true);
      if (!sent.ok) throw new Error("controlled send interaction failed");
      assert.equal(sent.value.pointer?.activated, true, renderer.screen.captureText());
      assert.ok(
        workspaceSubmit,
        `send ${sent.value.command?.commandId}: ${renderer.screen.captureText()}`,
      );
      await workspaceSubmit;
      await waitForWorkspace(
        workspace,
        renderer,
        () =>
          workspace?.session.snapshot?.transcript.some(
            (entry) => entry.content === completedText && entry.status === "completed",
          ) ?? false,
        "private transport progress notification",
      );
      assert.ok(
        workspace.session.snapshot?.transcript.some(
          (entry) => entry.content === completedText && entry.status === "completed",
        ),
      );
      await waitForWorkspace(
        workspace,
        renderer,
        () => renderer?.screen.captureText().includes("Allow Once") ?? false,
        "runtime consent offers",
      );
      assert.equal(
        renderer.screen.getByRole("button", {
          name: "Allow Once — this operation only",
        }).node?.state.disabled,
        false,
      );
      assert.equal(
        renderer.screen.getByRole("button", { name: "Deny" }).node?.state.disabled,
        false,
      );
      assert.equal(
        renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
        false,
      );

      const sessionAfterReply = renderer.screen.getByRole("button", {
        name: "Session",
      });
      assert.equal((await renderer.user.clickTarget(sessionAfterReply)).ok, true);
      await renderer.user.idle();
      assert.match(
        renderer.screen.captureText(),
        /Completed reply survives private[^\n]*\n[^\n]*socket loss\./u,
      );
      const composerAfterReply = renderer.screen.getByRole("textbox", {
        name: "Message input",
      });
      assert.equal((await renderer.user.clickTarget(composerAfterReply)).ok, true);
      assert.equal((await renderer.user.text("Keep this draft after socket loss.")).ok, true);
      const approvalTab = renderer.screen.getByRole("button", {
        name: "Approvals",
      });
      assert.equal((await renderer.user.clickTarget(approvalTab)).ok, true);
      assert.equal(
        renderer.screen.getByRole("button", {
          name: "Allow Once — this operation only",
        }).node?.state.disabled,
        false,
      );
      assert.equal(
        renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
        false,
      );
      if (decide) {
        for (const name of ["Allow Once — this operation only", "Deny"]) {
          assert.equal(
            (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
            true,
          );
        }
      }
      assert.equal(
        replays.filter(
          (replay) =>
            replay.commandId.startsWith("consent.file:") && replay.context.inputRoute === "pointer",
        ).length,
        decide ? 1 : 0,
      );

      armRequest = observedConnection.sendFrame(
        encodeRpcRequest("test.arm-workspace-drop", "arm-workspace", {}),
      );
      const armRejected = assert.rejects(armRequest, /private runtime connection closed/u);
      await armStarted;
      if (!triggerConnection) throw new Error("target-control trigger peer is unavailable");
      dropRequest = triggerConnection.sendFrame(
        encodeRpcRequest("test.drop-workspace", "drop-workspace", {}),
      );
      assert.match(new TextDecoder().decode(await dropRequest), /dropped/u);
      await armRejected;
      await waitForWorkspace(
        workspace,
        renderer,
        () => workspace?.session.snapshot?.connection === "disconnected",
        "target-bearing private socket loss",
      );
      assert.equal(disconnected, true);
      assert.equal(workspace.session.snapshot?.profile.id, "profile-work");
      assert.ok(
        workspace.session.snapshot?.transcript.some(
          (entry) => entry.content === completedText && entry.status === "completed",
        ),
      );
      const lossStatus = decide
        ? "Connection lost · approval outcome unknown"
        : "Disconnected · approval unavailable";
      assert.match(renderer.screen.captureText(), new RegExp(lossStatus, "u"));
      assert.doesNotMatch(
        renderer.screen.captureText(),
        decide ? /Disconnected · approval unavailable/u : /approval outcome unknown/u,
      );
      assert.doesNotMatch(renderer.screen.captureText(), /Runtime accepted this approval/u);
      assert.doesNotMatch(renderer.screen.captureText(), /Stop pending/u);
      assert.equal(
        renderer.screen.getByRole("button", {
          name: "Allow Once — this operation only",
        }).node?.state.disabled,
        true,
      );
      assert.equal(
        renderer.screen.getByRole("button", { name: "Deny" }).node?.state.disabled,
        true,
      );
      assert.equal(
        renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
        true,
      );

      const methodsBeforeStaleActions = [...workspaceMethods];
      const effectsBeforeStaleActions = [...effects];
      for (const { handler, context } of replays)
        await dispatchRefused(
          () => handler(context),
          () => [workspaceMethods, postLossRequests, effects],
        );
      assert.deepEqual(workspaceMethods, methodsBeforeStaleActions);
      assert.deepEqual(postLossRequests, []);
      // The decision pressed while connected reached the runtime; nothing after the loss may.
      assert.deepEqual(effectsBeforeStaleActions, decide ? ["approval"] : []);
      assert.deepEqual(effects, effectsBeforeStaleActions);

      const disconnectedSessionTab = renderer.screen.getByRole("button", {
        name: "Session",
      });
      assert.equal((await renderer.user.clickTarget(disconnectedSessionTab)).ok, true);
      await renderer.user.idle();
      assert.match(
        renderer.screen.captureText(),
        /Completed reply survives private[^\n]*\n[^\n]*socket loss\./u,
      );
      assert.match(renderer.screen.captureText(), /Keep this draft after socket loss\./u);
      assert.equal(
        renderer.screen.getByRole("button", { name: "send" }).node?.state.disabled,
        true,
      );
    } finally {
      releaseArm();
      unsubscribeFrames?.();
      disconnectWorkspace?.();
      if (renderer) renderer.dispose();
      workspace?.dispose();
      await rawWorkspaceConnection?.close().catch(() => undefined);
      await Promise.allSettled(
        [armRequest, dropRequest].filter(
          (request): request is Promise<Uint8Array> => request !== undefined,
        ),
      );
      if (workspaceConnectionId) await workspaceSettled;
      if (triggerConnection) await triggerConnection.close().catch(() => undefined);
      if (triggerConnectionId) await triggerSettled;
      await controlService?.close();
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

void test(
  "socket loss with a consent decision in flight reports an unknown outcome",
  { timeout: 60_000 },
  () => runTargetedControls(true),
);

void test(
  "socket loss with no consent decision reports approval unavailable",
  { timeout: 60_000 },
  () => runTargetedControls(false),
);

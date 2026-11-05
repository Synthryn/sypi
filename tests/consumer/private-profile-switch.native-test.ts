import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { testRender } from "@sytui/testing";
import type { EventHistoryIdentity } from "../../packages/protocol/src/event-contract.ts";
import type { ExecutionIdentity } from "../../packages/protocol/src/handshake-contract.ts";
import { parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { openSessionViewStore } from "../../packages/runtime/src/storage/session-views.ts";
import {
  runPrivateNativeApplication,
  type PrivateNativeWorkspace,
} from "../../apps/tui/src/main.tsx";
import { createNativeJourney } from "../helpers/native-journey.ts";
import { createPrivateProviderFixture } from "../fixtures/private-provider.ts";
import { borrowRoot } from "../helpers/react-view.ts";
import { enterNativeWorkspace, waitForNativeWorkspace } from "../helpers/native-workspace.ts";

function deferred(): { readonly promise: Promise<void>; resolve(): void } {
  let resolvePromise!: () => void;
  const promise = new Promise<void>((resolve) => (resolvePromise = resolve));
  return { promise, resolve: () => resolvePromise() };
}

async function click(
  renderer: ReturnType<typeof testRender>,
  role: "button",
  name: string,
): Promise<void> {
  const clicked = await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }));
  if (!clicked.ok) throw new Error(`${clicked.error.code}: native click failed for ${name}`);
  assert.equal(clicked.value.handled, true, `native click for ${name} was not handled`);
  const idle = await renderer.user.idle();
  assert.equal(idle.ok, true, `native renderer did not become idle after ${name}`);
}

/** The palette opens Settings at Appearance; the profile editor is its Profiles section. */
async function openProfiles(
  workspace: PrivateNativeWorkspace,
  renderer: ReturnType<typeof testRender>,
): Promise<void> {
  const journey = createNativeJourney(renderer);
  await journey.searchCommands("Profiles");
  await journey.click("listitem", "Profiles");
  // The top bar's Settings button is also named Profiles, so take the nav item below it.
  const navItem = () =>
    renderer.accessibility.nodes
      .filter((node) => node.role === "button" && node.name === "Profiles")
      .toSorted((a, b) => (b.bounds?.row ?? 0) - (a.bounds?.row ?? 0))[0];
  await waitForNativeWorkspace(
    workspace,
    renderer,
    () => navItem()?.state.disabled === false,
    "settings Profiles section enabled",
  );
  const nav = navItem();
  assert.ok(nav, "Settings nav has a Profiles section");
  const clicked = await renderer.user.clickTarget({
    nodeId: nav.id,
    role: nav.role,
    name: nav.name,
    text: nav.name,
    node: nav,
  });
  assert.ok(clicked.ok);
  await renderer.user.idle();
}

async function waitForSourceRenderedText(
  workspace: PrivateNativeWorkspace,
  renderer: ReturnType<typeof testRender>,
  text: string,
  testSignal: AbortSignal,
  cleanupSignal: AbortSignal,
): Promise<void> {
  if (renderer.screen.captureText().includes(text)) return;
  await new Promise<void>((resolve, reject) => {
    let unsubscribe: (() => void) | undefined;
    let checking = false;
    let settled = false;
    function cleanup(): void {
      unsubscribe?.();
      testSignal.removeEventListener("abort", cancel);
      cleanupSignal.removeEventListener("abort", cancel);
    }
    function finish(error?: Error): void {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    }
    function cancel(): void {
      finish(new Error("native progress render wait cancelled"));
    }
    const check = (): void => {
      if (settled || checking) return;
      checking = true;
      void renderer.user.idle().then(
        (idle) => {
          checking = false;
          if (!idle.ok) finish(new Error(idle.error.received.join(", ")));
          else if (renderer.screen.captureText().includes(text)) finish();
          return null;
        },
        (cause: unknown) => {
          checking = false;
          finish(cause instanceof Error ? cause : new Error(String(cause)));
        },
      );
    };
    if (testSignal.aborted || cleanupSignal.aborted) {
      cancel();
      return;
    }
    testSignal.addEventListener("abort", cancel, { once: true });
    cleanupSignal.addEventListener("abort", cancel, { once: true });
    unsubscribe = workspace.source.subscribe(check);
    check();
  });
}

async function createProfile(
  workspace: PrivateNativeWorkspace,
  renderer: ReturnType<typeof testRender>,
  displayName: string,
): Promise<void> {
  await openProfiles(workspace, renderer);
  await waitForNativeWorkspace(
    workspace,
    renderer,
    () =>
      renderer.screen.queryByRole("textbox", { name: "New profile name" })?.node?.state.disabled ===
        false && !/Updating whole profile draft/u.test(renderer.screen.captureText()),
    "whole-profile editor opening before native input targeting",
  );
  const input = renderer.screen.getByRole("textbox", { name: "New profile name" });
  const focused = await renderer.user.clickTarget(input);
  if (!focused.ok) throw new Error(`${focused.error.code}: profile input focus failed`);
  assert.equal(focused.value.handled, true);
  assert.equal(focused.value.targetId?.toString(), input.nodeId);
  assert.ok(input.nodeId);
  renderer.screen.assertFocus(input.nodeId);
  const typed = await renderer.user.text(displayName);
  if (!typed.ok) throw new Error(`${typed.error.code}: profile name input failed`);
  await renderer.user.idle();
  const createTarget = renderer.screen.getByRole("button", { name: "Create profile" });
  const create = await renderer.user.clickTarget(createTarget);
  if (!create.ok) throw new Error(`${create.error.code}: profile creation interaction failed`);
  assert.equal(create.value.handled, true);
  await waitForNativeWorkspace(
    workspace,
    renderer,
    () => renderer.screen.captureText().includes(`Profile: ${displayName} ID: `),
    `creation of profile ${displayName}`,
  );
  await renderer.user.idle();
  assert.ok(renderer.screen.captureText().includes(`Profile: ${displayName} ID: `));
}

async function selectProfile(
  workspace: PrivateNativeWorkspace,
  renderer: ReturnType<typeof testRender>,
  profile: { readonly id: string; readonly label: string },
  currentProfileId: () => string | undefined,
): Promise<void> {
  await waitForNativeWorkspace(
    workspace,
    renderer,
    () =>
      renderer.screen.queryByRole("button", { name: "Saved profiles" })?.node?.state.disabled ===
        false && !/Updating whole profile draft/u.test(renderer.screen.captureText()),
    "profile draft ready before selecting a saved profile",
  );
  await click(renderer, "button", "Saved profiles");
  const option = renderer.screen.getByRole("option", { name: profile.label });
  const selected = await renderer.user.clickTarget(option);
  if (!selected.ok) throw new Error(`${selected.error.code}: profile option click failed`);
  assert.equal(selected.value.handled, true);
  const commandId = selected.value.command?.commandId;
  if (!commandId?.startsWith("profile.select."))
    throw new Error("profile option did not dispatch selection");
  await waitForNativeWorkspace(
    workspace,
    renderer,
    () => currentProfileId() === profile.id,
    `selection of profile ${profile.id}`,
  );
  const idle = await renderer.user.idle();
  assert.equal(idle.ok, true, "native renderer did not settle after profile selection");
  assert.equal(currentProfileId(), profile.id);
  assert.ok(renderer.screen.captureText().includes(`Profile: ${profile.label} ID: ${profile.id}`));
}

function activeSubmission(
  workspace: PrivateNativeWorkspace,
  excluded: ReadonlySet<string>,
): { readonly submissionId: string; readonly execution: ExecutionIdentity } {
  const active = workspace.session.snapshot?.projection.submissions.find(
    (submission) => !excluded.has(submission.submissionId) && submission.terminal === null,
  );
  if (!active || !active.execution)
    throw new Error("admitted work did not retain an active execution identity");
  return { submissionId: active.submissionId, execution: active.execution };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function identityMetadata(value: unknown): EventHistoryIdentity | undefined {
  if (
    !record(value) ||
    typeof value["runtimeId"] !== "string" ||
    typeof value["historyId"] !== "string" ||
    typeof value["sessionId"] !== "string"
  )
    return undefined;
  return {
    runtimeId: value["runtimeId"],
    historyId: value["historyId"],
    sessionId: value["sessionId"],
  };
}

function executionMetadata(value: unknown): ExecutionIdentity | undefined {
  if (
    !record(value) ||
    typeof value["profileId"] !== "string" ||
    typeof value["runId"] !== "string" ||
    typeof value["generation"] !== "string" ||
    typeof value["configRevision"] !== "string"
  )
    return undefined;
  return {
    profileId: value["profileId"],
    runId: value["runId"],
    generation: value["generation"],
    configRevision: value["configRevision"],
  };
}

function sameExecutionIdentity(left: ExecutionIdentity, right: ExecutionIdentity): boolean {
  return (
    left.profileId === right.profileId &&
    left.runId === right.runId &&
    left.generation === right.generation &&
    left.configRevision === right.configRevision
  );
}

// Native navigation and the final Stop round trip share the bounded host deadline.
void test("selected profiles keep original work controls", { timeout: 160_000 }, async (t) => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-switch-native-"));
  const workspaceDirectory = join(temporary, "workspace");
  const stateDirectory = join(temporary, "private-state");
  const allowedDirectory = join(workspaceDirectory, "allowed");
  const file = join(allowedDirectory, "notes.txt");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(allowedDirectory, { mode: 0o700 });
  writeFileSync(file, "before\n", { mode: 0o600 });

  const provider = createPrivateProviderFixture({ holdFirstResponse: true });
  const secondRequestStarted = deferred();
  const releaseFirstResponseDelivery = deferred();
  const releaseSecondRequest = deferred();
  const finalRequestStarted = deferred();
  const finalRequestAborted = deferred();
  const instrumentedProvider = {
    ...provider,
    fetcher: (async (input, init) => {
      const requestNumber = provider.requests() + 1;
      const response = await provider.fetcher(input, init);
      if (requestNumber === 1) {
        await releaseFirstResponseDelivery.promise;
        return response;
      }
      if (requestNumber === 2) {
        secondRequestStarted.resolve();
        await releaseSecondRequest.promise;
        return response;
      }
      if (requestNumber !== 3) return response;
      if (!init?.signal) throw new Error("held final request omitted its abort signal");
      finalRequestHeld = true;
      finalRequestStarted.resolve();
      return await new Promise<Response>((_resolve, reject) => {
        const onAbort = (): void => {
          finalRequestAbortedObserved = true;
          finalRequestAborted.resolve();
          reject(new DOMException("held final request stopped", "AbortError"));
        };
        if (init.signal?.aborted) onAbort();
        else init.signal?.addEventListener("abort", onAbort, { once: true });
      });
    }) satisfies typeof fetch,
  };

  let profileA: { readonly id: string; readonly label: string } | undefined;
  let historyA: EventHistoryIdentity | undefined;
  let submissionA = "";
  let observerConnection: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
  let observerPeer: ReturnType<typeof createRemoteProfilePeer> | undefined;
  let finalRequestHeld = false;
  let finalRequestAbortedObserved = false;
  try {
    let releasedFirstResponse = false;
    await runPrivateNativeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: instrumentedProvider,
      grants: [{ id: "fixture-files", directory: "allowed", operations: ["read", "edit"] }],
      runUi: async (workspace, runtime) => {
        if (!runtime) throw new Error("profile-switch consumer requires a private runtime");
        let previousIds = new Set<string>();
        let admittedExecutionA: ExecutionIdentity | undefined;
        const firstAProgress = deferred();
        const readPresented = deferred();
        const approvalPresented = deferred();
        const terminalPresented = deferred();
        const progressNotifications: Record<string, unknown>[] = [];
        const controlConnection = await connectPrivateLocalService({
          socketPath: runtime.socketPath,
          credentialPath: runtime.credentialPaths.user,
        });
        observerConnection = controlConnection;
        let pendingApprovalEvent:
          | {
              readonly approvalId: string | undefined;
              readonly execution: ExecutionIdentity | undefined;
              readonly path: string | undefined;
              readonly resourcePath: string | undefined;
            }
          | undefined;
        const checkPendingApproval = (): void => {
          if (
            pendingApprovalEvent?.execution &&
            admittedExecutionA &&
            sameExecutionIdentity(pendingApprovalEvent.execution, admittedExecutionA)
          ) {
            const pending = workspace.getPendingApproval();
            if (
              pending &&
              pending.approvalId === pendingApprovalEvent.approvalId &&
              sameExecutionIdentity(pending.execution, admittedExecutionA) &&
              pending.path === pendingApprovalEvent.path &&
              pending.resourcePath === pendingApprovalEvent.resourcePath
            ) {
              if (pending.operation === "read") readPresented.resolve();
              else approvalPresented.resolve();
            }
          }
        };
        // Observe the transport and the presented source, not a copied onboarding workspace method.
        const offPresentation = workspace.source.subscribe(checkPendingApproval);
        const offNotifications = controlConnection.onFrame((frame) => {
          let progressEvent:
            | {
                readonly identity: EventHistoryIdentity | undefined;
                readonly profileId: unknown;
                readonly submissionId: unknown;
                readonly execution: ExecutionIdentity | undefined;
                readonly isReadProgress: boolean;
              }
            | undefined;
          let terminalEvent:
            | {
                readonly identity: EventHistoryIdentity | undefined;
                readonly submissionId: string | undefined;
                readonly execution: ExecutionIdentity | undefined;
                readonly status: unknown;
              }
            | undefined;
          try {
            const envelope = parseRpcEnvelope(frame);
            if (envelope.kind === "notification" && record(envelope.params)) {
              const params = envelope.params;
              if (envelope.method === "runtime.session.progress") {
                const notification = {
                  method: envelope.method,
                  identity: identityMetadata(params["identity"]),
                  profileId: params["profileId"],
                  submissionId: params["submissionId"],
                  execution: executionMetadata(params["execution"]),
                  isReadProgress: params["text"] === "Inspecting the approved workspace file.",
                };
                progressNotifications.push(notification);
                progressEvent = notification;
                if (progressNotifications.length > 6) progressNotifications.shift();
              } else if (envelope.method === "runtime.approval.pending") {
                pendingApprovalEvent = {
                  approvalId:
                    typeof params["approvalId"] === "string" ? params["approvalId"] : undefined,
                  execution: executionMetadata(params["execution"]),
                  path: typeof params["path"] === "string" ? params["path"] : undefined,
                  resourcePath:
                    typeof params["resourcePath"] === "string" ? params["resourcePath"] : undefined,
                };
              } else if (envelope.method === "runtime.session.terminal") {
                terminalEvent = {
                  identity: identityMetadata(params["identity"]),
                  submissionId:
                    typeof params["submissionId"] === "string" ? params["submissionId"] : undefined,
                  execution: executionMetadata(params["execution"]),
                  status: params["status"],
                };
              }
            }
          } catch {
            // Invalid transport frames cannot satisfy the observation.
          }
          checkPendingApproval();
          if (
            progressEvent?.["isReadProgress"] === true &&
            progressEvent["submissionId"] === submissionA &&
            progressEvent["identity"]?.runtimeId === historyA?.runtimeId &&
            progressEvent["identity"]?.historyId === historyA?.historyId &&
            progressEvent["identity"]?.sessionId === historyA?.sessionId &&
            admittedExecutionA &&
            progressEvent["execution"] !== undefined &&
            sameExecutionIdentity(progressEvent["execution"], admittedExecutionA)
          ) {
            firstAProgress.resolve();
          }
          if (
            terminalEvent?.status === "stopped" &&
            terminalEvent.submissionId === submissionA &&
            terminalEvent.identity?.runtimeId === historyA?.runtimeId &&
            terminalEvent.identity?.historyId === historyA?.historyId &&
            terminalEvent.identity?.sessionId === historyA?.sessionId &&
            terminalEvent.execution &&
            admittedExecutionA &&
            sameExecutionIdentity(terminalEvent.execution, admittedExecutionA)
          ) {
            terminalPresented.resolve();
          }
        });
        const currentObserverPeer = createRemoteProfilePeer(controlConnection);
        observerPeer = currentObserverPeer;
        const renderer = testRender(borrowRoot(workspace.source), {
          viewport: { columns: 150, rows: 48 },
          actionRegistry: workspace.source.actionRegistry,
          keymap: workspace.keymap,
        });
        await enterNativeWorkspace(workspace, renderer);
        const renderWaitCleanup = new AbortController();
        let stoppedByUi = false;
        try {
          assert.equal(renderer.native.acknowledgement.accepted, true);
          const initial = workspace.session.snapshot;
          assert.ok(initial);
          const originalProfile = initial.profile;
          profileA = originalProfile;
          historyA = initial.projection.identity;

          await createProfile(workspace, renderer, "Profile B");
          const newProfile = workspace.session.snapshot?.profile;
          if (!newProfile) throw new Error("created profile B was not selected");
          assert.notEqual(newProfile.id, originalProfile.id);
          await selectProfile(
            workspace,
            renderer,
            originalProfile,
            () => workspace.session.snapshot?.profile.id,
          );
          await click(renderer, "button", "Session");

          const composer = renderer.screen.getByRole("textbox", { name: "Message input" });
          const focused = await renderer.user.clickTarget(composer);
          if (!focused.ok) throw new Error(`${focused.error.code}: composer focus failed`);
          const typed = await renderer.user.text("Update the approved workspace file.");
          if (!typed.ok) throw new Error(`${typed.error.code}: A submission input failed`);
          previousIds = new Set(
            workspace.session.snapshot?.projection.submissions.map(
              (submission) => submission.submissionId,
            ) ?? [],
          );
          const sent = await renderer.user.clickTarget(
            renderer.screen.getByRole("button", { name: "send" }),
          );
          if (!sent.ok) throw new Error(`${sent.error.code}: A submission click failed`);
          assert.equal(sent.value.handled, true);

          await provider.firstRequestStarted;
          t.diagnostic("original provider request started");
          // Event delivery can precede the shell's snapshot publication.
          await new Promise<void>((resolve, reject) => {
            let unsubscribe: (() => void) | undefined;
            const cancel = () => {
              unsubscribe?.();
              reject(new Error("admission projection wait cancelled"));
            };
            const check = () => {
              const active = workspace.session.snapshot?.projection.submissions.find(
                (submission) =>
                  !previousIds.has(submission.submissionId) &&
                  submission.terminal === null &&
                  submission.execution?.profileId === originalProfile.id,
              );
              if (active) {
                unsubscribe?.();
                t.signal.removeEventListener("abort", cancel);
                resolve();
              }
            };
            t.signal.addEventListener("abort", cancel, { once: true });
            unsubscribe = workspace.source.subscribe(check);
            check();
          });
          const idle = await renderer.user.idle();
          assert.equal(idle.ok, true, "native renderer did not settle after A admission");
          const active = activeSubmission(workspace, previousIds);
          const executionA = active.execution;
          admittedExecutionA = executionA;
          submissionA = active.submissionId;
          assert.equal(executionA.profileId, originalProfile.id);
          assert.deepEqual(workspace.session.snapshot?.projection.identity, historyA);
          assert.equal(provider.requests(), 1);
          assert.equal(provider.firstResponseEnded(), false);
          assert.equal(
            renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
            false,
          );

          await openProfiles(workspace, renderer);
          await selectProfile(
            workspace,
            renderer,
            newProfile,
            () => workspace.session.snapshot?.profile.id,
          );
          assert.equal(workspace.session.snapshot?.profile.id, newProfile.id);
          assert.equal(workspace.session.snapshot?.projection.identity.sessionId, newProfile.id);
          assert.ok(
            renderer.screen
              .captureText()
              .includes(`Work continues under ${originalProfile.label} (${originalProfile.id})`),
            "selected profile view must identify the profile that owns the active turn",
          );
          assert.equal(
            renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
            false,
          );

          const remoteWhileAActive = await currentObserverPeer.openWorkspace();
          const stopTarget = remoteWhileAActive.activeStop;
          assert.ok(stopTarget);
          assert.deepEqual(stopTarget.identity, historyA);
          assert.deepEqual(stopTarget.execution, executionA);
          assert.equal(stopTarget.submissionId, submissionA);
          assert.equal(provider.requests(), 1, "switching profiles did not reroute or replay A");
          assert.equal(provider.firstResponseEnded(), false);

          await selectProfile(
            workspace,
            renderer,
            originalProfile,
            () => workspace.session.snapshot?.profile.id,
          );
          await click(renderer, "button", "Session");
          const activeAgainA = activeSubmission(workspace, previousIds);
          assert.equal(activeAgainA.submissionId, submissionA);
          assert.ok(sameExecutionIdentity(activeAgainA.execution, executionA));
          assert.equal(
            progressNotifications.some((notification) => notification["isReadProgress"] === true),
            false,
            "A read progress must remain held until the selected A view is ready",
          );

          const aProgressRendered = waitForSourceRenderedText(
            workspace,
            renderer,
            "Inspecting the approved workspace file.",
            t.signal,
            renderWaitCleanup.signal,
          );
          void aProgressRendered.catch(() => undefined);
          provider.releaseFirstResponse();
          releaseFirstResponseDelivery.resolve();
          releasedFirstResponse = true;
          await readPresented.promise;
          await waitForSourceRenderedText(
            workspace,
            renderer,
            "Operation: file read",
            t.signal,
            renderWaitCleanup.signal,
          );
          const readApproval = workspace.getPendingApproval();
          assert.ok(readApproval);
          assert.equal(readApproval.operation, "read");
          assert.equal(readApproval.path, "allowed/notes.txt");
          assert.equal(readApproval.resourcePath, file);
          assert.ok(sameExecutionIdentity(readApproval.execution, executionA));
          assert.equal(provider.requests(), 1, "read consent must precede provider continuation");
          await currentObserverPeer.decideApproval(readApproval, "allow-once");
          await firstAProgress.promise;
          await secondRequestStarted.promise;
          await click(renderer, "button", "Session");
          await aProgressRendered;
          t.diagnostic("original progress rendered after profile switches");
          const aTranscript = renderer.screen.captureText();
          assert.ok(aTranscript.includes("Inspecting the approved workspace file."));
          assert.ok(aTranscript.includes(originalProfile.label));
          const readProgress = progressNotifications.find(
            (notification) => notification["isReadProgress"] === true,
          );
          assert.ok(readProgress, "the held A response must emit its read progress");
          assert.deepEqual(readProgress["identity"], historyA);
          assert.deepEqual(readProgress["execution"], executionA);
          assert.equal(readProgress["submissionId"], submissionA);
          assert.equal(readProgress["profileId"], originalProfile.id);

          await openProfiles(workspace, renderer);
          await selectProfile(
            workspace,
            renderer,
            newProfile,
            () => workspace.session.snapshot?.profile.id,
          );
          await click(renderer, "button", "Session");
          const bSnapshot = workspace.session.snapshot;
          assert.ok(bSnapshot);
          assert.equal(bSnapshot.profile.id, newProfile.id);
          assert.equal(bSnapshot.projection.identity.sessionId, newProfile.id);
          const bTranscript = renderer.screen.captureText();
          assert.ok(bTranscript.includes(newProfile.label));
          assert.ok(
            !bTranscript.includes("Inspecting the approved workspace file."),
            "A progress must not enter B's rendered transcript",
          );

          releaseSecondRequest.resolve();
          await approvalPresented.promise;
          const approvalIdle = await renderer.user.idle();
          assert.equal(approvalIdle.ok, true, "native renderer did not settle after A approval");
          t.diagnostic("original approval rendered under selected replacement profile");
          assert.ok(renderer.screen.captureText().includes("Review the requested file change"));
          const approval = workspace.getPendingApproval();
          assert.ok(approval);
          assert.equal(workspace.session.snapshot?.profile.id, newProfile.id);
          assert.ok(sameExecutionIdentity(approval.execution, executionA));
          assert.equal(approval.path, "allowed/notes.txt");
          assert.equal(approval.resourcePath, file);
          assert.equal(
            approval.expectedRevision,
            `sha256:${createHash("sha256").update("before\n").digest("hex")}`,
          );
          assert.equal(
            approval.replacementDigest,
            `sha256:${createHash("sha256").update("after approved edit\n").digest("hex")}`,
          );
          assert.ok(renderer.screen.captureText().includes(`Profile: ${originalProfile.id}`));

          await click(renderer, "button", "Session");
          const bTranscriptAfterProgress = renderer.screen.captureText();
          assert.ok(bTranscriptAfterProgress.includes(newProfile.label));
          assert.ok(
            !bTranscriptAfterProgress.includes("Inspecting the approved workspace file."),
            "late A progress must not appear in B's rendered transcript",
          );
          assert.ok(
            !bTranscriptAfterProgress.includes("Preparing the requested replacement."),
            "later A progress must not appear in B's rendered transcript",
          );
          const approvalWhileBVisible = workspace.getPendingApproval();
          assert.ok(approvalWhileBVisible);
          assert.ok(
            sameExecutionIdentity(approvalWhileBVisible.execution, executionA),
            "A approval must remain bound while B is displayed",
          );
          await click(renderer, "button", "Approvals");
          assert.ok(renderer.screen.captureText().includes("Review the requested file change"));
          assert.ok(renderer.screen.captureText().includes(`File: ${file}`));
          assert.ok(renderer.screen.captureText().includes("Workspace path: allowed/notes.txt"));
          await waitForSourceRenderedText(
            workspace,
            renderer,
            "Allow Once",
            t.signal,
            renderWaitCleanup.signal,
          );

          const approve = await renderer.user.clickTarget(
            renderer.screen.getByRole("button", { name: "Allow Once — this operation only" }),
          );
          if (!approve.ok) throw new Error(`${approve.error.code}: A approval click failed`);
          assert.equal(approve.value.handled, true);
          await finalRequestStarted.promise;
          t.diagnostic("approved edit completed and final provider request started");
          assert.equal(readFileSync(file, "utf8"), "after approved edit\n");
          assert.equal(workspace.session.snapshot?.profile.id, newProfile.id);
          assert.equal(
            workspace.session.snapshot?.transcript.some(
              (entry) => entry.id === `assistant-${submissionA}`,
            ),
            false,
          );

          const remoteBeforeStop = await currentObserverPeer.openWorkspace();
          assert.equal(remoteBeforeStop.runtime.profile.id, newProfile.id);
          assert.deepEqual(remoteBeforeStop.activeStop, stopTarget);
          assert.equal(
            renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
            false,
          );
          const terminalNoticeRendered = waitForSourceRenderedText(
            workspace,
            renderer,
            "result remains in that session's history",
            t.signal,
            renderWaitCleanup.signal,
          );
          void terminalNoticeRendered.catch(() => undefined);
          const stop = await renderer.user.clickTarget(
            renderer.screen.getByRole("button", { name: "Stop" }),
          );
          if (!stop.ok) throw new Error(`${stop.error.code}: A Stop click failed`);
          assert.equal(stop.value.handled, true);
          assert.match(stop.value.command?.commandId ?? "", /^workspace\.stop@/u);
          assert.equal(stop.value.route, "pointer");
          assert.equal(stop.value.pointer?.activated, true);
          stoppedByUi = true;
          await finalRequestAborted.promise;
          await terminalPresented.promise;
          await terminalNoticeRendered;
          t.diagnostic("original task Stop and retained-history notice settled");
          assert.ok(
            renderer.screen.captureText().includes("result remains in that session's history"),
          );
          assert.equal(workspace.session.snapshot?.profile.id, newProfile.id);
          assert.equal(workspace.session.snapshot?.projection.identity.sessionId, newProfile.id);
          assert.equal(
            workspace.session.snapshot?.transcript.some(
              (entry) => entry.id === `assistant-${submissionA}`,
            ),
            false,
            "A's late terminal result must not appear in B's transcript",
          );
          assert.equal(workspace.getPendingApproval(), null);
          assert.equal(readFileSync(file, "utf8"), "after approved edit\n");
          assert.equal(provider.requests(), 3);

          await openProfiles(workspace, renderer);
          assert.ok(
            renderer.screen
              .captureText()
              .includes(`Profile: ${newProfile.label} ID: ${newProfile.id}`),
          );
          assert.ok(
            renderer.screen
              .captureText()
              .includes(
                `Finished under ${originalProfile.label} (${originalProfile.id}); its result remains in that session's history`,
              ),
          );
        } finally {
          offNotifications();
          offPresentation();
          renderWaitCleanup.abort(new Error("native render wait cleanup"));
          releaseSecondRequest.resolve();
          if (!releasedFirstResponse) provider.releaseFirstResponse();
          releaseFirstResponseDelivery.resolve();
          const cleanupPeer = observerPeer;
          const shouldAbortWork =
            !stoppedByUi || (finalRequestHeld && !finalRequestAbortedObserved);
          if (shouldAbortWork && cleanupPeer) {
            const target = (await cleanupPeer.openWorkspace().catch(() => undefined))?.activeStop;
            if (target)
              await cleanupPeer
                .stopSession(target.identity, target.submissionId, target.execution)
                .catch(() => undefined);
          }
          const pending = workspace.getPendingApproval();
          if (pending && cleanupPeer) {
            await cleanupPeer.decideApproval(pending, "deny").catch(() => undefined);
          }
          await observerConnection?.close().catch(() => undefined);
          assert.equal(renderer.dispose().ok, true);
        }
      },
    });

    assert.ok(historyA);
    assert.ok(profileA);
    const savedA = openSessionViewStore({ stateDirectory, workspaceDirectory })
      .loadSessionView(historyA)
      .find((view) => view.submissionId === submissionA);
    assert.ok(savedA);
    assert.equal(savedA.profileId, profileA.id);
    // A settled provider abort is stopped, not proof that completed effects rolled back.
    assert.equal(savedA.status, "stopped");
    assert.equal(
      savedA.effects.some((effect) => effect.outcome === "completed"),
      true,
    );
    assert.equal(provider.requests(), 3, "A effects were not replayed after Stop");
  } finally {
    provider.releaseFirstResponse();
    releaseFirstResponseDelivery.resolve();
    await observerConnection?.close().catch(() => undefined);
    rmSync(temporary, { recursive: true, force: true });
  }
});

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
import { parseControlFrame } from "../../packages/protocol/src/session-contract.ts";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { openSessionViewStore } from "../../packages/runtime/src/storage/session-views.ts";
import {
  runPrivateNativeApplication,
  type PrivateNativeWorkspace,
} from "../../apps/tui/src/main.tsx";
import { createPrivateProviderFixture } from "../fixtures/private-provider.ts";

type ActionMap = Record<string, () => void | Promise<void>>;

function deferred(): { readonly promise: Promise<void>; resolve(): void } {
  let resolvePromise!: () => void;
  const promise = new Promise<void>((resolve) => (resolvePromise = resolve));
  return { promise, resolve: () => resolvePromise() };
}

function trackActions(actions: ActionMap): {
  readonly actions: ActionMap;
  wait(action: string): Promise<void>;
} {
  const completions = new Map<string, Promise<void>>();
  const wrapped = new Proxy(actions, {
    get(target, key, receiver) {
      const handler = Reflect.get(target, key, receiver);
      if (typeof handler !== "function") return handler;
      return (...args: unknown[]) => {
        const result = Reflect.apply(handler, target, args) as void | Promise<void>;
        if (!result || typeof result.then !== "function") return result;
        const completion = Promise.resolve(result);
        completions.set(String(key), completion);
        return completion;
      };
    },
  });
  return {
    actions: wrapped,
    async wait(action) {
      const completion = completions.get(action);
      if (!completion) throw new Error(`action ${action} returned no completion promise`);
      await completion;
    },
  };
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

async function waitForSourceRenderedText(
  workspace: PrivateNativeWorkspace,
  renderer: ReturnType<typeof testRender>,
  text: string,
): Promise<void> {
  if (renderer.screen.captureText().includes(text)) return;
  await new Promise<void>((resolve, reject) => {
    let unsubscribe: (() => void) | undefined;
    let checking = false;
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      unsubscribe?.();
      if (error) reject(error);
      else resolve();
    };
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
    unsubscribe = workspace.source.subscribe(check);
    check();
  });
}

async function createProfile(
  renderer: ReturnType<typeof testRender>,
  actions: ReturnType<typeof trackActions>,
  displayName: string,
): Promise<void> {
  await click(renderer, "button", "Profiles");
  const input = renderer.screen.getByRole("textbox", { name: "New profile name" });
  const focused = await renderer.user.clickTarget(input);
  if (!focused.ok) throw new Error(`${focused.error.code}: profile input focus failed`);
  assert.equal(focused.value.handled, true);
  const typed = await renderer.user.text(displayName);
  if (!typed.ok) throw new Error(`${typed.error.code}: profile name input failed`);
  await renderer.user.idle();
  const createTarget = renderer.screen.getByRole("button", { name: "Create profile" });
  const create = await renderer.user.clickTarget(createTarget);
  if (!create.ok) {
    const diagnostic = {
      code: create.error.code,
      cause: create.error.cause,
      received: create.error.received,
      expected: create.error.expected,
      operation: create.error.operation,
      target: {
        bounds: createTarget.node?.bounds ?? null,
        disabled: createTarget.node?.state.disabled ?? null,
      },
      nativeAppliedViewport: {
        columns: renderer.native.applied.columns,
        rows: renderer.native.applied.rows,
      },
      textFrame: renderer.screen.captureText().split(/\r?\n/u).slice(0, 48),
    };
    throw new Error(`profile creation interaction failed: ${JSON.stringify(diagnostic)}`);
  }
  assert.equal(create.value.handled, true);
  await actions.wait("profile.create");
  await renderer.user.idle();
  assert.ok(renderer.screen.captureText().includes(`Profile: ${displayName} ID: `));
}

async function selectProfile(
  renderer: ReturnType<typeof testRender>,
  actions: ReturnType<typeof trackActions>,
  profile: { readonly id: string; readonly label: string },
  currentProfileId: () => string | undefined,
  setStage?: (stage: string) => void,
): Promise<void> {
  await click(renderer, "button", "Saved profiles");
  const option = renderer.screen.getByRole("option", { name: profile.label });
  const selected = await renderer.user.clickTarget(option);
  if (!selected.ok) throw new Error(`${selected.error.code}: profile option click failed`);
  assert.equal(selected.value.handled, true);
  const commandId = selected.value.command?.commandId;
  if (!commandId?.startsWith("profile.select."))
    throw new Error("profile option did not dispatch selection");
  setStage?.(`await ${commandId} profile selection and draft reload`);
  await actions.wait(commandId);
  setStage?.(`renderer idle after ${commandId}`);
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

void test("selected profiles keep original work controls", { timeout: 20_000 }, async () => {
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
  const releaseSecondRequest = deferred();
  const finalRequestStarted = deferred();
  const finalRequestAborted = deferred();
  const instrumentedProvider = {
    ...provider,
    fetcher: (async (input, init) => {
      const requestNumber = provider.requests() + 1;
      const response = await provider.fetcher(input, init);
      if (requestNumber === 2) {
        secondRequestStarted.resolve();
        await releaseSecondRequest.promise;
        return response;
      }
      if (requestNumber !== 3) return response;
      if (!init?.signal) throw new Error("held final request omitted its abort signal");
      finalRequestStarted.resolve();
      return await new Promise<Response>((_resolve, reject) => {
        const onAbort = (): void => {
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
  let stage = "prepare native application";
  const diagnosticTimer = setTimeout(() => {
    process.stderr.write(`private profile switch diagnostic: stage=${stage}\n`);
  }, 19_000);
  try {
    let releasedFirstResponse = false;
    stage = "launch private native application";
    await runPrivateNativeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: instrumentedProvider,
      grants: [{ id: "fixture-files", directory: "allowed", operations: ["read", "edit"] }],
      runUi: async (workspace, runtime) => {
        if (!runtime) throw new Error("profile-switch consumer requires a private runtime");
        let previousIds = new Set<string>();
        let admittedExecutionA: ExecutionIdentity | undefined;
        const admittedProjection = deferred();
        const firstAProgress = deferred();
        const approvalPresented = deferred();
        const terminalPresented = deferred();
        const progressNotifications: Record<string, unknown>[] = [];
        const receiveNotification = workspace.receiveNotification.bind(workspace);
        workspace.receiveNotification = (frame) => {
          let acceptedEvent:
            | {
                readonly submissionId: string;
                readonly identity: EventHistoryIdentity | undefined;
                readonly execution: ExecutionIdentity | undefined;
              }
            | undefined;
          let progressEvent:
            | {
                readonly identity: EventHistoryIdentity | undefined;
                readonly profileId: unknown;
                readonly submissionId: unknown;
                readonly execution: ExecutionIdentity | undefined;
                readonly isReadProgress: boolean;
              }
            | undefined;
          let pendingApprovalEvent:
            | {
                readonly approvalId: string | undefined;
                readonly execution: ExecutionIdentity | undefined;
                readonly path: string | undefined;
                readonly resourcePath: string | undefined;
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
              if (
                envelope.method === "runtime.session.event" &&
                typeof params["frame"] === "string"
              ) {
                const eventFrame = parseControlFrame(
                  new TextEncoder().encode(params["frame"]),
                ).value;
                if (record(eventFrame)) {
                  const event = eventFrame["event"];
                  if (
                    record(event) &&
                    event["kind"] === "submission.accepted" &&
                    typeof event["submissionId"] === "string"
                  ) {
                    acceptedEvent = {
                      submissionId: event["submissionId"],
                      identity: identityMetadata(eventFrame["identity"]),
                      execution: executionMetadata(event["execution"]),
                    };
                  }
                }
              } else if (envelope.method === "runtime.session.progress") {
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
            // Forward malformed input to the real handler, which owns its error policy.
          }
          receiveNotification(frame);
          if (acceptedEvent && !previousIds.has(acceptedEvent.submissionId)) {
            const projection = workspace.session.snapshot?.projection;
            const submission = projection?.submissions.find(
              (item) => item.submissionId === acceptedEvent?.submissionId,
            );
            const eventIdentity = acceptedEvent.identity;
            const eventExecution = acceptedEvent.execution;
            if (
              projection &&
              submission?.execution &&
              eventIdentity?.runtimeId === projection.identity.runtimeId &&
              eventIdentity.historyId === projection.identity.historyId &&
              eventIdentity.sessionId === projection.identity.sessionId &&
              eventExecution !== undefined &&
              sameExecutionIdentity(eventExecution, submission.execution)
            ) {
              admittedProjection.resolve();
            }
          }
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
              approvalPresented.resolve();
            }
          }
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
        };
        stage = "connect user control peer";
        const controlConnection = await connectPrivateLocalService({
          socketPath: runtime.socketPath,
          credentialPath: runtime.credentialPaths.user,
        });
        observerConnection = controlConnection;
        const currentObserverPeer = createRemoteProfilePeer(controlConnection);
        observerPeer = currentObserverPeer;
        const actions = trackActions(workspace.actions);
        const renderer = testRender(workspace.source, {
          viewport: { columns: 150, rows: 48 },
          actions: actions.actions,
        });
        let stoppedByUi = false;
        try {
          assert.equal(renderer.native.acknowledgement.accepted, true);
          const initial = workspace.session.snapshot;
          assert.ok(initial);
          const originalProfile = initial.profile;
          profileA = originalProfile;
          historyA = initial.projection.identity;

          stage = "create Profile B";
          await createProfile(renderer, actions, "Profile B");
          const newProfile = workspace.session.snapshot?.profile;
          if (!newProfile) throw new Error("created profile B was not selected");
          assert.notEqual(newProfile.id, originalProfile.id);
          stage = "select original profile A before submission";
          await selectProfile(
            renderer,
            actions,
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
          stage = "submit A through primary client connection";
          const sent = await renderer.user.clickTarget(
            renderer.screen.getByRole("button", { name: "send" }),
          );
          if (!sent.ok) throw new Error(`${sent.error.code}: A submission click failed`);
          assert.equal(sent.value.handled, true);

          stage = "await A provider request start";
          await provider.firstRequestStarted;
          stage = "await accepted A event in client projection";
          await admittedProjection.promise;
          stage = "await A Stop projection";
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

          stage = "open B profile options";
          await click(renderer, "button", "Profiles");
          const stopSelectionWatch = workspace.source.subscribe(() => {
            if (workspace.session.snapshot?.profile.id === newProfile.id)
              stage = "B runtime snapshot applied; editor draft reload or renderer idle remains";
          });
          try {
            await selectProfile(
              renderer,
              actions,
              newProfile,
              () => workspace.session.snapshot?.profile.id,
              (nextStage) => {
                stage = nextStage;
              },
            );
          } finally {
            stopSelectionWatch();
          }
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

          stage = "open control snapshot while A is active";
          const remoteWhileAActive = await currentObserverPeer.openWorkspace();
          const stopTarget = remoteWhileAActive.activeStop;
          assert.ok(stopTarget);
          assert.deepEqual(stopTarget.identity, historyA);
          assert.deepEqual(stopTarget.execution, executionA);
          assert.equal(stopTarget.submissionId, submissionA);
          assert.equal(provider.requests(), 1, "switching profiles did not reroute or replay A");
          assert.equal(provider.firstResponseEnded(), false);

          stage = "reselect A while its turn remains active";
          await selectProfile(
            renderer,
            actions,
            originalProfile,
            () => workspace.session.snapshot?.profile.id,
          );
          await click(renderer, "button", "Session");
          const activeAgainA = activeSubmission(workspace, previousIds);
          assert.equal(activeAgainA.submissionId, submissionA);
          assert.ok(sameExecutionIdentity(activeAgainA.execution, executionA));

          const aProgressRendered = waitForSourceRenderedText(
            workspace,
            renderer,
            "Inspecting the approved workspace file.",
          );
          stage = "release A response while viewing A";
          provider.releaseFirstResponse();
          releasedFirstResponse = true;
          stage = "await A read progress and held request two";
          await firstAProgress.promise;
          await secondRequestStarted.promise;
          await aProgressRendered;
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

          stage = "return to B while A remains active";
          await click(renderer, "button", "Profiles");
          await selectProfile(
            renderer,
            actions,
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

          stage = "release A request two while viewing B";
          releaseSecondRequest.resolve();
          stage = "await A approval notification for admitted execution";
          await approvalPresented.promise;
          stage = "render exact A approval view";
          const approvalIdle = await renderer.user.idle();
          assert.equal(approvalIdle.ok, true, "native renderer did not settle after A approval");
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

          stage = "verify B transcript while A approval remains pending";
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

          stage = "click A approval decision";
          const approve = await renderer.user.clickTarget(
            renderer.screen.getByRole("button", { name: "Approve this file edit" }),
          );
          if (!approve.ok) throw new Error(`${approve.error.code}: A approval click failed`);
          assert.equal(approve.value.handled, true);
          stage = "await A post-approval request three";
          await finalRequestStarted.promise;
          assert.equal(readFileSync(file, "utf8"), "after approved edit\n");
          assert.equal(workspace.session.snapshot?.profile.id, newProfile.id);
          assert.equal(
            workspace.session.snapshot?.transcript.some(
              (entry) => entry.id === `assistant-${submissionA}`,
            ),
            false,
          );

          stage = "verify A Stop target before native click";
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
          );
          stage = "click native Stop for A";
          const stop = await renderer.user.clickTarget(
            renderer.screen.getByRole("button", { name: "Stop" }),
          );
          if (!stop.ok) throw new Error(`${stop.error.code}: A Stop click failed`);
          assert.equal(stop.value.handled, true);
          assert.equal(stop.value.command?.commandId, "workspace.stop");
          stoppedByUi = true;
          stage = "await A provider abort";
          await finalRequestAborted.promise;
          stage = "await A terminal notification projected for exact execution";
          await terminalPresented.promise;
          stage = "render A terminal continuation notice";
          await terminalNoticeRendered;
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

          await click(renderer, "button", "Profiles");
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
          stage = "failure cleanup: release A response barrier";
          releaseSecondRequest.resolve();
          if (!releasedFirstResponse) provider.releaseFirstResponse();
          const cleanupPeer = observerPeer;
          const shouldAbortWork =
            !stoppedByUi || (finalRequestHeld && !finalRequestAbortedObserved);
          if (shouldAbortWork && cleanupPeer) {
            stage = "failure cleanup: abort active execution through user control peer";
            const target = (await cleanupPeer.openWorkspace().catch(() => undefined))?.activeStop;
            if (target)
              await cleanupPeer
                .stopSession(target.identity, target.submissionId, target.execution)
                .catch(() => undefined);
          }
          const pending = workspace.getPendingApproval();
          if (pending && cleanupPeer) {
            stage = "failure cleanup: deny unresolved A approval";
            await cleanupPeer.decideApproval(pending, "deny").catch(() => undefined);
          }
          stage = "dispose native renderer after work abort";
          await observerConnection?.close().catch(() => undefined);
          assert.equal(renderer.dispose().ok, true);
          stage = "return from native UI; await application drain";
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
    assert.equal(savedA.status, "reconciliation-required");
    assert.equal(
      savedA.effects.some((effect) => effect.outcome === "completed"),
      true,
    );
    assert.equal(provider.requests(), 3, "A effects were not replayed after Stop");
  } finally {
    clearTimeout(diagnosticTimer);
    provider.releaseFirstResponse();
    await observerConnection?.close().catch(() => undefined);
    rmSync(temporary, { recursive: true, force: true });
  }
});

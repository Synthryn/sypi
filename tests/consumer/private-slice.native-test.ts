import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { testRender } from "../helpers/sypi-test-render.ts";
import type { InputInteractionReceipt } from "@sytui/host-node";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../packages/protocol/src/session-contract.ts";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { openPrivateProfileStore } from "../../packages/runtime/src/profiles/private-store.ts";
import { REMOVE } from "../../packages/runtime/src/profiles/resolve.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../packages/runtime/src/main.ts";
import { openSessionViewStore } from "../../packages/runtime/src/storage/session-views.ts";
import {
  runPrivateNativeApplication,
  type PrivateNativeUi,
  type PrivateNativeWorkspace,
} from "../../apps/tui/src/main.tsx";
import { createPrivateProviderFixture } from "../fixtures/private-provider.ts";
import { enterNativeWorkspace, waitForNativeWorkspace } from "../helpers/native-workspace.ts";
import type { UIActionHandler } from "@sytui/jsx";
import type { ReactRoot } from "@sytui/react";
import { baseCommandId, mountedAction } from "../helpers/action-spy.ts";
import { borrowRoot } from "../helpers/react-view.ts";
import { createNativeJourney } from "../helpers/native-journey.ts";

type PendingApproval = NonNullable<ReturnType<PrivateNativeWorkspace["getPendingApproval"]>>;
type RuntimeCleanupSignal =
  | { readonly kind: "approval"; readonly approval: PendingApproval }
  | { readonly kind: "settled" };

function deferred<Value>(): {
  readonly promise: Promise<Value>;
  resolve(value: Value): void;
} {
  let resolvePromise!: (value: Value | PromiseLike<Value>) => void;
  const promise = new Promise<Value>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve: (value) => resolvePromise(value),
  };
}

function watchRuntimeCleanup(
  workspace: PrivateNativeWorkspace,
  previousSubmissionIds: ReadonlySet<string>,
): {
  readonly promise: Promise<RuntimeCleanupSignal>;
  close(): void;
} {
  let unsubscribe: (() => void) | undefined;
  let settled = false;
  let resolveSignal!: (signal: RuntimeCleanupSignal) => void;
  const promise = new Promise<RuntimeCleanupSignal>((resolve) => {
    resolveSignal = resolve;
  });
  const close = (): void => {
    const stop = unsubscribe;
    unsubscribe = undefined;
    stop?.();
  };
  const check = (): void => {
    const approval = workspace.getPendingApproval();
    if (settled) return;
    if (approval) {
      settled = true;
      close();
      resolveSignal({ kind: "approval", approval });
      return;
    }
    const terminalSubmission = workspace.session.snapshot?.projection.submissions.find(
      (submission) =>
        !previousSubmissionIds.has(submission.submissionId) && submission.terminal !== null,
    );
    if (!terminalSubmission) return;
    settled = true;
    close();
    resolveSignal({ kind: "settled" });
  };
  unsubscribe = workspace.source.subscribe(check);
  if (settled) close();
  else check();
  return { promise, close };
}

async function allowFixtureRead(runtime: PrivateRuntimeApplication): Promise<void> {
  const connection = await connectPrivateLocalService({
    socketPath: runtime.socketPath,
    credentialPath: runtime.credentialPaths.user,
  });
  const pending = deferred<void>();
  const detach = connection.onFrame((frame) => {
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind === "notification" && envelope.method === "runtime.approval.pending")
      pending.resolve(undefined);
  });
  try {
    const peer = createRemoteProfilePeer(connection);
    let approval = (await peer.openWorkspace()).pendingApproval;
    if (!approval) {
      await pending.promise;
      approval = (await peer.openWorkspace()).pendingApproval;
    }
    assert.ok(approval, "fixture read must request consent");
    assert.equal(approval.operation, "read");
    await peer.decideApproval(approval, "allow-once");
  } finally {
    detach();
    await connection.close();
  }
}

/** Tracks the completion of every handler the workspace's views register on the root's registry. */
function trackActions(root: ReactRoot): {
  last(action: string): Promise<void> | undefined;
  wait(action?: string): Promise<void>;
} {
  const completions = new Map<string, Promise<void>>();
  const pending = new Set<Promise<void>>();
  const registry = root.actionRegistry;
  const wrap = (commandId: string, handler: UIActionHandler): UIActionHandler => {
    return (context) => {
      const result = handler(context);
      if (!result || typeof result.then !== "function") return result;
      const completion = Promise.resolve(result);
      completions.set(commandId, completion);
      completions.set(baseCommandId(commandId) ?? commandId, completion);
      pending.add(completion);
      void completion.then(
        () => pending.delete(completion),
        () => pending.delete(completion),
      );
      return completion;
    };
  };
  const register = registry.register.bind(registry);
  const registerLease = registry.registerLease.bind(registry);
  registry.register = (commandId, handler) => register(commandId, wrap(commandId, handler));
  registry.registerLease = (commandId, handler) =>
    registerLease(commandId, wrap(commandId, handler));
  return {
    last: (action) => completions.get(action),
    async wait(action) {
      if (action) {
        const completion = completions.get(action);
        if (!completion) throw new Error(`action ${action} returned no completion promise`);
        await completion;
      }
      while (pending.size > 0) await Promise.all(pending);
    },
  };
}

function renderWorkspace(workspace: PrivateNativeUi) {
  return testRender(borrowRoot(workspace.source), {
    viewport: { columns: 140, rows: 42 },
    actionRegistry: workspace.source.actionRegistry,
    keymap: workspace.keymap,
  });
}

function params(value: unknown): ControlObject {
  const json = JSON.stringify(value);
  if (json === undefined) throw new Error("test RPC parameters are not serializable");
  const parsed = parseControlFrame(new TextEncoder().encode(`${json}\n`)).value;
  if (!isControlObject(parsed)) throw new Error("test RPC parameters must be an object");
  return parsed;
}

function isControlObject(value: ControlValue): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nativeReceiptSummary(receipt: InputInteractionReceipt): string {
  return JSON.stringify({
    route: receipt.route,
    handled: receipt.handled,
    targetId: receipt.targetId?.toString() ?? null,
    commandId: receipt.command?.commandId ?? null,
    pointer:
      receipt.pointer === null
        ? null
        : {
            targetId: receipt.pointer.targetId?.toString() ?? null,
            ownerId: receipt.pointer.ownerId?.toString() ?? null,
            activated: receipt.pointer.activated,
            cancelled: receipt.pointer.cancelled,
            captured: receipt.pointer.captured,
          },
  });
}

/** The Settings nav item is also named Profiles, so the top bar's tab is the topmost match. */
function activeWorkspaceTab(renderer: ReturnType<typeof testRender>): string {
  return (
    ["Session", "Profiles", "Approvals"].find(
      (name) =>
        renderer.accessibility.nodes
          .filter((node) => node.role === "button" && node.name === name)
          .toSorted((a, b) => (a.bounds?.row ?? 0) - (b.bounds?.row ?? 0))[0]?.state.selected,
    ) ?? "unknown"
  );
}

function waitForDeletedProfileProjection(
  workspace: PrivateNativeWorkspace,
  renderer: ReturnType<typeof testRender>,
  deletedProfileId: string,
  requestCount: () => number,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let unsubscribe: (() => void) | undefined;
    let settled = false;
    let checking = false;
    let checkAgain = false;
    const details = (): string => {
      const snapshot = workspace.session.snapshot;
      const submissions = snapshot?.projection.submissions ?? [];
      return JSON.stringify({
        view: activeWorkspaceTab(renderer),
        profileId: snapshot?.profile.id ?? null,
        pendingApproval: workspace.getPendingApproval() ? "pending" : null,
        terminal: submissions.map((submission) =>
          submission.terminal === null ? "active" : "terminal",
        ),
        requests: requestCount(),
        frame: renderer.screen.captureText(),
      });
    };
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      unsubscribe?.();
      if (error) reject(error);
      else resolve();
    };
    const check = (): void => {
      if (settled) return;
      if (checking) {
        checkAgain = true;
        return;
      }
      checking = true;
      checkAgain = false;
      void renderer.user.idle().then(
        (idle) => {
          checking = false;
          if (!idle.ok) {
            finish(
              new Error(
                `profile deletion render failed: ${idle.error.received.join(", ")}\n${details()}`,
              ),
            );
            return null;
          }
          const frame = renderer.screen.captureText();
          if (frame.includes("Delete failed · outcome unknown; profile may have changed")) {
            finish(new Error(`profile deletion was not acknowledged\n${details()}`));
            return null;
          }
          const snapshot = workspace.session.snapshot;
          if (
            snapshot !== undefined &&
            snapshot.profile.id !== deletedProfileId &&
            activeWorkspaceTab(renderer) === "Session" &&
            snapshot.profile.label === "Choose a profile" &&
            frame.includes("Choose a profile")
          ) {
            finish();
            return null;
          }
          if (checkAgain) check();
          return null;
        },
        (cause: unknown) => {
          checking = false;
          finish(
            new Error(
              `profile deletion render failed: ${cause instanceof Error ? cause.message : String(cause)}\n${details()}`,
            ),
          );
          return null;
        },
      );
    };
    const timeout = setTimeout(
      () =>
        finish(new Error(`profile deletion did not update the workspace within 5s\n${details()}`)),
      5_000,
    );
    unsubscribe = workspace.source.subscribe(check);
    check();
  });
}

async function click(
  renderer: ReturnType<typeof testRender>,
  role: "button" | "option" | "radio" | "switch" | "textbox",
  name: string,
  waitForActions?: () => Promise<void>,
): Promise<string> {
  const result = await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }));
  if (!result.ok) {
    throw new Error(
      `${result.error.code}: ${result.error.cause?.message ?? "interaction failed"}\nscreen:\n${renderer.screen.captureText()}`,
    );
  }
  const receipt = result.value;
  const nativeReceipt = nativeReceiptSummary(receipt);
  if (!receipt.handled) {
    throw new Error(
      `native click for ${role} ${JSON.stringify(name)} was not handled\nnative receipt: ${nativeReceipt}\nscreen:\n${renderer.screen.captureText()}`,
    );
  }
  try {
    await waitForActions?.();
    const idle = await renderer.user.idle();
    if (!idle.ok) throw new Error(idle.error.received.join(", "));
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      `finite click action for ${role} ${JSON.stringify(name)} failed: ${message}\nnative receipt: ${nativeReceipt}\nscreen:\n${renderer.screen.captureText()}`,
      { cause },
    );
  }
  return nativeReceipt;
}

async function showSessionIfNeeded(
  renderer: ReturnType<typeof testRender>,
): Promise<string | undefined> {
  if (activeWorkspaceTab(renderer) === "Session") {
    assert.equal(
      renderer.screen.getByRole("button", { name: "Session" }).node?.state.selected,
      true,
    );
    assert.equal(
      renderer.screen.getByRole("button", { name: "Session" }).node?.state.disabled,
      false,
    );
    return undefined;
  }
  // Settings hides the top bar, so its Session route is the palette result for the same command.
  let receipt: string;
  if (renderer.screen.queryByRole("button", { name: "Session" })) {
    receipt = await click(renderer, "button", "Session");
    assert.ok(
      receipt.includes('"commandId":"workspace.session"'),
      `native Session navigation did not dispatch workspace.session: ${receipt}`,
    );
  } else {
    const journey = createNativeJourney(renderer);
    await journey.searchCommands("Session");
    receipt = nativeReceiptSummary(await journey.click("listitem", "Session"));
    assert.ok(
      receipt.includes('"commandId":"global-search.result.'),
      `palette Session did not dispatch a search result: ${receipt}`,
    );
    assert.ok(
      renderer.screen.queryByRole("textbox", { name: "Message input" }),
      "palette Session did not leave Settings for the session view",
    );
  }
  return receipt;
}

async function waitForScreenText(
  renderer: ReturnType<typeof testRender>,
  text: string,
  nativeReceipt: string | undefined,
  exact = false,
): Promise<void> {
  try {
    await renderer.screen.waitForText(text, { exact });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      `screen did not render ${JSON.stringify(text)}: ${message}\nnative receipt: ${nativeReceipt ?? "<none>"}\nscreen:\n${renderer.screen.captureText()}`,
      { cause },
    );
  }
}

async function waitForSourceRenderedText(
  workspace: PrivateNativeWorkspace,
  renderer: ReturnType<typeof testRender>,
  text: string,
  nativeReceipt: string | undefined,
): Promise<void> {
  await waitForNativeWorkspace(
    workspace,
    renderer,
    () => renderer.screen.captureText().includes(text),
    `runtime source text ${JSON.stringify(text)}; native receipt: ${nativeReceipt ?? "<none>"}`,
  );
  await waitForScreenText(renderer, text, nativeReceipt, false);
}

/** Opens Settings on the Profiles section, which is selected once the whole-profile draft loads. */
async function openProfiles(
  workspace: PrivateNativeWorkspace,
  renderer: ReturnType<typeof testRender>,
): Promise<void> {
  await click(renderer, "button", "Profiles");
  await waitForNativeWorkspace(
    workspace,
    renderer,
    () =>
      renderer.screen.queryByRole("textbox", { name: "New profile name" })?.node?.state.disabled ===
        false && !/Updating whole profile draft/u.test(renderer.screen.captureText()),
    "whole-profile editor opening before native input targeting",
  );
}

async function createProfile(
  workspace: PrivateNativeWorkspace,
  renderer: ReturnType<typeof testRender>,
  name: string,
  actions: ReturnType<typeof trackActions>,
): Promise<void> {
  await openProfiles(workspace, renderer);
  const input = renderer.screen.getByRole("textbox", { name: "New profile name" });
  assert.ok(input.nodeId, "profile name input must have a native node identity");
  const focused = await renderer.user.clickTarget(input);
  if (!focused.ok) throw new Error(focused.error.code + ": profile input focus failed");
  assert.equal(focused.value.handled, true);
  assert.equal(
    focused.value.targetId?.toString(),
    input.nodeId,
    JSON.stringify(input.node?.bounds) + "\n" + renderer.screen.captureText(),
  );
  renderer.screen.assertFocus(input.nodeId);
  const typed = await renderer.user.text(name);
  if (!typed.ok) throw new Error(typed.error.code + ": profile name input failed");
  assert.equal(typed.value.handled, true);
  await renderer.user.idle();
  const typedFrame = renderer.screen.captureText();
  assert.ok(typedFrame.includes(name), "typed profile name was not visible: " + typedFrame);
  const create = renderer.screen.getByRole("button", { name: "Create profile" });
  const createClick = await renderer.user.clickTarget(create);
  if (!createClick.ok) throw new Error(createClick.error.code + ": create-profile action failed");
  const completion = actions.last("profile.create");
  assert.ok(completion, "production profile.create action did not expose its completion promise");
  await actions.wait("profile.create");
  await renderer.user.idle();
  const createdFrame = renderer.screen.captureText();
  assert.ok(
    createdFrame.includes("Profile: " + name),
    "profile create did not update the editor: " + createdFrame,
  );
}

async function selectProfile(
  workspace: PrivateNativeWorkspace,
  renderer: ReturnType<typeof testRender>,
  label: string,
  expectedProfileId: string,
  actions: ReturnType<typeof trackActions>,
  currentProfileId: () => string | null,
): Promise<void> {
  await waitForNativeWorkspace(
    workspace,
    renderer,
    () =>
      renderer.screen.queryByRole("button", { name: "Saved profiles" })?.node?.state.disabled ===
        false && !/Updating whole profile draft/u.test(renderer.screen.captureText()),
    "profile draft ready before selecting a saved profile",
  );
  await click(renderer, "button", "Saved profiles", () => actions.wait());
  const option = await renderer.screen.waitFor(() => {
    const candidate = renderer.screen.queryByRole("option", { name: label });
    assert.ok(candidate, `Saved profile ${label} is not ready:\n${renderer.screen.captureText()}`);
    return candidate;
  });
  const details = (): string =>
    `screen:\n${renderer.screen.captureText()}\ncurrent profile: ${currentProfileId() ?? "<none>"}`;
  if (!option.nodeId) throw new Error(`profile option has no native node identity\n${details()}`);

  const result = await renderer.user.clickTarget(option);
  if (!result.ok) {
    throw new Error(
      `profile option click failed: ${result.error.code}: ${result.error.cause?.message ?? "interaction failed"}\n${details()}`,
    );
  }
  const receipt = result.value;
  const nativeReceipt = nativeReceiptSummary(receipt);
  if (!receipt.handled) throw new Error(`profile option click was not handled\n${details()}`);
  const commandId = receipt.command?.commandId;
  if (!commandId?.startsWith("profile.select.")) {
    throw new Error(
      `profile option click emitted ${commandId ?? "no command"}, not a profile.select.<id> command\n${details()}`,
    );
  }
  if (!actions.last(commandId)) {
    throw new Error(
      `profile selection command ${commandId} did not invoke its production action\n${details()}`,
    );
  }

  try {
    await actions.wait(commandId);
    await renderer.user.idle();
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      `profile selection ${commandId} did not settle: ${message}\nnative receipt: ${nativeReceipt}\n${details()}`,
      { cause },
    );
  }
  const selectedProfileId = currentProfileId();
  if (selectedProfileId !== expectedProfileId) {
    throw new Error(
      `profile selection ${commandId} left profile ${selectedProfileId ?? "<none>"}; expected ${expectedProfileId}\n${details()}`,
    );
  }
  const selectedProfileText = `Profile: ${label} ID: ${expectedProfileId}`;
  const screen = renderer.screen.captureText();
  if (!screen.includes(selectedProfileText)) {
    throw new Error(
      `profile selection ${commandId} did not render ${JSON.stringify(selectedProfileText)}\n${details()}`,
    );
  }
  if (renderer.screen.queryByRole("option", { name: label }) !== null) {
    throw new Error(`profile selection ${commandId} left its option list open\n${details()}`);
  }
}

void test("private native slice saves profiles streams approved file work and reopens", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-private-native-slice-"));
  const workspaceDirectory = join(temporary, "workspace");
  const stateDirectory = join(temporary, "private-state");
  const allowedDirectory = join(workspaceDirectory, "allowed");
  const file = join(allowedDirectory, "notes.txt");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(allowedDirectory, { mode: 0o700 });
  writeFileSync(file, "before\n", { mode: 0o600 });
  const provider = createPrivateProviderFixture({ holdFirstResponse: true });
  let selectedProfileId = "";
  let selectedProfileLabel = "";
  let defaultProfileId = "";
  let defaultProfileLabel = "";
  let historyIdentity:
    | { readonly runtimeId: string; readonly historyId: string; readonly sessionId: string }
    | undefined;
  let originalEffects: readonly unknown[] = [];
  let modelConnection: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
  let staleUserConnection: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;

  try {
    await runPrivateNativeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
      grants: [{ id: "fixture-files", directory: "allowed", operations: ["read", "edit"] }],
      runUi: async (workspace, runtime) => {
        if (!runtime) throw new Error("native slice requires an owned headless runtime");
        let previousSubmissionIds = new Set<string>();
        const actions = trackActions(workspace.source);
        const renderer = renderWorkspace(workspace);
        await enterNativeWorkspace(workspace, renderer);
        try {
          assert.equal(renderer.native.acknowledgement.accepted, true);
          assert.match(renderer.screen.captureText(), /Next: Responses · private-fixture-model/u);
          const defaultProfile = workspace.session.snapshot?.profile;
          assert.ok(defaultProfile);
          defaultProfileId = defaultProfile.id;
          defaultProfileLabel = defaultProfile.label;

          await createProfile(workspace, renderer, "Launch profile", actions);
          const launchProfile = workspace.session.snapshot?.profile;
          assert.ok(launchProfile);
          selectedProfileId = launchProfile.id;
          selectedProfileLabel = launchProfile.label;
          assert.notEqual(selectedProfileId, defaultProfile.id);
          await selectProfile(
            workspace,
            renderer,
            defaultProfile.label,
            defaultProfile.id,
            actions,
            () => workspace.session.snapshot?.profile.id ?? null,
          );
          assert.equal(workspace.session.snapshot?.profile.id, defaultProfile.id);
          await selectProfile(
            workspace,
            renderer,
            launchProfile.label,
            launchProfile.id,
            actions,
            () => workspace.session.snapshot?.profile.id ?? null,
          );
          assert.equal(workspace.session.snapshot?.profile.id, selectedProfileId);

          // New profiles do not inherit account authority from built-in defaults.
          await mountedAction(workspace.source.actionRegistry, "profile.shell.nav.models")();
          await renderer.user.idle();
          await click(renderer, "button", "Models");
          await waitForNativeWorkspace(
            workspace,
            renderer,
            () =>
              renderer.screen.queryByRole("button", {
                name: "Refresh configured destinations",
              }) !== null,
            "model destinations open for the new profile",
          );
          await click(renderer, "button", "Refresh configured destinations");
          await waitForNativeWorkspace(
            workspace,
            renderer,
            () =>
              renderer.screen.queryByRole("button", { name: "Next destination" })?.node?.state
                .disabled === false,
            "configured destination becomes selectable",
          );
          await click(renderer, "button", "Next destination");
          await click(renderer, "button", "Use destination in draft");
          await waitForNativeWorkspace(
            workspace,
            renderer,
            () => renderer.screen.captureText().includes("Destination in temporary draft"),
            "the explicit account selection reaches the draft",
          );
          await click(renderer, "button", "Close");

          await mountedAction(workspace.source.actionRegistry, "profile.shell.nav.appearance")();
          await renderer.user.idle();
          // The profile defaults to dark, so choosing the light preset is the change.
          await click(renderer, "radio", "Synthryn Paper", () => actions.wait());
          await waitForNativeWorkspace(
            workspace,
            renderer,
            () =>
              renderer.screen.queryByRole("radio", { name: "Synthryn Paper" })?.node?.state
                .checked === true,
            "the light theme card is selected",
          );
          const saveReceipt = await click(renderer, "button", "Save ALL profile changes", () =>
            actions.wait("profile.save"),
          );
          await waitForScreenText(renderer, "Saved", saveReceipt);
          const saved = openPrivateProfileStore({
            stateDirectory,
            workspaceDirectory,
          }).loadProfile(selectedProfileId);
          assert.equal(saved?.status, "available");
          if (saved?.status !== "available") throw new Error("saved profile was not readable");
          assert.equal(saved.definition.sections.appearance?.local?.["theme"], "light");

          await showSessionIfNeeded(renderer);
          const composer = renderer.screen.getByRole("textbox", { name: "Message input" });
          assert.equal((await renderer.user.clickTarget(composer)).ok, true);
          const typed = await renderer.user.text("Inspect allowed/notes.txt and request the edit.");
          assert.equal(typed.ok, true);
          assert.equal(typed.value.handled, true, "the native composer handles the draft");
          await renderer.user.idle();
          assert.equal(
            renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
            "Inspect allowed/notes.txt and request the edit.",
          );
          previousSubmissionIds = new Set(
            workspace.session.snapshot?.projection.submissions.map(
              (submission) => submission.submissionId,
            ) ?? [],
          );
          const sendReceipt = await click(renderer, "button", "send");
          await provider.firstRequestStarted;
          await waitForSourceRenderedText(
            workspace,
            renderer,
            "Inspecting the approved workspace file.",
            sendReceipt,
          );
          assert.equal(
            provider.firstResponseEnded(),
            false,
            "progress must render before response EOF",
          );
          assert.equal(provider.requests(), 1);
          provider.releaseFirstResponse();
          await allowFixtureRead(runtime);
          const approvalWatcher = watchRuntimeCleanup(workspace, previousSubmissionIds);
          let approvalSignal: RuntimeCleanupSignal;
          try {
            approvalSignal = await approvalWatcher.promise;
          } finally {
            approvalWatcher.close();
          }
          assert.equal(approvalSignal.kind, "approval");
          if (approvalSignal.kind !== "approval")
            throw new Error("runtime submission settled without requesting user approval");
          const approvalsTab = renderer.screen.getByRole("button", { name: "Approvals" });
          let approvalNavigationReceipt: string | undefined;
          if (approvalsTab.node && !approvalsTab.node.state.disabled) {
            approvalNavigationReceipt = await click(renderer, "button", "Approvals");
          }
          await waitForScreenText(
            renderer,
            "Review the requested file change",
            approvalNavigationReceipt,
          );
          const approval = approvalSignal.approval;
          assert.equal(approval.execution.profileId, selectedProfileId);
          assert.equal(approval.path, "allowed/notes.txt");
          assert.equal(approval.resourcePath, file);
          assert.equal(approval.replacement, "after approved edit\n");
          assert.match(approval.replacementDigest, /^sha256:[a-f0-9]{64}$/u);
          staleUserConnection = await connectPrivateLocalService({
            socketPath: runtime.socketPath,
            credentialPath: runtime.credentialPaths.user,
          });
          const reconnectPeer = createRemoteProfilePeer(staleUserConnection);
          const reconnected = await reconnectPeer.openWorkspace();
          assert.deepEqual(structuredClone(reconnected.pendingApproval), approval);
          assert.equal(provider.requests(), 2, "authenticated openWorkspace does not rerun work");
          await runPrivateNativeApplication({
            attach: {
              socketPath: runtime.socketPath,
              userCredentialPath: runtime.credentialPaths.user,
            },
            runUi: async (idleWorkspace) => {
              const idleRenderer = renderWorkspace(idleWorkspace);
              await enterNativeWorkspace(idleWorkspace, idleRenderer);
              try {
                assert.equal(idleWorkspace.getPendingApproval()?.approvalId, approval.approvalId);
                assert.equal(provider.requests(), 2);
                assert.equal(readFileSync(file, "utf8"), "before\n");
              } finally {
                idleRenderer.dispose();
              }
            },
          });
          assert.deepEqual(
            structuredClone((await reconnectPeer.openWorkspace()).pendingApproval),
            approval,
          );
          assert.equal(
            provider.requests(),
            2,
            "an idle attached client cannot decide another turn",
          );

          modelConnection = await connectPrivateLocalService({
            socketPath: runtime.socketPath,
            credentialPath: runtime.credentialPaths.model,
          });
          const modelDecision = parseRpcEnvelope(
            await modelConnection.sendFrame(
              encodeRpcRequest(
                "client.approval.decide",
                "model-approval",
                params({
                  approval,
                  decision: "allow-once",
                }),
              ),
            ),
          );
          assert.equal(modelDecision.kind, "response");
          if (modelDecision.kind !== "response")
            throw new Error("model decision omitted its response");
          assert.ok("error" in modelDecision, "model principal cannot decide user approvals");
          assert.equal(readFileSync(file, "utf8"), "before\n");
          await modelConnection.close();
          modelConnection = undefined;

          const wrongTarget = parseRpcEnvelope(
            await staleUserConnection.sendFrame(
              encodeRpcRequest(
                "client.approval.decide",
                "stale-approval",
                params({
                  approval: { ...approval, path: "allowed/other.txt" },
                  decision: "allow-once",
                }),
              ),
            ),
          );
          assert.equal(wrongTarget.kind, "response");
          if (wrongTarget.kind !== "response")
            throw new Error("stale decision omitted its response");
          assert.ok("error" in wrongTarget, "wrong-target approval must be rejected");
          assert.equal(readFileSync(file, "utf8"), "before\n");

          await waitForScreenText(renderer, "Allow Once", undefined);
          const decisionReceipt = await click(
            renderer,
            "button",
            "Allow Once — this operation only",
          );
          await waitForNativeWorkspace(
            workspace,
            renderer,
            () => workspace.getPendingApproval() === null,
            `file approval cleared; native receipt: ${decisionReceipt}`,
          );
          assert.equal(workspace.getPendingApproval(), null);
          const duplicate = parseRpcEnvelope(
            await staleUserConnection.sendFrame(
              encodeRpcRequest(
                "client.approval.decide",
                "duplicate-approval",
                params({
                  approval,
                  decision: "deny",
                }),
              ),
            ),
          );
          assert.equal(duplicate.kind, "response");
          if (duplicate.kind !== "response")
            throw new Error("duplicate decision omitted its response");
          assert.ok("error" in duplicate, "a conflicting reply cannot reuse consumed consent");
          await staleUserConnection.close();
          staleUserConnection = undefined;

          const terminalWatcher = watchRuntimeCleanup(workspace, previousSubmissionIds);
          let terminalSignal: RuntimeCleanupSignal;
          try {
            terminalSignal = await terminalWatcher.promise;
          } finally {
            terminalWatcher.close();
          }
          assert.equal(terminalSignal.kind, "settled");
          if (terminalSignal.kind !== "settled")
            throw new Error("runtime terminal arrived while a file approval remained pending");
          const sessionReceipt = await showSessionIfNeeded(renderer);
          await waitForSourceRenderedText(
            workspace,
            renderer,
            "The approved file change is complete.",
            sessionReceipt,
          );
          assert.equal(readFileSync(file, "utf8"), "after approved edit\n");
          assert.equal(provider.requests(), 3);
          const identity = workspace.session.snapshot?.projection.identity;
          assert.ok(identity);
          historyIdentity = identity;
        } catch (error) {
          const diagnostic =
            error instanceof Error ? (error.stack ?? error.message) : String(error);
          process.stderr.write(
            `private native slice failure before runtime drain:\n${diagnostic}\n`,
          );
          provider.releaseFirstResponse();
          const cleanupErrors: unknown[] = [];
          try {
            let pendingApproval = workspace.getPendingApproval();
            if (!pendingApproval && provider.requests() > 0) {
              const watcher = watchRuntimeCleanup(workspace, previousSubmissionIds);
              try {
                const signal = await watcher.promise;
                if (signal.kind === "approval") pendingApproval = signal.approval;
              } finally {
                watcher.close();
              }
            }

            if (pendingApproval) {
              let cleanupConnection = staleUserConnection;
              if (!cleanupConnection) {
                cleanupConnection = await connectPrivateLocalService({
                  socketPath: runtime.socketPath,
                  credentialPath: runtime.credentialPaths.user,
                });
                staleUserConnection = cleanupConnection;
              }
              try {
                const response = parseRpcEnvelope(
                  await cleanupConnection.sendFrame(
                    encodeRpcRequest(
                      "client.approval.decide",
                      "cleanup-deny",
                      params({
                        approval: pendingApproval,
                        decision: "deny",
                      }),
                    ),
                  ),
                );
                assert.equal(response.kind, "response");
                if (response.kind !== "response")
                  assert.fail("cleanup decision omitted its response");
                assert.ok("result" in response, "cleanup denial was rejected");
              } finally {
                try {
                  await cleanupConnection.close();
                } finally {
                  if (staleUserConnection === cleanupConnection) staleUserConnection = undefined;
                }
              }
            }
          } catch (cause) {
            cleanupErrors.push(cause);
            const cleanupDiagnostic =
              cause instanceof Error ? (cause.stack ?? cause.message) : String(cause);
            process.stderr.write(`private native slice cleanup failed:\n${cleanupDiagnostic}\n`);
          } finally {
            const connections = [modelConnection, staleUserConnection];
            modelConnection = undefined;
            staleUserConnection = undefined;
            for (const connection of connections) {
              try {
                await connection?.close();
              } catch (cause) {
                cleanupErrors.push(cause);
              }
            }
          }
          if (cleanupErrors.length > 0) {
            const cleanupSummary = cleanupErrors
              .map((cause) => (cause instanceof Error ? cause.message : String(cause)))
              .join("; ");
            throw new Error(`native slice cleanup failed: ${cleanupSummary}`, { cause: error });
          }
          throw error;
        } finally {
          provider.releaseFirstResponse();
          renderer.dispose();
        }
      },
    });

    assert.equal(provider.requests(), 3);
    assert.ok(historyIdentity);
    const launchHistoryIdentity = historyIdentity;
    const savedViews = openSessionViewStore({ stateDirectory, workspaceDirectory }).loadSessionView(
      launchHistoryIdentity,
    );
    assert.equal(savedViews.length, 1);
    assert.equal(savedViews[0]?.status, "completed");
    assert.equal(savedViews[0]?.text, "The approved file change is complete.");
    assert.equal(savedViews[0]?.effectStatus, "completed");
    assert.ok(savedViews[0]?.effects.length >= 2);
    originalEffects = structuredClone(savedViews[0]?.effects ?? []);

    await runPrivateNativeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
      grants: [{ id: "fixture-files", directory: "allowed", operations: ["read", "edit"] }],
      runUi: async (workspace) => {
        const actions = trackActions(workspace.source);
        const renderer = renderWorkspace(workspace);
        await enterNativeWorkspace(workspace, renderer);
        try {
          await openProfiles(workspace, renderer);
          const reopenedProfile = workspace.session.snapshot?.profile;
          assert.ok(reopenedProfile);
          assert.ok(
            (reopenedProfile.id === defaultProfileId &&
              reopenedProfile.label === defaultProfileLabel) ||
              (reopenedProfile.id === selectedProfileId &&
                reopenedProfile.label === selectedProfileLabel),
            "reopened runtime must select one of its persisted profile identities",
          );
          assert.ok(
            renderer.screen
              .captureText()
              .includes(`Profile: ${reopenedProfile.label} ID: ${reopenedProfile.id}`),
            "reopened native editor must show the selected profile identity",
          );
          await selectProfile(
            workspace,
            renderer,
            defaultProfileLabel,
            defaultProfileId,
            actions,
            () => workspace.session.snapshot?.profile.id ?? null,
          );
          await selectProfile(
            workspace,
            renderer,
            selectedProfileLabel,
            selectedProfileId,
            actions,
            () => workspace.session.snapshot?.profile.id ?? null,
          );
          const sessionReceipt = await showSessionIfNeeded(renderer);
          assert.match(
            sessionReceipt ?? "",
            /"commandId":"(?:workspace\.session|global-search\.result\.\d+\.\d+)"/u,
            "the native Session route must reach its command (top bar or palette), not the profile option overlay",
          );
          await waitForScreenText(
            renderer,
            "The approved file change is complete.",
            sessionReceipt,
            false,
          );
          assert.equal(workspace.session.snapshot?.profile.id, selectedProfileId);
          assert.equal(provider.requests(), 3, "reopening never calls the producer again");

          const submissionsBeforeNewIntent = new Set(
            workspace.session.snapshot?.projection.submissions.map(
              (submission) => submission.submissionId,
            ) ?? [],
          );
          const newMessage = "This is a new explicit request after reopen.";
          const composer = renderer.screen.getByRole("textbox", { name: "Message input" });
          assert.equal((await renderer.user.clickTarget(composer)).ok, true);
          assert.equal((await renderer.user.text(newMessage)).ok, true);
          const newSendReceipt = await click(renderer, "button", "send");
          const newIntentWatcher = watchRuntimeCleanup(workspace, submissionsBeforeNewIntent);
          let newIntentSignal: RuntimeCleanupSignal;
          try {
            newIntentSignal = await newIntentWatcher.promise;
          } finally {
            newIntentWatcher.close();
          }
          assert.equal(newIntentSignal.kind, "settled");
          if (newIntentSignal.kind !== "settled")
            throw new Error("new explicit request unexpectedly required a file approval");
          await waitForSourceRenderedText(
            workspace,
            renderer,
            "A new explicit request after reopen completed.",
            newSendReceipt,
          );
          assert.equal(provider.requests(), 4);
          const afterNewIntent = openSessionViewStore({
            stateDirectory,
            workspaceDirectory,
          }).loadSessionView(launchHistoryIdentity);
          assert.equal(afterNewIntent.length, 2);
          assert.equal(afterNewIntent[1]?.text, "A new explicit request after reopen completed.");
          assert.equal(afterNewIntent[1]?.status, "completed");
          assert.equal(afterNewIntent[1]?.effects.length, 1);
          const newProviderEffect = afterNewIntent[1]?.effects[0];
          assert.ok(newProviderEffect);
          assert.equal(newProviderEffect.effectId, "__sypi_file_loop_provider_round_1__");
          assert.equal(newProviderEffect.outcome, "completed");
          assert.equal(newProviderEffect.recovery, "completed");
          assert.ok(newProviderEffect.resultSequence);
          assert.notEqual(afterNewIntent[1]?.submissionId, savedViews[0]?.submissionId);
          assert.equal(readFileSync(file, "utf8"), "after approved edit\n");
          await waitForNativeWorkspace(
            workspace,
            renderer,
            () =>
              renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled === true,
            "completed request Stop target clearing",
          );
          await openProfiles(workspace, renderer);
          await click(renderer, "button", "Delete profile");
          const deleteReceipt = await click(renderer, "button", "Confirm delete");
          assert.match(
            deleteReceipt,
            /"commandId":"profile\.delete\.confirm(:g\d+)?"/u,
            `native Confirm delete did not dispatch profile.delete.confirm: ${deleteReceipt}`,
          );
          await waitForDeletedProfileProjection(
            workspace,
            renderer,
            selectedProfileId,
            provider.requests,
          );
          const fallback = workspace.session.snapshot;
          assert.ok(fallback);
          assert.notEqual(fallback.profile.id, selectedProfileId);
          assert.notEqual(fallback.profile.id, defaultProfileId);
          assert.equal(fallback.profile.label, "Choose a profile");
          const fallbackEntry = openPrivateProfileStore({
            stateDirectory,
            workspaceDirectory,
          }).loadProfile(fallback.profile.id);
          assert.equal(fallbackEntry?.status, "available");
          if (fallbackEntry?.status !== "available")
            throw new Error("fallback profile unavailable");
          assert.equal(
            fallbackEntry.definition.sections.authReferences?.local?.["credentialReference"],
            REMOVE,
          );
          assert.equal(
            fallbackEntry.definition.sections.authReferences?.local?.["modelReference"],
            REMOVE,
          );
          assert.equal(
            provider.requests(),
            4,
            "deletion must not borrow another profile's provider",
          );
          assert.equal(
            openPrivateProfileStore({ stateDirectory, workspaceDirectory }).loadProfile(
              selectedProfileId,
            )?.status,
            "deleted",
          );
        } finally {
          renderer.dispose();
        }
      },
    });

    const reopenedViews = openSessionViewStore({
      stateDirectory,
      workspaceDirectory,
    }).loadSessionView(launchHistoryIdentity);
    assert.deepEqual(reopenedViews[0]?.effects, originalEffects);
    assert.equal(readFileSync(file, "utf8"), "after approved edit\n");

    // Short name: the runtime socket path must stay under the darwin 103-byte limit.
    const quitDirectory = join(temporary, "quit-approval");
    const quitWorkspace = join(quitDirectory, "workspace");
    const quitState = join(quitDirectory, "private-state");
    const quitAllowed = join(quitWorkspace, "allowed");
    const quitFile = join(quitAllowed, "notes.txt");
    mkdirSync(quitDirectory, { mode: 0o700 });
    mkdirSync(quitWorkspace, { mode: 0o700 });
    mkdirSync(quitState, { mode: 0o700 });
    mkdirSync(quitAllowed, { mode: 0o700 });
    writeFileSync(quitFile, "before\n", { mode: 0o600 });
    const quitProvider = createPrivateProviderFixture({ holdFirstResponse: true });
    let quitHistoryIdentity:
      | { readonly runtimeId: string; readonly historyId: string; readonly sessionId: string }
      | undefined;
    await runPrivateNativeApplication({
      stateDirectory: quitState,
      workspaceDirectory: quitWorkspace,
      provider: quitProvider,
      grants: [{ id: "fixture-files", directory: "allowed", operations: ["read", "edit"] }],
      runUi: async (workspace, runtime) => {
        if (!runtime) throw new Error("quit slice requires an owned headless runtime");
        const renderer = renderWorkspace(workspace);
        await enterNativeWorkspace(workspace, renderer);
        try {
          quitHistoryIdentity = workspace.session.snapshot?.projection.identity;
          assert.ok(quitHistoryIdentity);
          await showSessionIfNeeded(renderer);
          const composer = renderer.screen.getByRole("textbox", { name: "Message input" });
          assert.equal((await renderer.user.clickTarget(composer)).ok, true);
          assert.equal(
            (await renderer.user.text("Inspect the file, then request its edit.")).ok,
            true,
          );
          const submitReceipt = await click(renderer, "button", "send");
          await quitProvider.firstRequestStarted;
          await waitForSourceRenderedText(
            workspace,
            renderer,
            "Inspecting the approved workspace file.",
            submitReceipt,
          );
          assert.equal(quitProvider.firstResponseEnded(), false);
          assert.equal(quitProvider.requests(), 1);
          assert.equal(workspace.getPendingApproval(), null);
          assert.equal(readFileSync(quitFile, "utf8"), "before\n");
          // Read now needs separate G2 consent; retain the quit-before-edit contract.
          quitProvider.releaseFirstResponse();
          await allowFixtureRead(runtime);
        } finally {
          renderer.dispose();
          quitProvider.releaseFirstResponse();
        }
      },
    });
    assert.equal(quitProvider.requests(), 3, "quitting denies rather than stranding the turn");
    assert.equal(readFileSync(quitFile, "utf8"), "before\n");
    assert.ok(quitHistoryIdentity);

    const staleDirectory = join(temporary, "stale-approval-notice");
    const staleWorkspaceDirectory = join(staleDirectory, "workspace");
    const staleStateDirectory = join(staleDirectory, "private-state");
    const staleAllowedDirectory = join(staleWorkspaceDirectory, "allowed");
    const staleFirstFile = join(staleAllowedDirectory, "notes.txt");
    const staleSecondFile = join(staleAllowedDirectory, "second-notes.txt");
    mkdirSync(staleDirectory, { mode: 0o700 });
    mkdirSync(staleWorkspaceDirectory, { mode: 0o700 });
    mkdirSync(staleStateDirectory, { mode: 0o700 });
    mkdirSync(staleAllowedDirectory, { mode: 0o700 });
    writeFileSync(staleFirstFile, "before\n", { mode: 0o600 });
    writeFileSync(staleSecondFile, "before second file\n", { mode: 0o600 });
    const staleProvider = createPrivateProviderFixture({
      followup: {
        path: "allowed/second-notes.txt",
        initialContent: "before second file\n",
        replacement: "after second approved edit\n",
        finalText: "The second file change is complete.",
      },
    });
    const staleRuntime = await startPrivateRuntimeApplication({
      stateDirectory: staleStateDirectory,
      workspaceDirectory: staleWorkspaceDirectory,
      provider: staleProvider,
      grants: [{ id: "fixture-files", directory: "allowed", operations: ["read", "edit"] }],
    });
    const ownerUiExit = deferred<void>();
    const ownerTurnCompleted = deferred<void>();
    const secondApprovalObserved = deferred<PendingApproval>();
    const allowSecondDecision = deferred<"approve" | "deny">();
    let ownerApp: Promise<unknown> | undefined;
    let secondApp: Promise<unknown> | undefined;
    let noticeObserver: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
    try {
      ownerApp = runPrivateNativeApplication({
        attach: {
          socketPath: staleRuntime.socketPath,
          userCredentialPath: staleRuntime.credentialPaths.user,
        },
        runUi: async (ownerWorkspace) => {
          const renderer = renderWorkspace(ownerWorkspace);
          await enterNativeWorkspace(ownerWorkspace, renderer);
          try {
            const before = new Set(
              ownerWorkspace.session.snapshot?.projection.submissions.map(
                (submission) => submission.submissionId,
              ) ?? [],
            );
            await showSessionIfNeeded(renderer);
            const composer = renderer.screen.getByRole("textbox", { name: "Message input" });
            assert.equal((await renderer.user.clickTarget(composer)).ok, true);
            assert.equal(
              (await renderer.user.text("Inspect allowed/notes.txt and request the edit.")).ok,
              true,
            );
            const sendReceipt = await click(renderer, "button", "send");
            await staleProvider.firstRequestStarted;
            await waitForSourceRenderedText(
              ownerWorkspace,
              renderer,
              "Inspecting the approved workspace file.",
              sendReceipt,
            );
            await allowFixtureRead(staleRuntime);
            const approvalWatcher = watchRuntimeCleanup(ownerWorkspace, before);
            let approvalSignal: RuntimeCleanupSignal;
            try {
              approvalSignal = await approvalWatcher.promise;
            } finally {
              approvalWatcher.close();
            }
            assert.equal(approvalSignal.kind, "approval");
            if (approvalSignal.kind !== "approval")
              throw new Error("first attached client did not receive its file approval");
            await waitForSourceRenderedText(ownerWorkspace, renderer, "Allow Once", undefined);
            const approvalReceipt = await click(
              renderer,
              "button",
              "Allow Once — this operation only",
            );
            await waitForNativeWorkspace(
              ownerWorkspace,
              renderer,
              () => ownerWorkspace.getPendingApproval() === null,
              `file approval cleared; native receipt: ${approvalReceipt}`,
            );
            const terminalWatcher = watchRuntimeCleanup(ownerWorkspace, before);
            let terminalSignal: RuntimeCleanupSignal;
            try {
              terminalSignal = await terminalWatcher.promise;
            } finally {
              terminalWatcher.close();
            }
            assert.equal(terminalSignal.kind, "settled");
            if (terminalSignal.kind !== "settled")
              throw new Error("first attached client did not settle its approved turn");
            const sessionReceipt = await showSessionIfNeeded(renderer);
            await waitForSourceRenderedText(
              ownerWorkspace,
              renderer,
              "The approved file change is complete.",
              sessionReceipt,
            );
            assert.equal(readFileSync(staleFirstFile, "utf8"), "after approved edit\n");
            assert.equal(staleProvider.requests(), 3);
            ownerTurnCompleted.resolve(undefined);
            await ownerUiExit.promise;
          } finally {
            renderer.dispose();
          }
        },
      });

      await Promise.race([ownerTurnCompleted.promise, ownerApp]);
      secondApp = runPrivateNativeApplication({
        attach: {
          socketPath: staleRuntime.socketPath,
          userCredentialPath: staleRuntime.credentialPaths.user,
        },
        runUi: async (secondWorkspace) => {
          trackActions(secondWorkspace.source);
          const renderer = renderWorkspace(secondWorkspace);
          await enterNativeWorkspace(secondWorkspace, renderer);
          try {
            const before = new Set(
              secondWorkspace.session.snapshot?.projection.submissions.map(
                (submission) => submission.submissionId,
              ) ?? [],
            );
            await showSessionIfNeeded(renderer);
            const composer = renderer.screen.getByRole("textbox", { name: "Message input" });
            assert.equal((await renderer.user.clickTarget(composer)).ok, true);
            assert.equal(
              (await renderer.user.text("Inspect allowed/second-notes.txt and request its edit."))
                .ok,
              true,
            );
            const sendReceipt = await click(renderer, "button", "send");
            await allowFixtureRead(staleRuntime);
            const approvalWatcher = watchRuntimeCleanup(secondWorkspace, before);
            let approvalSignal: RuntimeCleanupSignal;
            try {
              approvalSignal = await approvalWatcher.promise;
            } finally {
              approvalWatcher.close();
            }
            assert.equal(approvalSignal.kind, "approval");
            if (approvalSignal.kind !== "approval")
              throw new Error("second attached client did not request its own file approval");
            assert.equal(approvalSignal.approval.path, "allowed/second-notes.txt");
            assert.equal(readFileSync(staleSecondFile, "utf8"), "before second file\n");
            secondApprovalObserved.resolve(approvalSignal.approval);

            const decision = await allowSecondDecision.promise;
            const pending = secondWorkspace.getPendingApproval();
            if (pending) {
              await waitForSourceRenderedText(secondWorkspace, renderer, "Allow Once", undefined);
              const decisionReceipt = await click(
                renderer,
                "button",
                decision === "approve" ? "Allow Once — this operation only" : "Deny",
              );
              await waitForNativeWorkspace(
                secondWorkspace,
                renderer,
                () => secondWorkspace.getPendingApproval() === null,
                `file approval cleared; native receipt: ${decisionReceipt}`,
              );
            }
            const terminalWatcher = watchRuntimeCleanup(secondWorkspace, before);
            let terminalSignal: RuntimeCleanupSignal;
            try {
              terminalSignal = await terminalWatcher.promise;
            } finally {
              terminalWatcher.close();
            }
            assert.equal(terminalSignal.kind, "settled");
            if (terminalSignal.kind !== "settled")
              throw new Error("second attached client did not settle its file turn");
            await showSessionIfNeeded(renderer);
            await waitForSourceRenderedText(
              secondWorkspace,
              renderer,
              "The second file change is complete.",
              sendReceipt,
            );
          } finally {
            renderer.dispose();
          }
        },
      });

      const secondApproval = await Promise.race([
        secondApprovalObserved.promise,
        secondApp.then(() => {
          throw new Error("second attached client exited without requesting approval");
        }),
      ]);
      assert.equal(staleProvider.requests(), 5);
      assert.equal(readFileSync(staleSecondFile, "utf8"), "before second file\n");
      ownerUiExit.resolve(undefined);
      await ownerApp;
      noticeObserver = await connectPrivateLocalService({
        socketPath: staleRuntime.socketPath,
        credentialPath: staleRuntime.credentialPaths.user,
      });
      const recoveredSecondApproval = await createRemoteProfilePeer(noticeObserver).openWorkspace();
      assert.deepEqual(structuredClone(recoveredSecondApproval.pendingApproval), secondApproval);
      assert.equal(staleProvider.requests(), 5);
      assert.equal(readFileSync(staleSecondFile, "utf8"), "before second file\n");
      await noticeObserver.close();
      noticeObserver = undefined;
      allowSecondDecision.resolve("approve");
      await secondApp;
      secondApp = undefined;
      assert.equal(staleProvider.requests(), 6);
      assert.equal(readFileSync(staleFirstFile, "utf8"), "after approved edit\n");
      assert.equal(readFileSync(staleSecondFile, "utf8"), "after second approved edit\n");
    } finally {
      ownerUiExit.resolve(undefined);
      allowSecondDecision.resolve("deny");
      if (noticeObserver) await noticeObserver.close();
      await Promise.allSettled(
        [ownerApp, secondApp].filter((app): app is Promise<unknown> => app !== undefined),
      );
      await staleRuntime.waitForActiveDispatches();
      await staleRuntime.close();
    }
  } finally {
    provider.releaseFirstResponse();
    await modelConnection?.close();
    await staleUserConnection?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

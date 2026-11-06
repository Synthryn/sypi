import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import type { UIActionContext } from "sytui";
import type {
  RemoteActiveStopTarget,
  RemoteProfilePeer,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { encodeRpcNotification } from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { createNativeJourney } from "../../../../tests/helpers/native-journey.ts";
import {
  dispatchRefused,
  mountedAction,
  renderNodeSpied,
  type SpiedRender,
} from "../../../../tests/helpers/action-spy.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import type { RuntimeClientSnapshot } from "../shell/shell.tsx";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

await prepareMinimalPresentation();

type StopSessionArgs = Parameters<NonNullable<RemoteProfilePeer["stopSession"]>>;

function capture(profileId = "work", sessionId = `session-${profileId}`) {
  const identity = {
    runtimeId: "preview-runtime",
    historyId: `history-${profileId}`,
    sessionId,
  };
  const execution = {
    profileId,
    runId: `run-${sessionId}`,
    generation: "1",
    configRevision: "1",
  };
  const stop: RemoteActiveStopTarget = {
    identity,
    execution,
    submissionId: `task-${sessionId}`,
    status: "active",
  };
  const frame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity,
      cursor: "0",
      state: {
        submissions: [
          {
            clientId: "private-user",
            submissionId: stop.submissionId,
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
  if (replay.status !== "applied") throw new Error("invalid admission preview fixture");
  const snapshot: RuntimeClientSnapshot = {
    connection: "connected",
    profile: { id: profileId, label: profileId },
    projection: replay.projection,
    transcript: [
      { id: "retained", kind: "assistant", status: "completed", content: "Retained transcript" },
    ],
  };
  return { frame, snapshot, stop };
}

function profileCatalog(): ProfileDraftCatalog {
  return new ProfileDraftCatalog({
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
}

function admissionReply(submissionId: string, profileId = "work", sequence = "42"): ControlObject {
  return {
    status: "available",
    timing: "current-record",
    submissionId,
    admissionSequence: sequence,
    completion: "incomplete",
    profileId,
  };
}

function fixture(
  mode: "full" | "minimal",
  options: {
    readonly metadataReader?: boolean;
    readonly activeStop?: RemoteActiveStopTarget | null;
  } = {},
) {
  const initial = capture();
  const activeStop =
    options.activeStop === undefined ? initial.stop : (options.activeStop ?? undefined);
  const reply = admissionReply(initial.stop.submissionId);
  let heldRead:
    | { readonly promise: Promise<ControlObject>; readonly resolve: (value: ControlObject) => void }
    | undefined;
  let heldStop: { readonly promise: Promise<void>; readonly resolve: () => void } | undefined;
  const reads: string[] = [];
  const stopCalls: StopSessionArgs[] = [];
  const sends: Uint8Array[] = [];
  const resyncs: string[] = [];
  const profileSelections: string[] = [];

  function holdRead() {
    let resolve!: (value: ControlObject) => void;
    const promise = new Promise<ControlObject>((release) => {
      resolve = release;
    });
    const pending = {
      promise,
      resolve(value: ControlObject) {
        if (heldRead?.promise === promise) heldRead = undefined;
        resolve(value);
      },
    };
    heldRead = pending;
    return pending;
  }

  function holdStop() {
    let resolve!: () => void;
    const promise = new Promise<void>((release) => {
      resolve = release;
    });
    const pending = {
      promise,
      resolve() {
        if (heldStop?.promise === promise) heldStop = undefined;
        resolve();
      },
    };
    heldStop = pending;
    return pending;
  }

  const baseProfilePeer = createProfileEditorPeer(profileCatalog(), "admission-preview-entry");
  const profilePeer = {
    ...baseProfilePeer,
    selectProfile: async (profileId: string) => {
      profileSelections.push(profileId);
      throw new Error("admission preview must not select a profile");
    },
    ...(options.metadataReader === false
      ? {}
      : {
          getAdmissionMetadata: (submissionId: string): Promise<ControlObject> => {
            reads.push(submissionId);
            return heldRead?.promise ?? Promise.resolve(reply);
          },
        }),
  };
  const workspace = createClientWorkspace({
    initialSnapshot: initial.snapshot,
    initialSnapshotFrame: initial.frame,
    ...(activeStop === undefined ? {} : { initialStopTarget: activeStop }),
    presentationMode: mode,
    profilePeer,
    requestResync: (reason) => resyncs.push(reason),
    sendFrame: async (frame) => {
      sends.push(frame.slice());
    },
    approvalPeer: {
      stopSession: (...args: StopSessionArgs) => {
        stopCalls.push(args);
        return heldStop?.promise ?? Promise.resolve();
      },
      decideApproval: async () => {},
    },
  });
  let spied: SpiedRender;
  try {
    spied = renderNodeSpied(createElement(workspace.Frame), {
      viewport: { columns: 120, rows: 44 },
      actions: workspace.actions,
      keymap: workspace.keymap,
    });
  } catch (cause) {
    workspace.dispose();
    throw cause;
  }
  const { renderer, registry } = spied;

  const { idle, click, searchCommands } = createNativeJourney(renderer);

  async function openCommandSearch(): Promise<void> {
    await searchCommands("Current admission metadata");
  }

  async function openByMouse(): Promise<void> {
    await openCommandSearch();
    assert.ok(renderer.screen.getByRole("listitem", { name: "Current admission metadata" }));
    await click("listitem", "Current admission metadata");
    assert.match(renderer.screen.captureText(), /Admission preview/u);
  }

  async function openByKeyboard(): Promise<void> {
    await openCommandSearch();
    assert.ok(renderer.screen.getByRole("listitem", { name: "Current admission metadata" }));
    assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
    await idle();
    assert.equal((await renderer.user.keyboard({ key: "ArrowDown" })).ok, true);
    await idle();
    const target = renderer.output.interaction.commandTargets.find((entry) =>
      entry.semanticCommandId.startsWith("global-search.result."),
    );
    assert.ok(target);
    const result = await renderer.user.keyboard({ key: "Enter" });
    assert.ok(result.ok);
    assert.equal(result.value.command?.commandId, target.commandId);
    await idle();
    assert.match(renderer.screen.captureText(), /Admission preview/u);
  }

  async function tabToButton(name: string): Promise<void> {
    for (let tabs = 0; tabs < 8; tabs++) {
      const target = renderer.screen.getByRole("button", { name });
      assert.ok(target.nodeId);
      if (tabs > 0 && renderer.screen.queryFocused() === target.nodeId) return;
      assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
      await idle();
    }
    const target = renderer.screen.getByRole("button", { name });
    assert.ok(target.nodeId);
    assert.equal(renderer.screen.queryFocused(), target.nodeId);
  }

  async function activateButtonByKeyboard(name: string, commandId: string): Promise<void> {
    await tabToButton(name);
    const button = renderer.screen.getByRole("button", { name });
    assert.ok(button.nodeId);
    assert.equal(renderer.screen.queryFocused(), button.nodeId);
    const target = renderer.output.interaction.commandTargets.find(
      (entry) => entry.semanticCommandId === commandId,
    );
    assert.ok(target);
    const result = await renderer.user.keyboard({ key: "Enter" });
    assert.ok(result.ok);
    assert.equal(result.value.command?.commandId, target.commandId);
    await idle();
  }

  function commandTarget(semanticCommandId: string) {
    const target = renderer.output.interaction.commandTargets.find(
      (entry) => entry.semanticCommandId === semanticCommandId,
    );
    assert.ok(target);
    return target;
  }

  function retainAction(commandId: string): () => void | Promise<void> {
    const target = commandTarget(commandId);
    assert.ok(target.nodeId);
    const action = mountedAction(registry, commandId);
    const input: UIActionContext = {
      commandId,
      actionId: String(target.actionId),
      nodeId: String(target.nodeId),
      inputRoute: "pointer",
      gesture: "activate",
      button: "primary",
    };
    return () => action(input);
  }

  return {
    initial,
    workspace,
    renderer,
    reads,
    stopCalls,
    sends,
    resyncs,
    profileSelections,
    holdRead,
    holdStop,
    idle,
    click,
    openCommandSearch,
    openByMouse,
    openByKeyboard,
    activateButtonByKeyboard,
    commandTarget,
    retainAction,
    dispose() {
      try {
        assert.equal(renderer.dispose().ok, true);
      } finally {
        workspace.dispose();
      }
    },
  };
}

void test("workspace admission preview preserves current work and drafts", async () => {
  for (const mode of ["full", "minimal"] as const) {
    const current = fixture(mode);
    const { workspace, renderer, initial, reads } = current;
    try {
      assert.equal(renderer.native.acknowledgement.accepted, true);
      if (mode === "minimal")
        assert.ok(renderer.screen.getByRole("textbox", { name: "Message input" }));
      await current.click("textbox", "Message input");
      const draft = `keep ${mode} draft`;
      assert.ok((await renderer.user.text(draft)).ok);
      await current.idle();
      assert.match(renderer.screen.captureText(), /Retained transcript/u);

      await current.openByMouse();
      assert.deepEqual(reads, [], "opening navigation must not read admission metadata");
      await current.click("button", "Preview");
      assert.deepEqual(reads, [initial.stop.submissionId]);
      assert.match(renderer.screen.captureText(), /Current-record admission sequence: 42/u);
      assert.match(renderer.screen.captureText(), /Completion marker: incomplete/u);
      assert.match(renderer.screen.captureText(), /not live status/u);

      const stalePreviewAction = current.retainAction("session.admission.preview");
      const heldRead = current.holdRead();
      await current.click("button", "Preview");
      assert.deepEqual(reads, [initial.stop.submissionId, initial.stop.submissionId]);
      assert.match(renderer.screen.captureText(), /Reading selected admission metadata/u);
      await current.click("button", "Close");
      assert.doesNotMatch(renderer.screen.captureText(), /Admission preview/u);
      const afterClose = reads.length;
      await dispatchRefused(stalePreviewAction, () => reads.length);
      await current.idle();
      assert.equal(reads.length, afterClose);
      heldRead.resolve({
        status: "available",
        timing: "current-record",
        submissionId: initial.stop.submissionId,
        admissionSequence: "99",
        completion: "completed",
        profileId: initial.snapshot.profile.id,
      });
      await heldRead.promise;
      await current.idle();
      assert.doesNotMatch(renderer.screen.captureText(), /admission sequence: 99/u);
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        draft,
      );
      assert.match(renderer.screen.captureText(), /Retained transcript/u);

      await current.openByKeyboard();
      assert.equal(reads.length, afterClose, "reopening must not read until Preview is explicit");
      await dispatchRefused(stalePreviewAction, () => reads.length);
      await current.idle();
      assert.equal(reads.length, afterClose, "a prior view action cannot target the reopened view");
      await current.activateButtonByKeyboard("Preview", "session.admission.preview");
      assert.deepEqual(reads, [
        initial.stop.submissionId,
        initial.stop.submissionId,
        initial.stop.submissionId,
      ]);
      assert.match(renderer.screen.captureText(), /Current-record admission sequence: 42/u);

      const releaseStop = current.holdStop();
      // The preview dialog covers Minimal's status-line Stop button, so both modes stop via Escape.
      const stopTargets = renderer.output.interaction.commandTargets.filter(
        (target) => target.semanticCommandId === "workspace.stop",
      );
      assert.ok(stopTargets.length > 0);
      const escape = await renderer.user.keyboard({ key: "Escape" });
      assert.ok(escape.ok);
      assert.ok(stopTargets.some((target) => target.commandId === escape.value.command?.commandId));
      await current.idle();
      assert.deepEqual(current.stopCalls, [
        [initial.stop.identity, initial.stop.submissionId, initial.stop.execution],
      ]);
      assert.match(renderer.screen.captureText(), /Requesting stop/u);
      releaseStop.resolve();
      await current.idle();
      assert.match(renderer.screen.captureText(), /Stop pending/u);
      workspace.receiveNotification(
        encodeRpcNotification("runtime.session.terminal", {
          identity: { ...initial.stop.identity },
          execution: { ...initial.stop.execution },
          submissionId: initial.stop.submissionId,
          status: "stopped",
          outcomeUnknown: true,
          snapshot: {},
        }),
      );
      await current.idle();
      assert.match(renderer.screen.captureText(), /Stopped · outcome unknown/u);
      assert.match(renderer.screen.captureText(), /Admission preview/u);
      await current.activateButtonByKeyboard("Close", "session.admission.preview.close");
      assert.doesNotMatch(renderer.screen.captureText(), /Admission preview/u);
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        draft,
      );
      assert.match(renderer.screen.captureText(), /Retained transcript/u);
      assert.deepEqual(current.sends, []);
      assert.deepEqual(current.profileSelections, []);
    } finally {
      current.dispose();
    }
  }
});

void test("workspace admission preview fences pending replies on profile, session and disconnect changes", async () => {
  const current = fixture("full");
  const { workspace, renderer, initial, reads } = current;
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);

    await current.openByMouse();
    const profileRead = current.holdRead();
    const staleProfileAction = current.retainAction("session.admission.preview");
    await current.click("button", "Preview");
    const personal = { ...initial.snapshot, profile: { id: "personal", label: "Personal" } };
    workspace.updateSnapshot(personal, initial.frame, undefined, initial.stop);
    await current.idle();
    assert.doesNotMatch(renderer.screen.captureText(), /Admission preview/u);
    await dispatchRefused(staleProfileAction, () => reads.length);
    await current.idle();
    assert.deepEqual(reads, [initial.stop.submissionId]);
    profileRead.resolve({
      status: "available",
      timing: "current-record",
      submissionId: initial.stop.submissionId,
      admissionSequence: "90",
      completion: "completed",
      profileId: initial.snapshot.profile.id,
    });
    await profileRead.promise;
    await current.idle();
    assert.doesNotMatch(renderer.screen.captureText(), /admission sequence: 90/u);
    assert.equal(workspace.session.snapshot?.profile.id, "personal");

    await current.openCommandSearch();
    assert.equal(
      renderer.screen.queryByRole("listitem", { name: "Current admission metadata" }),
      null,
    );
    assert.match(renderer.screen.captureText(), /No matching available commands/u);
    await current.click("button", "Close search");
    workspace.updateSnapshot(initial.snapshot, initial.frame, undefined, initial.stop);
    await current.idle();

    const nextSession = capture("work", "session-next");
    await current.openByMouse();
    const sessionRead = current.holdRead();
    const staleSessionAction = current.retainAction("session.admission.preview");
    await current.click("button", "Preview");
    workspace.updateSnapshot(nextSession.snapshot, nextSession.frame, undefined, nextSession.stop);
    await current.idle();
    assert.doesNotMatch(renderer.screen.captureText(), /Admission preview/u);
    await dispatchRefused(staleSessionAction, () => reads.length);
    await current.idle();
    assert.deepEqual(reads, [initial.stop.submissionId, initial.stop.submissionId]);
    sessionRead.resolve({
      status: "available",
      timing: "current-record",
      submissionId: initial.stop.submissionId,
      admissionSequence: "91",
      completion: "completed",
      profileId: initial.snapshot.profile.id,
    });
    await sessionRead.promise;
    await current.idle();
    assert.doesNotMatch(renderer.screen.captureText(), /admission sequence: 91/u);

    await current.openByKeyboard();
    assert.equal(reads.length, 2);
    const disconnectRead = current.holdRead();
    const staleDisconnectAction = current.retainAction("session.admission.preview");
    await current.click("button", "Preview");
    workspace.disconnect();
    await current.idle();
    assert.doesNotMatch(renderer.screen.captureText(), /Admission preview/u);
    await dispatchRefused(staleDisconnectAction, () => reads.length);
    await current.idle();
    assert.deepEqual(reads, [
      initial.stop.submissionId,
      initial.stop.submissionId,
      nextSession.stop.submissionId,
    ]);
    disconnectRead.resolve({
      status: "available",
      timing: "current-record",
      submissionId: nextSession.stop.submissionId,
      admissionSequence: "92",
      completion: "completed",
      profileId: initial.snapshot.profile.id,
    });
    await disconnectRead.promise;
    await current.idle();
    assert.doesNotMatch(renderer.screen.captureText(), /admission sequence: 92/u);
    assert.deepEqual(current.sends, []);
    assert.deepEqual(current.profileSelections, []);
    assert.deepEqual(current.stopCalls, []);
    assert.deepEqual(current.resyncs, []);
  } finally {
    current.dispose();
  }
});

void test("workspace admission preview refuses missing targets and metadata readers", async () => {
  const current = fixture("minimal", { metadataReader: false, activeStop: null });
  const { workspace, renderer, initial, reads } = current;
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    await current.openCommandSearch();
    assert.equal(
      renderer.screen.queryByRole("listitem", { name: "Current admission metadata" }),
      null,
    );
    assert.match(renderer.screen.captureText(), /No matching available commands/u);
    assert.deepEqual(reads, []);
    await current.click("button", "Close search");

    const otherProfileTarget: RemoteActiveStopTarget = {
      ...initial.stop,
      execution: { ...initial.stop.execution, profileId: "personal" },
    };
    workspace.updateSnapshot(initial.snapshot, initial.frame, undefined, otherProfileTarget);
    await current.idle();
    await current.openCommandSearch();
    assert.equal(
      renderer.screen.queryByRole("listitem", { name: "Current admission metadata" }),
      null,
    );
    assert.match(renderer.screen.captureText(), /No matching available commands/u);
    assert.deepEqual(reads, []);
    await current.click("button", "Close search");

    workspace.updateSnapshot(initial.snapshot, initial.frame, undefined, initial.stop);
    await current.idle();
    await current.openByMouse();
    assert.deepEqual(reads, [], "opening with a target but missing reader must not read");
    await current.click("button", "Preview");
    assert.match(renderer.screen.captureText(), /Admission metadata unavailable/u);
    assert.deepEqual(reads, []);
    await current.click("button", "Close");
    assert.match(renderer.screen.captureText(), /Retained transcript/u);
    assert.deepEqual(current.sends, []);
    assert.deepEqual(current.profileSelections, []);
  } finally {
    current.dispose();
  }
});

void test("lazy admission preview cannot reopen a replaced workspace destination", async () => {
  for (const boundary of [
    "session",
    "profile",
    "generation",
    "route",
    "disconnect",
    "dispose",
  ] as const) {
    const current = fixture("full");
    const { workspace, renderer, initial } = current;
    try {
      const opening = workspace.actions["workspace.admission-preview"]?.();
      assert.ok(opening instanceof Promise);
      if (boundary === "session") {
        const next = capture("work", "next-session");
        workspace.updateSnapshot(next.snapshot, next.frame, undefined, next.stop);
      }
      if (boundary === "profile")
        workspace.updateSnapshot(
          { ...initial.snapshot, profile: { id: "personal", label: "Personal" } },
          initial.frame,
          undefined,
          initial.stop,
        );
      if (boundary === "generation")
        workspace.updateSnapshot(initial.snapshot, initial.frame, undefined, {
          ...initial.stop,
          execution: { ...initial.stop.execution, generation: "next-generation" },
        });
      if (boundary === "route") await workspace.actions["workspace.session"]?.();
      if (boundary === "disconnect") workspace.disconnect();
      if (boundary === "dispose") workspace.dispose();
      await opening;
      if (boundary !== "dispose") {
        await current.idle();
        assert.doesNotMatch(renderer.screen.captureText(), /Admission preview/u);
      }
      assert.deepEqual(current.reads, []);
      assert.deepEqual(current.sends, []);
      assert.deepEqual(current.profileSelections, []);
    } finally {
      current.dispose();
    }
  }
});

void test("lazy recorded library fences replaced destinations and permits explicit reopening", async () => {
  for (const boundary of ["session", "profile", "route", "disconnect", "dispose"] as const) {
    const current = fixture("full");
    const { workspace, renderer, initial } = current;
    try {
      const opening = workspace.actions["workspace.recorded-identities"]?.();
      assert.ok(opening instanceof Promise);
      if (boundary === "session") {
        const next = capture("work", "next-session");
        workspace.updateSnapshot(next.snapshot, next.frame, undefined, next.stop);
      }
      if (boundary === "profile")
        workspace.updateSnapshot(
          { ...initial.snapshot, profile: { id: "personal", label: "Personal" } },
          initial.frame,
          undefined,
          initial.stop,
        );
      if (boundary === "route") await workspace.actions["workspace.session"]?.();
      if (boundary === "disconnect") workspace.disconnect();
      if (boundary === "dispose") workspace.dispose();
      await opening;
      if (boundary !== "dispose") {
        await current.idle();
        assert.doesNotMatch(renderer.screen.captureText(), /Recorded session identities/u);
      }
      if (boundary !== "dispose" && boundary !== "disconnect") {
        await workspace.actions["workspace.recorded-identities"]?.();
        await current.idle();
        assert.match(renderer.screen.captureText(), /Recorded session identities/u);
      }
      assert.deepEqual(current.sends, []);
      assert.deepEqual(current.profileSelections, []);
    } finally {
      current.dispose();
    }
  }
});

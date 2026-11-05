import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import {
  dispatchRefused,
  keyboardContext,
  mountedAction,
  renderNodeSpied,
  renderViewSpied,
} from "../../../../tests/helpers/action-spy.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import { FULL_PALETTE } from "../presentation/full.tsx";
import type { PrivateNextDestination } from "../../../../packages/protocol/src/provider-destination.ts";
import {
  createClientWorkspace,
  type ClientWorkspaceOptions,
  type WorkspaceUiOptions,
} from "./client-app.tsx";
import { parsePrivateNativeArguments } from "../main.tsx";
import { prepareFullPresentation, prepareMinimalPresentation } from "../presentation/select.ts";
import {
  encodeRpcNotification,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  createRuntimeClientShell,
  type RuntimeClientSnapshot,
  type RuntimeClientAdmissionUncertain,
} from "../shell/shell.tsx";
await prepareFullPresentation();

await prepareMinimalPresentation();

const execution = {
  profileId: "profile-work",
  runId: "run-work",
  generation: "generation-1",
  configRevision: "revision-1",
};

function capture(historyId = "history-1", generation = "generation-1", streamed = "First answer") {
  const frame = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity: { runtimeId: "runtime-1", historyId, sessionId: "session-1" },
      cursor: "0",
      state: {
        submissions: [
          {
            clientId: "client-1",
            submissionId: "original",
            disposition: "started",
            execution: { ...execution, generation },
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
  const result = replayEventProjection(frame, []);
  if (result.status !== "applied") throw new Error("invalid composer host fixture");
  const snapshot: RuntimeClientSnapshot = {
    connection: "connected",
    selectionRevision: JSON.stringify(execution),
    profile: { id: execution.profileId, label: "Work" },
    projection: result.projection,
    transcript: [{ id: "answer", kind: "assistant", status: "running", content: streamed }],
  };
  return { snapshot, frame };
}

function deferred() {
  let resolve!: (value: void | RuntimeClientAdmissionUncertain) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<void | RuntimeClientAdmissionUncertain>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

function request(frame: Uint8Array) {
  const envelope = parseRpcEnvelope(frame);
  assert.equal(envelope.kind, "request");
  if (envelope.kind !== "request") throw new Error("expected submission request");
  assert.equal(envelope.method, "client.session.submit");
  const params = envelope.params as {
    sequenceId: string;
    selectionRevision: string;
    payload: { text: string };
  };
  assert.match(
    params.sequenceId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
  );
  return params;
}

function fixture(presentation: "full" | "minimal" = "full") {
  const sent: Uint8Array[] = [];
  const pending: ReturnType<typeof deferred>[] = [];
  const shell = createRuntimeClientShell(
    capture().snapshot,
    (frame) => {
      sent.push(frame.slice());
      const response = deferred();
      pending.push(response);
      return response.promise;
    },
    false,
    undefined,
    presentation,
  );
  const { renderer, registry } = renderViewSpied(shell.source, {
    viewport: { columns: 100, rows: 40 },
  });
  return {
    shell,
    renderer,
    registry,
    sent,
    pending,
    async idle() {
      await Promise.resolve();
      await renderer.user.idle();
    },
    async focus() {
      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("textbox", { name: "Message input" }),
          )
        ).ok,
        true,
      );
      await renderer.user.idle();
    },
    dispose() {
      assert.equal(renderer.dispose().ok, true);
      shell.dispose();
    },
  };
}

for (const presentation of ["full", "minimal"] as const) {
  void test(`${presentation} shell composer preserves streamed resized selection and submits exact captured bytes once`, async () => {
    const current = fixture(presentation);
    try {
      await current.idle();
      await current.focus();
      const text = "Notes 資料 👩🏽‍💻\nsecond line\nthird line";
      const pasted = await current.renderer.user.paste(text);
      assert.equal(pasted.ok, true);
      if (!pasted.ok) throw new Error("native composer paste failed");
      assert.equal(pasted.value.handled, true, "the keyed composer retains its input attachment");
      await current.idle();
      assert.deepEqual(current.sent, []);
      const editor = current.renderer.screen.getByRole("textbox", { name: "Message input" });
      const placement = current.renderer.native.applied.geometry?.placements.find(
        (candidate) => candidate.node === editor.nodeId,
      );
      assert.ok(placement, "composer must have applied native geometry");
      assert.equal(
        placement.contentRect.height,
        3,
        "three-line host draft grows to its three-row bound",
      );
      current.shell.draft.setSelection(2, 7);
      const before = current.shell.draft.snapshot;
      current.shell.updateSnapshot(
        capture("history-1", "generation-1", "Streamed answer").snapshot,
      );
      assert.equal((await current.renderer.user.resize({ columns: 80, rows: 36 })).ok, true);
      await current.idle();
      const after = current.shell.draft.snapshot;
      assert.deepEqual(
        [after.value, after.cursor, after.selectionStart, after.selectionEnd],
        [before.value, before.cursor, before.selectionStart, before.selectionEnd],
      );
      assert.match(current.renderer.screen.captureText(), /Streamed answer/u);
      assert.equal((await current.renderer.user.keyboard({ key: "Enter" })).ok, true);
      current.shell.submit();
      assert.equal(current.sent.length, 1);
      const firstFrame = current.sent[0];
      assert.ok(firstFrame);
      const first = request(firstFrame);
      assert.equal(first.selectionRevision, JSON.stringify(execution));
      assert.equal(first.payload.text, text);
      assert.equal(current.shell.draft.snapshot.value, text);
      await current.idle();
      assert.match(current.renderer.screen.captureText(), /Sending message/u);
      current.shell.draft.setValue("New draft while admission is pending");
      const firstPending = current.pending[0];
      assert.ok(firstPending);
      firstPending.resolve();
      await current.idle();
      assert.equal(current.shell.draft.snapshot.value, "New draft while admission is pending");
      assert.doesNotMatch(current.renderer.screen.captureText(), /Sending message/u);
      assert.equal(
        (
          await current.renderer.user.clickTarget(
            current.renderer.screen.getByRole("button", { name: "send" }),
          )
        ).ok,
        true,
      );
      assert.equal(current.sent.length, 2);
      const secondFrame = current.sent[1];
      const secondPending = current.pending[1];
      assert.ok(secondFrame);
      assert.ok(secondPending);
      assert.notEqual(request(secondFrame).sequenceId, first.sequenceId);
      secondPending.resolve();
      await current.idle();
      assert.equal(current.shell.draft.snapshot.value, "");
    } finally {
      current.dispose();
    }
  });

  void test(`${presentation} shell composer keeps native caret and selection through repeated streaming resizes`, async () => {
    const current = fixture(presentation);
    try {
      await current.idle();
      await current.focus();
      const text = "Notes 資料 👩🏽‍💻 e\u0301\nsecond line\nthird line";
      assert.equal((await current.renderer.user.paste(text)).ok, true);
      await current.idle();
      assert.equal(
        (await current.renderer.user.keyboard({ key: "Home", modifiers: ["ctrl"] })).ok,
        true,
      );
      assert.equal(
        (await current.renderer.user.keyboard({ key: "ArrowRight", modifiers: ["shift"] })).ok,
        true,
      );
      await current.idle();
      const selected = current.shell.draft.snapshot;
      assert.deepEqual([selected.selectionStart, selected.selectionEnd], [0, 1]);
      for (const viewport of [
        { columns: 58, rows: 28 },
        { columns: 120, rows: 44 },
        { columns: 42, rows: 24 },
        { columns: 100, rows: 40 },
      ]) {
        current.shell.updateSnapshot(
          capture("history-1", "generation-1", `Streaming at ${viewport.columns} columns`).snapshot,
        );
        assert.equal((await current.renderer.user.resize(viewport)).ok, true);
        await current.idle();
        const after = current.shell.draft.snapshot;
        assert.deepEqual(
          [after.value, after.cursor, after.selectionStart, after.selectionEnd],
          [selected.value, selected.cursor, selected.selectionStart, selected.selectionEnd],
        );
        assert.equal(
          current.renderer.screen.queryFocused(),
          current.renderer.screen.getByRole("textbox", { name: "Message input" }).nodeId,
        );
        assert.match(current.renderer.screen.captureText(), /Streaming at/u);
        assert.deepEqual(current.sent, []);
      }
      assert.equal((await current.renderer.user.text("替")).ok, true);
      await current.idle();
      const edited = current.shell.draft.snapshot.value;
      assert.equal(
        edited,
        text.replace("Notes", "替otes"),
        "typing replaces the preserved selection",
      );
      assert.equal((await current.renderer.user.keyboard({ key: "Enter" })).ok, true);
      await current.idle();
      assert.equal(current.sent.length, 1, "one native Enter makes exactly one client call");
      const frame = current.sent[0];
      const pending = current.pending[0];
      assert.ok(frame);
      assert.ok(pending);
      assert.equal(request(frame).payload.text, edited);
      pending.resolve();
      await current.idle();
      assert.equal(current.sent.length, 1, "settlement must not replay the explicit submission");
    } finally {
      current.dispose();
    }
  });

  void test(`${presentation} shell composer retains failed unknown and stale admissions without replay or draft clearing`, async () => {
    const current = fixture(presentation);
    try {
      await current.idle();
      current.shell.draft.setValue("retry only after known refusal");
      current.shell.submit();
      const failedPending = current.pending[0];
      assert.ok(failedPending);
      failedPending.reject(new Error("known send failure"));
      await current.idle();
      assert.equal(current.shell.draft.snapshot.value, "retry only after known refusal");
      assert.match(current.renderer.screen.captureText(), /Send failed/u);
      current.shell.submit();
      assert.equal(current.sent.length, 2, "known failure permits a new explicit attempt");
      current.shell.updateSnapshot(capture("history-2").snapshot);
      const stalePending = current.pending[1];
      assert.ok(stalePending);
      stalePending.resolve();
      await current.idle();
      assert.equal(
        current.shell.draft.snapshot.value,
        "retry only after known refusal",
        "changed history fences an otherwise identical execution",
      );
      current.shell.submit();
      assert.equal(current.sent.length, 3);
      const thirdFrame = current.sent[2];
      const uncertainPending = current.pending[2];
      assert.ok(thirdFrame);
      assert.ok(uncertainPending);
      const third = request(thirdFrame);
      uncertainPending.resolve({
        status: "reconciliation-required",
        sequenceId: third.sequenceId,
      });
      await current.idle();
      assert.match(current.renderer.screen.captureText(), /Admission uncertain/u);
      current.shell.updateSnapshot(capture("history-2", "generation-2").snapshot);
      current.shell.submit();
      await current.registry.getHandler("message.submit")?.(keyboardContext("message.submit"));
      await current.idle();
      assert.equal(
        current.sent.length,
        3,
        "unknown admission is not replayed or rebound to the new generation",
      );
      assert.equal(current.shell.draft.snapshot.value, "retry only after known refusal");
      assert.equal(request(thirdFrame).selectionRevision, JSON.stringify(execution));
    } finally {
      current.dispose();
    }
  });
}

void test("workspace composer actions cannot submit or expand behind profile and approval views", async () => {
  const initial = capture();
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([
      [
        execution.profileId,
        {
          status: "available" as const,
          definition: { id: execution.profileId, displayName: "Work", revision: "1", sections: {} },
        },
      ],
    ]),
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
  const sent: Uint8Array[] = [];
  const workspace = createClientWorkspace({
    initialSnapshot: initial.snapshot,
    initialSnapshotFrame: initial.frame,
    profilePeer: {
      ...createProfileEditorPeer(catalog, "composer-workspace"),
      async listReportedModels(): Promise<never> {
        assert.fail("composer interaction must not discover provider models");
      },
    },
    sendFrame: async (frame) => {
      sent.push(frame.slice());
    },
    requestResync: (reason) => assert.fail(reason),
  });
  const { renderer, registry } = renderNodeSpied(createElement(workspace.Frame), {
    viewport: { columns: 120, rows: 40 },
    actions: workspace.actions,
  });
  try {
    await renderer.user.idle();
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("textbox", { name: "Message input" }),
        )
      ).ok,
      true,
    );
    const text = "Large draft 資料\n".repeat(150);
    assert.equal((await renderer.user.paste(text)).ok, true);
    await renderer.user.idle();
    assert.ok(renderer.screen.getByRole("button", { name: "Expand message draft" }));
    const submit = mountedAction(registry, "message.submit");
    const expand = mountedAction(registry, "message.expand");
    for (const command of ["workspace.profiles", "workspace.approvals"]) {
      const showView = mountedAction(registry, command);
      await showView();
      await renderer.user.idle();
      if (command === "workspace.profiles")
        await waitForNativeWorkspace(
          workspace,
          renderer,
          () => renderer.screen.captureText().includes("ALL profile changes: none"),
          "loaded profile draft",
        );
      const before = renderer.screen.captureText();
      for (const hidden of ["message.submit", "message.expand", "message.collapse"])
        assert.equal(registry.getHandler(hidden), undefined, `${hidden} is refused when hidden`);
      await dispatchRefused(
        () => submit(),
        () => [sent.length, renderer.screen.captureText()],
      );
      await dispatchRefused(
        () => expand(),
        () => [sent.length, renderer.screen.captureText()],
      );
      await renderer.user.idle();
      assert.equal(renderer.screen.captureText(), before);
      assert.deepEqual(sent, []);
    }
    const showSession = mountedAction(registry, "workspace.session");
    await showSession();
    await renderer.user.idle();
    assert.ok(
      renderer.screen.getByRole("button", { name: "Expand message draft" }),
      "hidden expand/collapse did not mutate the draft view",
    );
    const currentExpand = mountedAction(registry, "message.expand");
    await currentExpand();
    await renderer.user.idle();
    assert.ok(renderer.screen.getByRole("textbox", { name: "Message input" }));
    assert.deepEqual(sent, []);
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "send" }))).ok,
      true,
    );
    await renderer.user.idle();
    assert.equal(sent.length, 1);
    const sentFrame = sent[0];
    assert.ok(sentFrame);
    assert.equal(request(sentFrame).payload.text, text);
    const liveSubmit = mountedAction(registry, "message.submit");
    const liveExpand = registry.getHandler("message.expand");
    workspace.receiveNotification(
      encodeRpcNotification("runtime.approval.pending", {
        approvalId: "approval-1",
        approvalBinding: "binding-1",
        execution,
        principal: { kind: "model", provider: "responses", model: "fixture-model" },
        grantId: "grant-1",
        path: "notes.txt",
        resourcePath: "/workspace/notes.txt",
        operation: "replace",
        expectedRevision: "revision-1",
        replacementDigest: "digest-1",
        replacement: "after",
      }),
    );
    await renderer.user.idle();
    assert.ok(workspace.getPendingApproval());
    await dispatchRefused(
      () => liveSubmit(),
      () => sent.length,
    );
    if (liveExpand)
      await dispatchRefused(
        () => liveExpand(keyboardContext("message.expand")),
        () => sent.length,
      );
    await renderer.user.idle();
    assert.equal(sent.length, 1, "pending file decision cannot trigger another admission");
  } finally {
    assert.equal(renderer.dispose().ok, true);
    workspace.dispose();
  }
});

void test("shell Send paints selected high-contrast action colors in expanded and collapsed drafts", async () => {
  const initial = capture();
  const sent: Uint8Array[] = [];
  let palette = {
    ...FULL_PALETTE,
    coral: "truecolor:123456",
    actionForeground: "truecolor:123456",
    contrast: "high" as const,
  };
  const shell = createRuntimeClientShell(
    initial.snapshot,
    async (frame) => {
      sent.push(frame.slice());
    },
    false,
    () => palette,
  );
  const { renderer } = renderViewSpied(shell.source, { viewport: { columns: 100, rows: 40 } });
  function assertSendPaint(background: string, foreground: string): void {
    const bounds = renderer.screen.getByRole("button", { name: "send" }).node?.bounds;
    assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
    const spans = renderer.frame.spans.filter(
      (span) =>
        span.row >= bounds.row &&
        span.row < bounds.row + bounds.height &&
        span.startColumn < bounds.column + bounds.width &&
        span.startColumn + span.width > bounds.column &&
        span.text.trim().length > 0,
    );
    assert.ok(spans.length > 0);
    assert.match(spans.map(({ text }) => text).join(""), /send/iu);
    for (const span of spans) {
      const style = renderer.frame.styles.find(({ id }) => id === span.styleId);
      assert.ok(style);
      assert.equal(style.background, background);
      // The label takes the action foreground; a collapsed draft's bordered Send draws its border
      // in the fill colour so the edge reads as part of the button.
      assert.equal(style.foreground, /[─│╭╮╰╯]/u.test(span.text) ? background : foreground);
    }
  }
  try {
    await renderer.user.idle();
    assertSendPaint("truecolor:123456", "truecolor:ffffff");
    const text = "Selected profile draft 資料\n".repeat(100);
    shell.draft.setValue(text);
    await renderer.user.idle();
    assert.ok(renderer.screen.getByRole("button", { name: "Expand message draft" }));
    assertSendPaint("truecolor:123456", "truecolor:ffffff");
    palette = { ...palette, coral: "truecolor:ffffff" };
    shell.updateSnapshot(initial.snapshot);
    await renderer.user.idle();
    assertSendPaint("truecolor:ffffff", "truecolor:000000");
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name: "Expand message draft" }),
        )
      ).ok,
      true,
    );
    await renderer.user.idle();
    assertSendPaint("truecolor:ffffff", "truecolor:000000");
    assert.deepEqual(sent, []);
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "send" }))).ok,
      true,
    );
    await renderer.user.idle();
    assert.equal(sent.length, 1);
    const sentFrame = sent[0];
    assert.ok(sentFrame);
    assert.equal(request(sentFrame).payload.text, text);
    assert.equal(shell.draft.snapshot.value, "");
  } finally {
    assert.equal(renderer.dispose().ok, true);
    shell.dispose();
  }
});

function admitted(submissionId: string, historyId = "history-1", profileId = execution.profileId) {
  const base = capture(historyId);
  const event = new TextEncoder().encode(
    `${JSON.stringify({
      kind: "event",
      version: { major: 1, minor: 0 },
      identity: base.snapshot.projection.identity,
      cursor: "1",
      event: {
        kind: "submission.accepted",
        clientId: "client-1",
        submissionId,
        disposition: "started",
        execution: {
          ...execution,
          profileId,
          runId: "admitted-run",
          generation: "admitted-generation",
        },
      },
    })}\n`,
  );
  const result = replayEventProjection(base.frame, [event]);
  if (result.status !== "applied") throw new Error("invalid admission fixture");
  return { ...base.snapshot, projection: result.projection };
}

void test("trusted matching admission clears the sent draft before a deferred turn response without clearing the next draft", async () => {
  const current = fixture();
  try {
    await current.idle();
    current.shell.draft.setValue("original prompt");
    current.shell.submit();
    const sent = current.sent[0];
    const response = current.pending[0];
    assert.ok(sent);
    assert.ok(response);
    request(sent);
    current.shell.updateSnapshot(admitted("foreign-submission"));
    await current.idle();
    assert.equal(current.shell.draft.snapshot.value, "original prompt");
    // The prior foreign active execution changed selection; use a fresh request owner for the permitted control.
  } finally {
    current.dispose();
  }
  const accepted = fixture();
  try {
    await accepted.idle();
    accepted.shell.draft.setValue("original prompt");
    accepted.shell.submit();
    const frame = accepted.sent[0];
    const response = accepted.pending[0];
    assert.ok(frame);
    assert.ok(response);
    const submitted = request(frame);
    accepted.shell.updateSnapshot(admitted(submitted.sequenceId));
    await accepted.idle();
    assert.equal(accepted.shell.draft.snapshot.value, "");
    assert.doesNotMatch(accepted.renderer.screen.captureText(), /Sending message/u);
    await accepted.focus();
    assert.equal((await accepted.renderer.user.text("next independent draft")).ok, true);
    await accepted.idle();
    accepted.shell.submit();
    assert.equal(accepted.sent.length, 1, "unsettled turn request is not duplicated");
    response.resolve();
    await accepted.idle();
    assert.equal(accepted.shell.draft.snapshot.value, "next independent draft");
    assert.equal(submitted.selectionRevision, JSON.stringify(execution));
    assert.equal(submitted.payload.text, "original prompt");
  } finally {
    accepted.dispose();
  }
});

for (const presentation of ["full", "minimal"] as const) {
  void test(`${presentation} draft content edits away and back survive admission and RPC settlement while untouched drafts clear`, async () => {
    for (const viaProjection of [true, false]) {
      for (const edited of [true, false]) {
        const current = fixture(presentation);
        try {
          await current.idle();
          current.shell.draft.setValue("same bytes");
          current.shell.submit();
          const frame = current.sent[0];
          const response = current.pending[0];
          assert.ok(frame);
          assert.ok(response);
          if (edited) {
            current.shell.draft.setValue("different draft");
            current.shell.draft.setValue("same bytes");
            current.shell.draft.setSelection(2, 5);
          } else {
            current.shell.draft.setSelection(1, 3);
            assert.equal((await current.renderer.user.resize({ columns: 80, rows: 36 })).ok, true);
          }
          if (viaProjection) current.shell.updateSnapshot(admitted(request(frame).sequenceId));
          else response.resolve();
          await current.idle();
          assert.equal(
            current.shell.draft.snapshot.value,
            edited ? "same bytes" : "",
            `${viaProjection ? "projection" : "RPC"} settlement must respect content-edit identity`,
          );
          if (edited) {
            assert.equal(current.shell.draft.snapshot.cursor, 5);
            assert.equal(current.shell.draft.snapshot.selectionStart, 2);
            assert.equal(current.shell.draft.snapshot.selectionEnd, 5);
          }
          if (viaProjection) {
            current.shell.draft.setValue("same bytes");
            response.resolve();
            await current.idle();
            assert.equal(
              current.shell.draft.snapshot.value,
              "same bytes",
              "late RPC must not clear a new draft with identical bytes",
            );
          }
          assert.equal(current.sent.length, 1);
        } finally {
          current.dispose();
        }
      }
    }
  });
}

function composerWorkspace(
  presentationMode: "full" | "minimal",
  preferences: Pick<WorkspaceUiOptions, "submitKey" | "composerHeight"> = {},
  overrides: Partial<
    Pick<ClientWorkspaceOptions, "sendFrame" | "nextDestinationForProfile" | "pluginClient">
  > = {},
) {
  const initial = capture();
  const catalog = new ProfileDraftCatalog({
    profiles: new Map([
      [
        execution.profileId,
        {
          status: "available" as const,
          definition: {
            id: execution.profileId,
            displayName: "Work",
            revision: "1",
            sections: {},
          },
        },
      ],
    ]),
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
  const sent: Uint8Array[] = [];
  const workspace = createClientWorkspace({
    initialSnapshot: initial.snapshot,
    initialSnapshotFrame: initial.frame,
    profilePeer: {
      ...createProfileEditorPeer(catalog, `submit-key-${presentationMode}`),
      async listReportedModels(): Promise<never> {
        assert.fail("composer interaction must not discover provider models");
      },
    },
    sendFrame: async (frame) => {
      sent.push(frame.slice());
    },
    requestResync: (reason) => assert.fail(reason),
    presentationMode,
    submitKey: preferences.submitKey ?? "control-enter",
    ...(preferences.composerHeight === undefined
      ? {}
      : { composerHeight: preferences.composerHeight }),
    ...overrides,
  });
  const { renderer, registry } = renderNodeSpied(createElement(workspace.Frame), {
    viewport: { columns: 120, rows: 40 },
    actions: workspace.actions,
  });
  return { workspace, renderer, registry, sent };
}

for (const presentation of ["full", "minimal"] as const) {
  void test(`${presentation} workspace large Unicode paste stays literal during streaming and sends once`, async () => {
    const invoked: unknown[] = [];
    const { workspace, renderer, registry, sent } = composerWorkspace(
      presentation,
      { submitKey: "enter" },
      {
        pluginClient: {
          subscribeContributions: async (_params, listener) => {
            listener({
              snapshot: {
                identity: {
                  runtimeId: "runtime-1",
                  historyId: "history-1",
                  sessionId: "session-1",
                },
                cursor: { streamId: "composer-commands", sequence: "1" },
                registryRevision: "registry-1",
                configRevision: "revision-1",
                records: [
                  {
                    key: {
                      origin: "fixture",
                      packageId: "review",
                      contributionId: "review",
                      generation: "generation-1",
                    },
                    package: {
                      origin: "fixture",
                      id: "review",
                      digest: "review",
                      version: { major: 1, minor: 0, patch: 0 },
                    },
                    registrationId: "review-command",
                    revision: "review-1",
                    state: "eligible",
                    descriptor: {
                      kind: "command",
                      contributionId: "review",
                      name: "review",
                      description: "Review pasted text",
                      placement: { surface: "command-palette", position: 0 },
                      handler: {
                        id: "review",
                        inputContract: "json-v1",
                        outputContract: "json-v1",
                      },
                    },
                  },
                ],
                deliveries: [],
              },
              viewBindings: [],
            });
            return async () => {};
          },
          invokePluginCommand: async (params) => {
            invoked.push(params);
            return {
              status: "admitted",
              operationId: "review-operation",
              invocationId: "review-invocation",
            };
          },
          pluginViewAction: async () => assert.fail("paste must not invoke a plugin view"),
        },
      },
    );
    const text = "資料 👩🏽‍💻 e\u0301 — pasted notes\n/review never execute pasted lines\n".repeat(64);
    try {
      await renderer.user.idle();
      await mountedAction(registry, "workspace.session")();
      await renderer.user.idle();
      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("textbox", { name: "Message input" }),
          )
        ).ok,
        true,
      );
      assert.equal((await renderer.user.paste(text)).ok, true);
      await renderer.user.idle();
      assert.ok(renderer.screen.getByRole("button", { name: "Expand message draft" }));
      assert.deepEqual(sent, []);
      assert.deepEqual(invoked, []);
      for (const columns of [58, 100, 42, 120]) {
        const next = capture("history-1", "generation-1", `Streaming at ${columns} columns`);
        workspace.updateSnapshot(next.snapshot, next.frame, undefined, undefined);
        assert.equal((await renderer.user.resize({ columns, rows: 40 })).ok, true);
        await renderer.user.idle();
        assert.match(renderer.screen.captureText(), /Streaming at/u);
        assert.ok(renderer.screen.getByRole("button", { name: "Expand message draft" }));
        assert.deepEqual(sent, []);
        assert.deepEqual(invoked, [], "slash-looking pasted lines are not command invocations");
      }
      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("button", { name: "Expand message draft" }),
          )
        ).ok,
        true,
      );
      await renderer.user.idle();
      assert.deepEqual(sent, [], "expanding a paste must not submit");
      assert.equal(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "send" }))).ok,
        true,
      );
      await renderer.user.idle();
      assert.equal(sent.length, 1, "one explicit Send makes exactly one client call");
      const frame = sent[0];
      assert.ok(frame);
      assert.equal(request(frame).payload.text, text);
      assert.deepEqual(invoked, []);
    } finally {
      assert.equal(renderer.dispose().ok, true);
      workspace.dispose();
    }
  });
}

void test("submission key option reaches both presentation composers", async () => {
  for (const presentationMode of ["full", "minimal"] as const) {
    const { workspace, renderer, registry, sent } = composerWorkspace(presentationMode);
    const idle = async (): Promise<void> => {
      await Promise.resolve();
      await renderer.user.idle();
    };
    const submissions = (): Uint8Array[] =>
      sent.filter((frame) => {
        const envelope = parseRpcEnvelope(frame);
        return envelope.kind === "request" && envelope.method === "client.session.submit";
      });

    try {
      await idle();
      await mountedAction(registry, "workspace.session")();
      await idle();
      assert.ok(renderer.screen.captureText().includes("Ctrl+Enter sends"));
      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("textbox", { name: "Message input" }),
          )
        ).ok,
        true,
      );
      assert.equal((await renderer.user.text("first ")).ok, true);
      assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
      await idle();
      assert.deepEqual(submissions(), []);
      assert.equal((await renderer.user.text("second 資料")).ok, true);
      await idle();
      const exactDraft = "first \nsecond 資料";
      assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] })).ok, true);
      await idle();
      const firstSubmission = submissions()[0];
      assert.ok(firstSubmission);
      const submitted = request(firstSubmission);
      assert.equal(submitted.payload.text, exactDraft);
      assert.equal(submitted.selectionRevision, JSON.stringify(execution));
      assert.equal(submissions().length, 1);

      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("textbox", { name: "Message input" }),
          )
        ).ok,
        true,
      );
      assert.equal((await renderer.user.text("pointer send")).ok, true);
      await idle();
      assert.equal(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "send" }))).ok,
        true,
      );
      await idle();
      const pointerSubmission = submissions()[1];
      assert.ok(pointerSubmission);
      assert.equal(request(pointerSubmission).payload.text, "pointer send");
      assert.equal(submissions().length, 2);

      workspace.disconnect();
      await idle();
      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("textbox", { name: "Message input" }),
          )
        ).ok,
        true,
      );
      assert.equal((await renderer.user.text("disconnected draft")).ok, true);
      await idle();
      assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] })).ok, true);
      await idle();
      assert.equal(submissions().length, 2);
      assert.ok(renderer.screen.captureText().includes("Disconnected"));
    } finally {
      assert.equal(renderer.dispose().ok, true);
      workspace.dispose();
    }
  }
});

void test("queued acknowledgment clears only the submitted draft and permits another message", async () => {
  const captured = capture();
  const requests: Uint8Array[] = [];
  const shell = createRuntimeClientShell(captured.snapshot, async (frame) => {
    requests.push(frame);
    return { status: "admitted", sequenceId: request(frame).sequenceId };
  });
  const { renderer } = renderViewSpied(shell.source, { viewport: { columns: 100, rows: 40 } });
  try {
    shell.draft.setValue("first queued message");
    shell.submit();
    await renderer.user.idle();
    assert.equal(shell.draft.snapshot.value, "");
    shell.draft.setValue("second queued message");
    shell.submit();
    shell.draft.setValue("newer unsubmitted draft");
    await renderer.user.idle();
    assert.equal(shell.draft.snapshot.value, "newer unsubmitted draft");
    assert.deepEqual(
      requests.map((frame) => request(frame).payload.text),
      ["first queued message", "second queued message"],
    );
  } finally {
    assert.ok(renderer.dispose().ok);
    shell.dispose();
  }
});

void test("composer row cap rejects invalid launch values", () => {
  const base = ["--state-directory", "/tmp/sypi-composer-cap-state"];
  for (const value of ["0", "-1", "1.5", "NaN", "Infinity", "9007199254740992", "rows"])
    assert.throws(() => parsePrivateNativeArguments([...base, "--composer-max-rows", value]));
  assert.throws(() => parsePrivateNativeArguments([...base, "--composer-max-rows"]));
  assert.throws(() =>
    parsePrivateNativeArguments([...base, "--composer-max-rows", "2", "--composer-max-rows", "6"]),
  );
});

void test(
  "configured composer row caps preserve drafts across narrow resize in both modes",
  { timeout: 40_000 },
  async () => {
    for (const [mode, cap] of [
      ["full", 2],
      ["minimal", 6],
    ] as const) {
      const preferences = parsePrivateNativeArguments([
        "--state-directory",
        "/tmp/sypi-composer-cap-state",
        "--submit-key",
        "control-enter",
        "--composer-max-rows",
        String(cap),
      ]);
      const { workspace, renderer, sent } = composerWorkspace(mode, preferences);
      const draft =
        "draft row 1\ndraft row 2\ndraft row 3\ndraft row 4\ndraft row 5\ndraft row 6\ndraft row 7\ndraft row 8";
      try {
        await renderer.user.idle();
        assert.equal(
          (
            await renderer.user.clickTarget(
              renderer.screen.getByRole("textbox", { name: "Message input" }),
            )
          ).ok,
          true,
        );
        assert.equal((await renderer.dispatchPaste(draft)).ok, true);
        await renderer.user.idle();
        for (const viewport of [
          { columns: 120, rows: 40 },
          { columns: 50, rows: 30 },
          { columns: 120, rows: 40 },
        ]) {
          assert.equal((await renderer.dispatchResize(viewport)).ok, true);
          await renderer.user.idle();
          const editor = renderer.screen.getByRole("textbox", { name: "Message input" });
          assert.equal(editor.node?.value, draft);
          const editorBounds = editor.node?.bounds;
          assert.ok(editorBounds);
          assert.equal(editorBounds.height, cap, renderer.screen.captureText());
          assert.ok(editorBounds.row + editorBounds.height <= viewport.rows);
          assert.equal((await renderer.user.clickTarget(editor)).ok, true);
          assert.equal(
            (await renderer.user.keyboard({ key: "End", modifiers: ["ctrl"] })).ok,
            true,
          );
          await renderer.user.idle();
          assert.match(renderer.screen.captureText(), /draft row 8/u);
          assert.equal(
            (await renderer.user.keyboard({ key: "Home", modifiers: ["ctrl"] })).ok,
            true,
          );
          await renderer.user.idle();
          assert.match(renderer.screen.captureText(), /draft row 1/u);
          const send = renderer.screen.getByRole("button", { name: "send" });
          const sendBounds = send.node?.bounds;
          assert.ok(sendBounds && sendBounds.row + sendBounds.height <= viewport.rows);
          for (let tabs = 0; tabs < 12 && renderer.screen.queryFocused() !== send.nodeId; tabs++)
            assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
          assert.equal(renderer.screen.queryFocused(), send.nodeId);
          assert.equal(
            renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
            draft,
          );
          assert.deepEqual(sent, []);
        }
      } finally {
        assert.equal(renderer.dispose().ok, true);
        workspace.dispose();
      }
    }
  },
);

void test("next message destination change is disclosed before history is sent", async () => {
  for (const mode of ["full", "minimal"] as const) {
    const destination: PrivateNextDestination = {
      profileId: execution.profileId,
      status: "configured",
      family: "responses",
      model: "model-a",
    };
    const switched: PrivateNextDestination = {
      ...destination,
      family: "messages",
      model: "model-b",
    };
    const unknown: PrivateNextDestination = { profileId: execution.profileId, status: "unknown" };
    let current: PrivateNextDestination = destination;
    const submitted: string[] = [];
    let release: (() => void) | undefined;
    const { workspace, renderer, registry } = composerWorkspace(
      mode,
      {},
      {
        nextDestinationForProfile: (profileId) =>
          profileId === execution.profileId ? current : undefined,
        sendFrame: async (frame) => {
          const params = request(frame);
          submitted.push(params.payload.text);
          if (params.payload.text === "delayed")
            await new Promise<void>((resolve) => {
              release = resolve;
            });
          return { status: "admitted", sequenceId: params.sequenceId };
        },
      },
    );
    const notice =
      /Next message switches from Responses · model-a to Messages · model-b; this conversation's history is sent to it/u;
    const flat = () => renderer.screen.captureText().replace(/\s+/gu, " ");
    // A resize to the current size renders nothing, so alternate widths to force a render.
    let wide = false;
    const rerender = async () => {
      wide = !wide;
      assert.equal(
        (await renderer.dispatchResize({ columns: wide ? 160 : 161, rows: 40 })).ok,
        true,
      );
      await renderer.user.idle();
    };
    const send = async (text: string) => {
      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("textbox", { name: "Message input" }),
          )
        ).ok,
        true,
      );
      assert.equal((await renderer.user.text(text)).ok, true);
      assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] })).ok, true);
      await Promise.resolve();
      await renderer.user.idle();
    };
    try {
      current = switched;
      await rerender();
      // No admission from this client yet: there is no prior destination to compare.
      assert.doesNotMatch(flat(), /Next message switches/u);
      current = destination;
      await rerender();
      await send("first request");
      await rerender();
      assert.doesNotMatch(flat(), /Next message switches/u);
      current = switched;
      await rerender();
      assert.match(flat(), notice);
      // Other workspace pages do not describe this conversation's next request.
      await registry.getHandler("workspace.recorded-identities")?.(
        keyboardContext("workspace.recorded-identities"),
      );
      await rerender();
      assert.doesNotMatch(flat(), /Next message switches/u);
      await registry.getHandler("workspace.session")?.(keyboardContext("workspace.session"));
      await rerender();
      assert.match(flat(), notice);
      // The destination used is the one shown at submission, even if it changes before acknowledgment.
      current = destination;
      await rerender();
      await send("delayed");
      current = switched;
      release?.();
      await Promise.resolve();
      await renderer.user.idle();
      await rerender();
      assert.match(flat(), notice);
      // An admission whose destination was unknown leaves nothing truthful to compare.
      current = unknown;
      await rerender();
      await send("unknown destination");
      current = switched;
      await rerender();
      assert.doesNotMatch(flat(), /Next message switches/u);
      assert.deepEqual(submitted, ["first request", "delayed", "unknown destination"]);
    } finally {
      assert.equal(renderer.dispose().ok, true);
      workspace.dispose();
    }
  }
});

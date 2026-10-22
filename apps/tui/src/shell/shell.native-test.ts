import assert from "node:assert/strict";
import test from "node:test";

import { testRender } from "@sytui/testing";
import {
  replayEventProjection,
  type EventProjection,
  type LifecycleEvent,
} from "../../../../packages/protocol/src/event-contract.ts";
import {
  parseRpcEnvelope,
  type RpcCallEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import {
  createRuntimeClientShell,
  type RuntimeClientSnapshot,
  type RuntimeTranscriptEntry,
} from "./shell.tsx";
import { prepareFullPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

const history = { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" };
const firstExecution: ExecutionIdentity = {
  profileId: "profile-1",
  runId: "run-1",
  generation: "generation-1",
  configRevision: "revision-1",
};
const secondExecution: ExecutionIdentity = {
  profileId: "profile-2",
  runId: "run-2",
  generation: "generation-2",
  configRevision: "revision-2",
};

function projection(events: readonly LifecycleEvent[]): EventProjection {
  const encoder = new TextEncoder();
  const snapshot = encoder.encode(
    `${JSON.stringify({
      kind: "snapshot",
      version: { major: 1, minor: 0 },
      identity: history,
      cursor: "0",
      state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "unknown" },
      recent: [],
    })}\n`,
  );
  const frames = events.map((event, index) =>
    encoder.encode(
      `${JSON.stringify({
        kind: "event",
        version: { major: 1, minor: 0 },
        identity: history,
        cursor: String(index + 1),
        event,
      })}\n`,
    ),
  );
  const result = replayEventProjection(snapshot, frames);
  if (result.status !== "applied") throw new Error(`projection rejected: ${result.status}`);
  return result.projection;
}

function runtimeProjection(
  execution: ExecutionIdentity,
  includeApproval: boolean,
): EventProjection {
  const events: LifecycleEvent[] = [
    {
      kind: "submission.accepted",
      clientId: "client-1",
      submissionId: `submission-${execution.runId}`,
      disposition: "started",
      execution,
    },
  ];
  if (includeApproval) {
    events.push({
      kind: "approval.waiting",
      clientId: "client-1",
      approvalId: "approval-1",
      submissionId: `submission-${execution.runId}`,
      execution,
    });
  }
  events.push({
    kind: "submission.accepted",
    clientId: "client-1",
    submissionId: `queued-${execution.profileId}`,
    disposition: "queued",
    execution: { ...execution, runId: `queued-${execution.profileId}` },
  });
  events.push({ kind: "runtime.quiescence", state: "active" });
  return projection(events);
}

function requestFrom(frame: Uint8Array): RpcCallEnvelope {
  const request = parseRpcEnvelope(frame);
  assert.equal(request.kind, "request");
  return request;
}

function objectRecord(value: unknown): Record<string, unknown> {
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function assertCapturedExecution(
  frame: Uint8Array,
  expected: ExecutionIdentity,
  expectedText: string,
): void {
  const request = requestFrom(frame);
  assert.equal(request.method, "client.session.submit");
  const params = objectRecord(request.params);
  assert.equal(params["selectionRevision"], JSON.stringify(expected));
  const payload = objectRecord(params["payload"]);
  assert.equal(payload["text"], expectedText);
}

function assertVisibleContext(frame: string, label: string, value: string): void {
  const lines = frame
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  const start = lines.findIndex((line) => line.includes(label));
  assert.notEqual(start, -1, `missing visible ${label} label`);
  assert.ok(
    lines.slice(start, start + 4).some((line) => line.includes(value)),
    `missing visible ${value} beside ${label}`,
  );
}

// Runtime context sits behind a details dialog; assert its fields while the dialog is open.
async function inContextDetails(
  renderer: ReturnType<typeof testRender>,
  inspect: (frame: string) => void,
): Promise<void> {
  const open = await renderer.user.clickTarget(
    renderer.screen.getByRole("button", { name: "Runtime context details" }),
  );
  assert.equal(open.ok, true);
  await renderer.user.idle();
  assert.ok(renderer.screen.getByRole("dialog", { name: "Runtime context details" }));
  inspect(renderer.screen.captureText());
  const close = await renderer.user.clickTarget(
    renderer.screen.getByRole("button", { name: "Close runtime context details" }),
  );
  assert.equal(close.ok, true);
  await renderer.user.idle();
  assert.equal(renderer.screen.queryByRole("dialog", { name: "Runtime context details" }), null);
}

function visibleColumn(frame: string, text: string): number {
  const line = frame.split(/\r?\n/u).find((row) => row.includes(text));
  assert.ok(line, `missing visible cell text: ${text}`);
  return line.indexOf(text);
}

function normalizedFrame(frame: string): string {
  return frame.replace(/\s+/gu, " ");
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

void test("client draft survives runtime events and disconnection", async (testContext) => {
  const draftText = "draft";
  const initialTranscript: readonly RuntimeTranscriptEntry[] = [
    {
      id: "assistant-1",
      kind: "assistant",
      status: "running",
      title: "assistant",
      content: "Runtime-owned answer",
    },
  ];
  const initial: RuntimeClientSnapshot = {
    connection: "connected",
    selectionRevision: JSON.stringify(firstExecution),
    profile: { id: "profile-1", label: "Work" },
    projection: runtimeProjection(firstExecution, true),
    transcript: initialTranscript,
  };
  const requests: Uint8Array[] = [];
  const pending: ReturnType<typeof deferred>[] = [];
  const shell = createRuntimeClientShell(initial, (frame) => {
    requests.push(frame.slice());
    const wait = deferred();
    pending.push(wait);
    return wait.promise;
  });
  const renderer = testRender(shell.source, {
    viewport: { columns: 40, rows: 32 },
    actions: { ...shell.actions, "message.submit": () => shell.submit() },
  });

  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(renderer.native.applied.columns, 40);
    const wideFrame = renderer.screen.captureText();
    assert.ok(
      normalizedFrame(wideFrame).includes("Runtime-owned answer"),
      `40-column native cell frame:\n${wideFrame}`,
    );
    await inContextDetails(renderer, (frame) => {
      assertVisibleContext(frame, "profile", "Work");
      assertVisibleContext(frame, "profile", "profile-1");
      assertVisibleContext(frame, "active run", "run-1");
      assertVisibleContext(frame, "generation", "generation-1");
      assert.ok(visibleColumn(frame, "Work") < 40);
    });
    assertVisibleContext(wideFrame, "1 pending", "approval-1");
    assertVisibleContext(wideFrame, "1 pending", "run run-1");
    assert.ok(visibleColumn(wideFrame, "Runtime-owned") < 40);
    assert.equal(renderer.screen.queryByRole("button", { name: /approve|install|grant/iu }), null);

    const editor = renderer.screen.getByRole("textbox", { name: "Message input" });
    const editorNodeId = editor.nodeId;
    assert.ok(editorNodeId);
    const click = await renderer.user.clickTarget(editor);
    const clickDiagnostic = click.ok
      ? undefined
      : JSON.stringify(
          {
            clickError: click.error,
            editor: {
              nodeId: editorNodeId,
              bounds: editor.node?.bounds ?? null,
            },
            frame: renderer.screen.captureText(),
            placements: renderer.output.rendered.layout.placements,
            editorPlacements: renderer.output.rendered.layout.placements.filter(
              ({ id }) => id === editorNodeId,
            ),
            hitRegions: renderer.output.rendered.hitRegions,
            editorHitRegions: renderer.output.rendered.hitRegions.filter(
              ({ ownerId, targetId }) =>
                ownerId.toString() === editorNodeId || targetId.toString() === editorNodeId,
            ),
            nativeGeometry: renderer.native.applied.geometry ?? renderer.native.geometry ?? null,
          },
          (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
          2,
        );
    assert.equal(click.ok, true, clickDiagnostic ?? "composer pointer target unavailable");
    assert.equal((await renderer.user.text(draftText)).ok, true);
    assert.equal(shell.draft.snapshot.value, draftText);
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
      draftText,
    );

    assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] })).ok, true);
    assert.equal(requests.length, 1);
    const firstRequest = requests[0];
    assert.ok(firstRequest);
    assertCapturedExecution(firstRequest, firstExecution, draftText);
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
      draftText,
    );

    const runtimeTranscript: readonly RuntimeTranscriptEntry[] = [
      ...initialTranscript,
      {
        id: "user-1",
        kind: "system",
        status: "completed",
        title: "user",
        content: draftText,
      },
    ];
    const changedProjection = projection([
      {
        kind: "submission.accepted",
        clientId: "client-1",
        submissionId: "submission-run-1",
        disposition: "started",
        execution: firstExecution,
      },
      {
        kind: "approval.waiting",
        clientId: "client-1",
        approvalId: "approval-1",
        submissionId: "submission-run-1",
        execution: firstExecution,
      },
      {
        kind: "runtime.quiescence",
        state: "active",
      },
      {
        kind: "submission.accepted",
        clientId: "client-1",
        submissionId: "submission-run-2",
        disposition: "started",
        execution: secondExecution,
      },
      {
        kind: "submission.accepted",
        clientId: "client-1",
        submissionId: "queued-profile-2",
        disposition: "queued",
        execution: { ...secondExecution, runId: "queued-profile-2" },
      },
    ]);
    shell.updateSnapshot({
      connection: "disconnected",
      profile: { id: "profile-2", label: "Research" },
      projection: changedProjection,
      transcript: runtimeTranscript,
    });
    await shell.source.whenIdle();
    assert.equal(shell.draft.snapshot.value, draftText);
    // The second send is still unacknowledged, so its status outranks the disconnection notice.
    assert.match(renderer.screen.captureText(), /Sending message/u);
    assert.match(renderer.screen.captureText(), /disconnected/u);
    await inContextDetails(renderer, (frame) => {
      assertVisibleContext(frame, "profile", "Research");
      assertVisibleContext(frame, "profile", "profile-2");
    });
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
      draftText,
    );
    assert.match(renderer.screen.captureText(), /^\s*draft\s*$/mu);

    const firstPending = pending[0];
    assert.ok(firstPending);
    firstPending.resolve();
    await shell.source.whenIdle();
    await renderer.user.idle();
    assert.equal(shell.draft.snapshot.value, draftText);
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
      draftText,
    );
    assert.match(renderer.screen.captureText(), /^\s*draft\s*$/mu);

    shell.updateSnapshot({
      connection: "connected",
      selectionRevision: JSON.stringify(secondExecution),
      profile: { id: "profile-2", label: "Research" },
      projection: changedProjection,
      transcript: runtimeTranscript,
    });
    await shell.source.whenIdle();

    const send = renderer.screen.getByRole("button", { name: "send" });
    assert.equal((await renderer.user.clickTarget(send)).ok, true);
    assert.equal(requests.length, 2);
    const secondRequest = requests[1];
    const secondPending = pending[1];
    assert.ok(secondRequest);
    assert.ok(secondPending);
    assertCapturedExecution(secondRequest, secondExecution, draftText);

    assert.equal((await renderer.user.resize({ columns: 20, rows: 32 })).ok, true);
    assert.equal(renderer.frame.columns, 20);
    assert.equal(renderer.native.applied.columns, 20);
    const compactFrame = renderer.screen.captureText();
    assert.match(compactFrame, /connected/u);
    assertVisibleContext(compactFrame, "1 pending", "approval-1");
    assertVisibleContext(compactFrame, "1 pending", "run run-1");
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
      draftText,
    );
    assert.match(compactFrame, /^\s*draft\s*$/mu);
    await inContextDetails(renderer, (frame) => {
      assertVisibleContext(frame, "profile", "Research");
      assertVisibleContext(frame, "profile", "profile-2");
      assertVisibleContext(frame, "active run", "run-2");
      assertVisibleContext(frame, "generation", "generation-2");
    });
    assert.equal(shell.draft.snapshot.value, draftText);
    secondPending.resolve();
    await shell.source.whenIdle();
    await renderer.user.idle();
    assert.equal(shell.draft.snapshot.value, "");
    assert.equal(renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value, "");
    // The runtime-owned entry stays in the transcript once the composer draft is consumed.
    assert.equal((await renderer.user.resize({ columns: 40, rows: 32 })).ok, true);
    assert.match(renderer.screen.captureText(), /^\s*draft\s*$/mu);
  } catch (cause) {
    const composer = renderer.screen.queryByRole("textbox", { name: "Message input" });
    const transcript = renderer.screen.queryByRole("region", { name: "runtime transcript" });
    const nodeIds = [composer?.nodeId, transcript?.nodeId].filter(
      (id): id is string => id !== null && id !== undefined,
    );
    const rendered = renderer.output.rendered;
    const editorPlacements = rendered.layout.placements.filter(({ id }) => nodeIds.includes(id));
    const editorHitRegions = rendered.hitRegions.filter(
      ({ ownerId, targetId }) =>
        nodeIds.includes(ownerId.toString()) || nodeIds.includes(targetId.toString()),
    );
    testContext.diagnostic(
      JSON.stringify(
        {
          failure: cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
          viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
          frame: renderer.screen.captureText(),
          composer: {
            nodeId: composer?.nodeId ?? null,
            name: composer?.node?.name ?? null,
            bounds: composer?.node?.bounds ?? null,
          },
          transcript: {
            nodeId: transcript?.nodeId ?? null,
            name: transcript?.node?.name ?? null,
            bounds: transcript?.node?.bounds ?? null,
          },
          layout: rendered.layout,
          editorPlacements,
          hitRegions: rendered.hitRegions,
          editorHitRegions,
          nativeGeometry: renderer.native.applied.geometry ?? renderer.native.geometry ?? null,
        },
        (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
        2,
      ),
    );
    throw cause;
  } finally {
    assert.equal(renderer.dispose().ok, true);
    shell.dispose();
  }

  assert.equal(renderer.snapshot.status, "disposed");
});

void test("wrapped transcript text stays beside the sidebar without losing characters", () => {
  const content =
    "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu";
  const initial: RuntimeClientSnapshot = {
    connection: "connected",
    selectionRevision: JSON.stringify(firstExecution),
    profile: { id: "profile-1", label: "Work" },
    projection: runtimeProjection(firstExecution, false),
    transcript: [{ id: "long", kind: "assistant", status: "running", title: "assistant", content }],
  };
  for (const [columns, rows] of [
    [120, 40],
    [80, 24],
  ] as const) {
    const shell = createRuntimeClientShell(initial, () => Promise.resolve());
    const renderer = testRender(shell.source, {
      viewport: { columns, rows },
      actions: {},
    });
    try {
      const lines = renderer.screen.captureText().split(/\r?\n/u);
      // The sidebar owns the first 20 cells; transcript text must be complete to its right.
      const column = lines
        .map((line) => line.slice(20))
        .join("")
        .replace(/\s+/gu, "");
      assert.ok(
        column.includes(content.replace(/\s+/gu, "")),
        `transcript lost characters at ${columns}x${rows}`,
      );
    } finally {
      renderer.dispose();
    }
  }
});

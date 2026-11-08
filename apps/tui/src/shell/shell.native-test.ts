import assert from "node:assert/strict";
import test from "node:test";

import type { testRender } from "@sytui/testing";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import {
  dispatchRefused,
  mountedAction,
  renderViewSpied,
} from "../../../../tests/helpers/action-spy.ts";
import { SESSION_RAIL_COMMANDS } from "./sessions-rail.tsx";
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
import type { RailCollapseOverride, SessionRailRow, WorkspaceRailsHost } from "./rails-host.ts";
import { prepareFullPresentation } from "../presentation/select.ts";
await prepareFullPresentation();

const history = {
  runtimeId: "runtime-1",
  historyId: "history-1",
  sessionId: "session-1",
};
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
      state: {
        submissions: [],
        completedStreams: [],
        waitingApprovals: [],
        runtime: "unknown",
      },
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
    renderer.screen.getByRole("button", {
      name: "Close runtime context details",
    }),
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
  const renderer = renderView(shell.source, {
    viewport: { columns: 40, rows: 32 },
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
    assert.equal(
      renderer.screen.queryByRole("button", {
        name: /approve|install|grant/iu,
      }),
      null,
    );

    const editor = renderer.screen.getByRole("textbox", {
      name: "Message input",
    });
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
    assert.match(renderer.screen.captureText(), /^[\s│]*draft[\s│]*$/mu);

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
    assert.match(renderer.screen.captureText(), /^[\s│]*draft[\s│]*$/mu);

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
    // The connected indicator moved to the app footer; only a lost connection is shown by the shell.
    assert.doesNotMatch(compactFrame, /disconnected/u);
    assertVisibleContext(compactFrame, "1 pending", "approval-1");
    assertVisibleContext(compactFrame, "1 pending", "run run-1");
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
      draftText,
    );
    assert.match(compactFrame, /^[\s│]*draft[\s│]*$/mu);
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
    assert.match(renderer.screen.captureText(), /^[\s│]*draft[\s│]*$/mu);
  } catch (cause) {
    const composer = renderer.screen.queryByRole("textbox", {
      name: "Message input",
    });
    const transcript = renderer.screen.queryByRole("region", {
      name: "runtime transcript",
    });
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
          viewport: {
            columns: renderer.frame.columns,
            rows: renderer.frame.rows,
          },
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
    transcript: [
      {
        id: "long",
        kind: "assistant",
        status: "running",
        title: "assistant",
        content,
      },
    ],
  };
  for (const [columns, rows, left, right] of [
    [120, 40, 28, 30],
    [80, 24, 20, 20],
  ] as const) {
    const shell = createRuntimeClientShell(initial, () => Promise.resolve());
    const renderer = renderView(shell.source, { viewport: { columns, rows } });
    try {
      const lines = renderer.screen.captureText().split(/\r?\n/u);
      // Sessions and Inspector own the outer cells; transcript text must be complete between them.
      // The conversation panel's rounded line border frames the transcript.
      const column = lines
        .map((line) => line.slice(left, columns - right))
        .join("")
        .replace(/[\s│╭╮╰╯─]+/gu, "");
      assert.ok(
        column.includes(content.replace(/\s+/gu, "")),
        `transcript lost characters at ${columns}x${rows}`,
      );
    } finally {
      renderer.dispose();
    }
  }
});

void test("workspace rails preserve composer approval and preferences across terminal sizes", async () => {
  const sidebar = {
    profileId: "profile-1",
    status: "ready" as const,
    basis: {
      savedRevision: "saved",
      builtinRevision: "builtin",
      configuredRevision: null,
      revisions: [],
    },
    localOverridePresent: true,
    provenance: {},
    warnings: [],
    value: {
      version: 1 as const,
      rails: {
        left: { width: 23, collapsed: false },
        right: { width: 27, collapsed: false },
      },
      modules: [
        {
          key: "core.runtime-context" as const,
          side: "left" as const,
          visible: true,
          position: 0,
          expanded: true,
        },
        {
          key: "core.approvals" as const,
          side: "right" as const,
          visible: true,
          position: 0,
          expanded: true,
        },
      ],
    },
  };
  const original = structuredClone(sidebar);
  const shell = createRuntimeClientShell(
    {
      connection: "connected",
      profile: { id: "profile-1", label: "Work" },
      projection: runtimeProjection(firstExecution, true),
      transcript: [
        {
          id: "history",
          kind: "assistant",
          status: "running",
          content: "Retained conversation",
        },
      ],
      selectionRevision: JSON.stringify(firstExecution),
    },
    async () => {
      throw new Error("Resizing must not submit a request");
    },
    false,
    undefined,
    "full",
    {},
    () => ({
      producer: { epoch: "native-rails", sequence: 1 },
      state: sidebar,
    }),
  );
  const renderer = renderView(shell.source, {
    viewport: { columns: 120, rows: 40 },
  });
  try {
    for (const viewport of [
      { columns: 120, rows: 40 },
      { columns: 40, rows: 16 },
      { columns: 60, rows: 24 },
      { columns: 80, rows: 24 },
      { columns: 120, rows: 40 },
    ]) {
      assert.ok((await renderer.user.resize(viewport)).ok);
      await renderer.user.idle();
      const detail = `${viewport.columns}x${viewport.rows}\n${renderer.screen.captureText()}`;
      const composer = renderer.screen.getByRole("textbox", {
        name: "Message input",
      });
      const bounds = composer.node?.bounds;
      assert.ok(bounds && bounds.width > 0 && bounds.height > 0, detail);
      assert.ok(
        bounds.column >= 0 &&
          bounds.row >= 0 &&
          bounds.column + bounds.width <= viewport.columns &&
          bounds.row + bounds.height <= viewport.rows,
        detail,
      );
      const clicked = await renderer.user.clickTarget(composer);
      assert.ok(clicked.ok && clicked.value.handled, detail);
      renderer.screen.assertFocus(composer.nodeId);
      if (viewport.columns === 120 && composer.node?.value) {
        assert.equal(composer.node.value, "Retained draft", detail);
      }
      assert.ok((await renderer.user.fill("Retained draft")).ok, detail);
      assert.match(renderer.screen.captureText(), /approval-1/u);
      const approval = renderer.screen.getByRole("region", {
        name: "approvals",
      }).node?.bounds;
      assert.ok(approval && approval.width > 0 && approval.height > 0, detail);
      assert.ok(
        approval.column >= 0 &&
          approval.row >= 0 &&
          approval.column + approval.width <= viewport.columns &&
          approval.row + approval.height <= viewport.rows,
        detail,
      );
      if (viewport.columns === 120) {
        // Sessions (23) on the left; runtime context and approvals share the 27-column Inspector.
        const runtime = renderer.screen.getByRole("region", {
          name: "runtime context",
        }).node?.bounds;
        assert.ok(runtime && runtime.column >= viewport.columns - 27, detail);
        assert.equal(runtime.width, approval.width, detail);
        assert.ok(approval.column >= viewport.columns - 27, detail);
        assert.match(renderer.screen.captureText(), /Sessions/u, detail);
        assert.match(renderer.screen.captureText(), /Inspector/u, detail);
        assert.ok(
          bounds.column >= 23 && bounds.column + bounds.width <= viewport.columns - 27,
          detail,
        );
      } else if (viewport.columns === 40) {
        assert.equal(
          renderer.screen.queryByRole("region", { name: "runtime context" }),
          null,
          detail,
        );
        // The composer column carries `px-1`, which now takes effect.
        assert.equal(bounds.column, 1, detail);
        assert.ok(
          renderer.screen.getByRole("button", {
            name: "Runtime context details",
          }).node?.bounds,
          detail,
        );
      } else if (viewport.columns === 80) {
        // 80x24 keeps both rails; the full runtime card would push Approvals off the Inspector.
        assert.equal(
          renderer.screen.queryByRole("region", { name: "runtime context" }),
          null,
          detail,
        );
        assert.ok(
          renderer.screen.getByRole("button", { name: "Runtime context details" }).node?.bounds,
          detail,
        );
        assert.ok(approval.column > viewport.columns / 2, detail);
      } else {
        // 60 columns keep one 20-column Sessions rail; the modules fall back to the content column.
        assert.equal(
          renderer.screen.queryByRole("region", { name: "runtime context" }),
          null,
          detail,
        );
        assert.ok(
          renderer.screen.getByRole("button", {
            name: "Runtime context details",
          }).node?.bounds,
          detail,
        );
        assert.equal(bounds.column, 21, detail);
        assert.ok(approval.column >= 20, detail);
      }
      assert.deepEqual(sidebar, original);
    }
  } finally {
    assert.equal(renderer.dispose().ok, true);
    shell.dispose();
  }
});

void test("Sessions and Inspector rails list real data, dispatch fresh commands and collapse", async () => {
  const opened: string[] = [];
  const collapsed: [string, boolean][] = [];
  let searches = 0;
  let selectedSession = "b";
  let transcript = "Beta transcript";
  let rows: readonly SessionRailRow[] | undefined = [
    { key: "a", title: "Alpha", pinned: true, selected: false },
    { key: "b", title: "Beta", pinned: false, selected: true },
    { key: "c", title: "Gamma", pinned: false, selected: false },
  ];
  let override: RailCollapseOverride = {};
  const host: WorkspaceRailsHost = {
    sessions: {
      rows: () => rows,
      openSession: (key) => {
        opened.push(key);
        selectedSession = key;
        transcript = `${key} transcript`;
      },
      searchSessions: () => void searches++,
      customizeSidebar: () => undefined,
    },
    railCollapsed: () => override,
    setRailCollapsed: (side, value) => void collapsed.push([side, value]),
  };
  const shell = createRuntimeClientShell(
    {
      connection: "connected",
      profile: { id: "profile-1", label: "Work" },
      projection: runtimeProjection(firstExecution, false),
      transcript: [
        {
          id: "e1",
          kind: "tool",
          status: "completed",
          content: "src/a.ts · +3 / -1 · collapsed diff",
        },
        {
          id: "e2",
          kind: "tool",
          status: "completed",
          content: "src/a.ts · +1 / -0 · collapsed diff",
        },
      ],
      selectionRevision: JSON.stringify(firstExecution),
    },
    () => Promise.resolve(),
    false,
    undefined,
    "full",
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    host,
  );
  const { renderer, registry } = renderViewSpied(shell.source, {
    viewport: { columns: 120, rows: 40 },
  });
  try {
    const frame = renderer.screen.captureText();
    assert.match(frame, /Sessions\s+3/u);
    assert.match(frame, /Pinned/u);
    assert.match(frame, /Recent/u);
    assert.match(frame, /Alpha/u);
    assert.match(frame, /▌.*Beta|Beta/u);
    assert.match(frame, /Inspector/u);
    assert.match(frame, /Changes\s+1 file/u);
    assert.match(frame, /src\/a\.ts\s+\+4\s+−1/u);
    assert.doesNotMatch(frame, /Tasks/u);

    const gamma = mountedAction(registry, SESSION_RAIL_COMMANDS.open("c"));
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Gamma" }))).ok,
      true,
    );
    assert.deepEqual(opened, ["c"]);
    assert.equal(selectedSession, "c");
    assert.equal(transcript, "c transcript");
    assert.equal(
      (
        await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name: "Search sessions" }),
        )
      ).ok,
      true,
    );
    assert.equal(searches, 1);
    await mountedAction(registry, SESSION_RAIL_COMMANDS.open("a"))();
    assert.equal(selectedSession, "a");
    assert.equal(transcript, "a transcript");

    // A row that left the catalogue has no command any more: the stale target is refused.
    rows = [{ key: "a", title: "Alpha", pinned: true, selected: false }];
    shell.source.invalidate();
    await shell.source.whenIdle();
    assert.equal(renderer.screen.queryByRole("button", { name: "Gamma" }), null);
    await dispatchRefused(gamma, () => ({ selectedSession, transcript, opened }));
    assert.equal(selectedSession, "a");
    assert.equal(transcript, "a transcript");
    assert.deepEqual(opened, ["c", "a"]);

    // Group header collapses its rows without touching the host.
    await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Pinned sessions" }),
    );
    await shell.source.whenIdle();
    assert.equal(renderer.screen.queryByRole("button", { name: "Alpha" }), null);

    await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Collapse sessions" }),
    );
    await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Collapse inspector" }),
    );
    assert.deepEqual(collapsed, [
      ["left", true],
      ["right", true],
    ]);

    override = { left: true, right: true };
    shell.source.invalidate();
    await shell.source.whenIdle();
    assert.equal(renderer.screen.queryByRole("button", { name: "Collapse sessions" }), null);
    await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Expand sessions" }),
    );
    assert.deepEqual(collapsed.at(-1), ["left", false]);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    shell.dispose();
  }
});

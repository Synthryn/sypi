import assert from "node:assert/strict";
import test from "node:test";
import type { testRender } from "@sytui/testing";
import { createElement } from "react";
import { renderNode } from "../../../../tests/helpers/react-view.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { createProfileEditorPeer } from "../profiles/catalog-peer.ts";
import type { RuntimeClientSnapshot } from "../shell/shell.tsx";
import { createClientWorkspace } from "./client-app.tsx";
import { prepareMinimalPresentation } from "../presentation/select.ts";

await prepareMinimalPresentation();

const identity = {
  runtimeId: "search-runtime",
  historyId: "search-history",
  sessionId: "search-session",
};
const execution = {
  profileId: "work",
  runId: "work-run",
  generation: "1",
  configRevision: "work-revision",
};
const stop = { identity, execution, submissionId: "admitted-work", status: "active" as const };

function capture(profileId = "work") {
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
  const result = replayEventProjection(frame, []);
  assert.equal(result.status, "applied");
  if (result.status !== "applied") throw new Error("invalid search workspace snapshot");
  const snapshot: RuntimeClientSnapshot = {
    connection: "connected",
    selectionRevision: JSON.stringify(execution),
    profile: { id: profileId, label: profileId === "work" ? "Work" : "Personal" },
    projection: result.projection,
    transcript: [
      { id: "answer", kind: "assistant", status: "running", content: "Retained runtime answer" },
    ],
  };
  return { snapshot, frame };
}

function fixture() {
  const initial = capture();
  const catalog = new ProfileDraftCatalog({
    profiles: new Map(
      ["work", "personal"].map((id) => [
        id,
        {
          status: "available" as const,
          definition: {
            id,
            displayName: id === "work" ? "Work" : "Personal",
            revision: "1",
            sections: {},
          },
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
  const sent: Uint8Array[] = [];
  const workspace = createClientWorkspace({
    initialSnapshot: initial.snapshot,
    initialSnapshotFrame: initial.frame,
    initialStopTarget: stop,
    presentationMode: "minimal",
    profilePeer: createProfileEditorPeer(catalog, "minimal-workspace"),
    requestResync: (reason) => {
      throw new Error(`unexpected resync: ${reason}`);
    },
    sendFrame: async (frame) => {
      sent.push(frame.slice());
    },
    approvalPeer: {
      stopSession: async (...args) => {
        stops.push(args);
      },
      decideApproval: async () => {
        throw new Error("navigation must not decide approvals");
      },
    },
  });
  let renderer: ReturnType<typeof testRender>;
  try {
    renderer = renderNode(createElement(workspace.Frame), {
      viewport: { columns: 100, rows: 40 },
      actions: workspace.actions,
      keymap: workspace.keymap,
    });
  } catch (cause) {
    workspace.dispose();
    throw cause;
  }
  async function idle() {
    assert.equal((await renderer.user.idle()).ok, true);
  }
  async function click(role: "button" | "textbox" | "listitem", name: string) {
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }))).ok,
      true,
    );
    await idle();
  }
  // Minimal has no menu buttons: navigation lives in the Ctrl+P palette.
  async function palette() {
    if (renderer.screen.queryByRole("textbox", { name: "Message input" }))
      await click("textbox", "Message input");
    assert.equal((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok, true);
    await idle();
  }
  async function query(value: string) {
    await click("textbox", "Scoped search");
    assert.equal((await renderer.user.text(value)).ok, true);
    await idle();
  }
  return {
    workspace,
    renderer,
    initial,
    stops,
    sent,
    idle,
    click,
    palette,
    query,
    dispose() {
      try {
        assert.equal(renderer.dispose().ok, true);
      } finally {
        workspace.dispose();
      }
    },
  };
}

function assertMinimal(renderer: ReturnType<typeof testRender>, rows = 40) {
  assert.equal(renderer.native.acknowledgement.accepted, true);
  const frame = renderer.screen.captureText();
  assert.ok(!frame.includes("Menu"), frame);
  assert.ok(!frame.includes("Info only"), frame);
  assert.equal(renderer.screen.queryByRole("region", { name: "runtime context" }), null);
  assert.ok(renderer.screen.getByRole("log", { name: "Captured transcript" }));
  const editor = renderer.screen.getByRole("textbox", { name: "Message input" }).node?.bounds;
  assert.ok(editor && editor.width > 0 && editor.height > 0);
  assert.ok(editor.row > rows / 2 && editor.row + editor.height <= rows);
  assert.ok(frame.includes("Retained runtime answer"), frame);
  for (const name of ["Search", "Session", "Profiles", "Approvals", "Commands"]) {
    assert.equal(renderer.screen.queryByRole("button", { name }), null, `${name} is not on screen`);
  }
  const stopBounds = renderer.screen.getByRole("button", { name: "Stop" }).node?.bounds;
  // Minimal keeps one row of padding under the status line.
  assert.ok(
    stopBounds && stopBounds.row === rows - 2,
    `Stop sits in the status line: ${JSON.stringify(stopBounds)}`,
  );
}

void test(
  "minimal workspace exposes navigation and search without Full scaffold",
  { timeout: 60_000 },
  async () => {
    const current = fixture();
    const { renderer } = current;
    try {
      await current.idle();
      assertMinimal(renderer);
      await current.palette();
      assert.ok(renderer.screen.getByRole("dialog", { name: "Global search" }));
      await current.query("@commands profiles");
      await current.click("listitem", "Profiles");
      assert.ok(renderer.screen.getByRole("textbox", { name: "Profile name" }));
      await current.palette();
      await current.query("@commands Session");
      await current.click("listitem", "Session");
      assertMinimal(renderer);
      await current.palette();
      assert.equal((await renderer.user.keyboard({ key: "Escape" })).ok, true);
      await current.idle();
      assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);
      await current.palette();
      assert.ok(renderer.screen.getByRole("dialog", { name: "Global search" }));
      await current.click("button", "Close search");
      assert.deepEqual(current.stops, []);
      assert.deepEqual(current.sent, []);
    } finally {
      current.dispose();
    }
  },
);

void test(
  "minimal workspace preserves draft and targeted Stop through menu navigation",
  { timeout: 60_000 },
  async () => {
    const current = fixture();
    const { renderer, workspace } = current;
    try {
      await current.click("textbox", "Message input");
      assert.equal((await renderer.user.text("retained Minimal draft")).ok, true);
      await current.palette();
      await current.query("@commands profiles");
      await current.click("listitem", "Profiles");
      await current.palette();
      await current.query("@commands Session");
      await current.click("listitem", "Session");
      assert.equal((await renderer.user.resize({ columns: 80, rows: 32 })).ok, true);
      workspace.updateSnapshot(
        { ...current.initial.snapshot, profile: { id: "personal", label: "Personal" } },
        current.initial.frame,
        undefined,
        stop,
      );
      await current.idle();
      assertMinimal(renderer, 32);
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "retained Minimal draft",
      );
      await current.palette();
      assert.equal((await renderer.user.keyboard({ key: "Escape" })).ok, true);
      await current.idle();
      assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);
      assert.deepEqual(current.stops, []);
      await current.click("button", "Stop");
      assert.deepEqual(current.stops, [[identity, stop.submissionId, execution]]);
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "retained Minimal draft",
      );
      assert.ok(renderer.screen.captureText().includes("Stop pending"));
      assert.deepEqual(current.sent, []);
    } finally {
      current.dispose();
    }
  },
);

void test(
  "minimal workspace keeps its menu to two rows at common terminal sizes",
  { timeout: 60_000 },
  async () => {
    const current = fixture();
    try {
      for (const [columns, rows] of [
        [120, 40],
        [80, 24],
      ] as const) {
        assert.equal((await current.renderer.user.resize({ columns, rows })).ok, true);
        await current.idle();
        assertMinimal(current.renderer, rows);
      }
    } finally {
      current.dispose();
    }
  },
);

void test(
  "Minimal remounts keep sends and targeted stops single and fence retired actions",
  { timeout: 60_000 },
  async () => {
    for (let cycle = 0; cycle < 3; cycle++) {
      const current = fixture();
      const { renderer, workspace } = current;
      let disposed = false;
      try {
        await current.click("textbox", "Message input");
        assert.equal((await renderer.user.text(`mount-${cycle}`)).ok, true);
        const send = await renderer.user.clickTarget(
          renderer.screen.getByRole("button", { name: "send" }),
        );
        assert.ok(send.ok && send.value.command);
        await current.idle();
        assert.equal(current.sent.length, 1);
        const staleSubmit = workspace.actions["message.submit"];
        await current.click("textbox", "Message input");
        assert.equal((await renderer.user.text("draft kept on stop")).ok, true);
        const stopResult = await renderer.user.keyboard({ key: "Escape" });
        assert.ok(stopResult.ok && stopResult.value.command);
        await current.idle();
        assert.deepEqual(current.stops, [[identity, stop.submissionId, execution]]);
        assert.equal(
          renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
          "draft kept on stop",
        );
        const staleStop = workspace.actions["workspace.stop"];
        current.dispose();
        disposed = true;
        assert.ok(send.value.command.targetId !== null && send.value.command.actionId);
        assert.ok(stopResult.value.command.targetId !== null && stopResult.value.command.actionId);
        await staleSubmit?.({
          nodeId: send.value.command.targetId.toString(),
          actionId: send.value.command.actionId,
          commandId: send.value.command.commandId,
          inputRoute: send.value.command.inputRoute,
        });
        await staleStop?.({
          nodeId: stopResult.value.command.targetId.toString(),
          actionId: stopResult.value.command.actionId,
          commandId: stopResult.value.command.commandId,
          inputRoute: stopResult.value.command.inputRoute,
        });
        assert.equal(current.sent.length, 1, "retired submit cannot send");
        assert.equal(current.stops.length, 1, "retired Stop cannot cancel again");
      } finally {
        if (!disposed) current.dispose();
      }
    }
  },
);

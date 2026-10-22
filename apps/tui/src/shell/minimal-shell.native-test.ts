import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@sytui/testing";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { parseRpcEnvelope } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { createRuntimeClientShell, type RuntimeClientSnapshot } from "./shell.tsx";

function snapshot(content = "Runtime-owned answer"): RuntimeClientSnapshot {
  const result = replayEventProjection(
    new TextEncoder().encode(
      `${JSON.stringify({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
        cursor: "0",
        state: {
          submissions: [
            {
              clientId: "private-user",
              submissionId: "submission-1",
              disposition: "started",
              terminal: null,
              execution: {
                profileId: "profile-1",
                runId: "run-1",
                generation: "generation-1",
                configRevision: "revision-1",
              },
            },
          ],
          completedStreams: [],
          waitingApprovals: [],
          runtime: "active",
        },
        recent: [],
      })}\n`,
    ),
    [],
  );
  assert.equal(result.status, "applied");
  if (result.status !== "applied") throw new Error("fixture projection rejected");
  return {
    connection: "connected",
    profile: { id: "profile-1", label: "Work" },
    projection: result.projection,
    selectionRevision: "selection-1",
    transcript: [
      { id: "answer-1", kind: "assistant", status: "running", title: "assistant", content },
    ],
  };
}

function assertMinimal(renderer: ReturnType<typeof testRender>, rows: number): void {
  assert.equal(renderer.native.acknowledgement.accepted, true);
  const frame = renderer.screen.captureText();
  assert.ok(frame.includes("Runtime-owned"), frame);
  assert.ok(!frame.includes("Info only"), frame);
  assert.ok(!frame.includes("active run"), frame);
  assert.equal(renderer.screen.queryByRole("region", { name: "session details" }), null);
  const editor = renderer.screen.getByRole("textbox", { name: "Message input" });
  const bounds = editor.node?.bounds;
  assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
  assert.ok(bounds.row > rows / 2 && bounds.row + bounds.height <= rows);
  const transcript = renderer.screen.getByRole("log", { name: "Captured transcript" });
  const transcriptBounds = transcript.node?.bounds;
  assert.ok(transcriptBounds && transcriptBounds.height > 0);
  assert.ok(transcriptBounds.row + transcriptBounds.height <= bounds.row);
}

void test(
  "minimal shell shares draft and transcript without Full scaffold",
  { timeout: 15_000 },
  async () => {
    const requests: Uint8Array[] = [];
    const shell = createRuntimeClientShell(
      snapshot(),
      async (frame) => {
        requests.push(frame);
      },
      false,
      undefined,
      "minimal",
    );
    const renderer = testRender(shell.source, {
      viewport: { columns: 80, rows: 24 },
      actions: shell.actions,
    });
    try {
      assertMinimal(renderer, 24);
      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("textbox", { name: "Message input" }),
          )
        ).ok,
        true,
      );
      assert.equal((await renderer.user.text("kept draft")).ok, true);
      shell.updateSnapshot(snapshot("Runtime-owned streamed answer"));
      await shell.source.whenIdle();
      assert.equal((await renderer.user.idle()).ok, true);
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "kept draft",
      );
      assert.ok(renderer.screen.captureText().includes("streamed answer"));
      assert.equal(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "send" }))).ok,
        true,
      );
      assert.equal(requests.length, 1);
      const frame = requests[0];
      assert.ok(frame);
      const request = parseRpcEnvelope(frame);
      assert.equal(request.kind, "request");
      if (request.kind !== "request") throw new Error("expected submission request");
      assert.equal(request.method, "client.session.submit");
      assert.equal((request.params as { payload: { text: string } }).payload.text, "kept draft");
    } finally {
      try {
        assert.equal(renderer.dispose().ok, true);
      } finally {
        shell.dispose();
      }
    }
  },
);

void test(
  "full shell remains default while minimal survives resize",
  { timeout: 15_000 },
  async () => {
    const full = createRuntimeClientShell(snapshot(), async () => {});
    const control = testRender(full.source, {
      viewport: { columns: 80, rows: 32 },
      actions: full.actions,
    });
    try {
      assert.equal(control.native.acknowledgement.accepted, true);
      assert.ok(control.screen.captureText().includes("Info only"));
      assert.ok(control.screen.captureText().includes("active run"));
    } finally {
      try {
        assert.equal(control.dispose().ok, true);
      } finally {
        full.dispose();
      }
    }
    const requests: Uint8Array[] = [];
    const shell = createRuntimeClientShell(
      snapshot(),
      async (frame) => {
        requests.push(frame);
      },
      false,
      undefined,
      "minimal",
    );
    const renderer = testRender(shell.source, {
      viewport: { columns: 80, rows: 24 },
      actions: shell.actions,
    });
    try {
      assert.equal(
        (
          await renderer.user.clickTarget(
            renderer.screen.getByRole("textbox", { name: "Message input" }),
          )
        ).ok,
        true,
      );
      assert.equal((await renderer.user.text("resize draft")).ok, true);
      assert.equal((await renderer.user.resize({ columns: 60, rows: 18 })).ok, true);
      shell.updateSnapshot(snapshot("Runtime-owned resized stream"));
      await shell.source.whenIdle();
      assert.equal((await renderer.user.idle()).ok, true);
      assertMinimal(renderer, 18);
      assert.equal(
        renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
        "resize draft",
      );
      assert.equal((await renderer.user.resize({ columns: 80, rows: 24 })).ok, true);
      assertMinimal(renderer, 24);
      assert.equal((await renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] })).ok, true);
      assert.equal(requests.length, 1);
    } finally {
      try {
        assert.equal(renderer.dispose().ok, true);
      } finally {
        shell.dispose();
      }
    }
  },
);

import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@sytui/testing";
import { replayEventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import { parseRpcEnvelope } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { createRuntimeClientShell, type RuntimeClientSnapshot } from "./shell.tsx";
import { Button, createRoot, NativeSource, useRenderContext } from "@sytui/react";
import { resolveRootSource } from "../app/workspace-frame.tsx";
import { createElement, StrictMode } from "react";
import { TextInputController } from "sytui/ui";
import { createMinimalComposer } from "../composer/minimal-composer.tsx";
import {
  prepareFullPresentation,
  prepareMinimalPresentation,
  selectPresentation,
} from "../presentation/select.ts";
import { FULL_PALETTE } from "../presentation/full.tsx";
assert.throws(
  () => createRuntimeClientShell(snapshot(), async () => {}),
  /await prepareFullPresentation/u,
);
await prepareFullPresentation();

assert.throws(() => selectPresentation("minimal"), /await prepareMinimalPresentation/u);
assert.throws(
  () => createRuntimeClientShell(snapshot(), async () => {}, false, undefined, "minimal"),
  /await prepareMinimalPresentation/u,
);
await prepareMinimalPresentation();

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

void test("Minimal React StrictMode remounts release subscriptions and retain controller ownership", async () => {
  const draft = new TextInputController({ multiline: true, maxLength: 4_096 });
  const nativeSubscribe = draft.subscribe.bind(draft);
  let subscriptions = 0;
  draft.subscribe = (listener) => {
    subscriptions++;
    const release = nativeSubscribe(listener);
    return () => {
      subscriptions--;
      release();
    };
  };
  const sent: string[] = [];
  let stops = 0;
  const composer = createMinimalComposer({
    controller: draft,
    submit: () => {
      sent.push(draft.snapshot.value);
    },
    getState: () => ({ disabled: false, status: "idle" }),
  });
  const actions = {
    ...composer.actions,
    "workspace.stop": () => {
      stops++;
    },
  };
  const tree = () =>
    createElement(
      StrictMode,
      null,
      createElement(composer.Component, { key: "draft" }),
      createElement(Button<{ label: string; commandId: string }>, {
        label: "Stop",
        commandId: "workspace.stop",
      }),
    );
  try {
    for (let cycle = 0; cycle < 3; cycle++) {
      const root = createRoot({ actions });
      root.render(tree());
      root.flush();
      assert.equal(subscriptions, 1, "StrictMode leaves exactly one draft subscriber");
      const renderer = testRender(root.source, {
        viewport: { columns: 80, rows: 24 },
        actions,
      });
      try {
        assert.equal(renderer.native.acknowledgement.accepted, true);
        assert.equal(
          (
            await renderer.user.clickTarget(
              renderer.screen.getByRole("textbox", { name: "Message input" }),
            )
          ).ok,
          true,
        );
        assert.equal((await renderer.user.text(`cycle-${cycle}`)).ok, true);
        root.render(tree());
        root.flush();
        assert.equal((await renderer.user.idle()).ok, true);
        assert.equal(draft.snapshot.focused, true, "React commits retain native editor focus");
        assert.equal(subscriptions, 2, "one React subscriber and one native controller observer");
        assert.equal(
          renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
          draft.snapshot.value,
        );
        assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
        assert.equal(sent.length, cycle + 1, "one native activation sends once");
        assert.equal(sent[cycle], draft.snapshot.value, "activation reads the current draft");
        assert.equal(
          (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Stop" })))
            .ok,
          true,
        );
        assert.equal(stops, cycle + 1, "one Stop activation under double-mount");
      } finally {
        try {
          assert.equal(renderer.dispose().ok, true);
          assert.equal(
            subscriptions,
            0,
            "renderer disposal releases native and React subscriptions",
          );
        } finally {
          root.unmount();
        }
      }
      assert.equal(subscriptions, 0, "unmount releases the React draft subscription");
      assert.equal(
        root.actionRegistry.getHandler("message.submit"),
        undefined,
        "unmount releases its action lease",
      );
    }
    const staleSubmit = composer.actions["message.submit"];
    composer.dispose();
    staleSubmit();
    assert.equal(sent.length, 3, "disposed callbacks cannot send");
  } finally {
    composer.dispose();
    draft.dispose();
  }
});

void test("comfortable Minimal preserves complete Markdown paragraphs across resize", async () => {
  const content =
    "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu";
  const shell = createRuntimeClientShell(
    snapshot(content),
    async () => {},
    false,
    () => ({ ...FULL_PALETTE, spacing: "comfortable" }),
    "minimal",
  );
  const root = createRoot();
  root.render(
    createElement(function Workspace() {
      return selectPresentation("minimal")({
        viewport: useRenderContext().viewport,
        palette: { ...FULL_PALETTE, spacing: "comfortable" },
        renderToolbar: () => null,
        renderContent: (viewport) =>
          createElement(NativeSource, { source: shell.source, viewport }),
      });
    }),
  );
  root.flush();
  const source = resolveRootSource(root.source, () => undefined);
  const renderer = testRender(source, {
    viewport: { columns: 64, rows: 40 },
    actions: shell.actions,
  });
  try {
    for (const columns of [64, 48, 80]) {
      assert.equal((await renderer.user.resize({ columns, rows: 40 })).ok, true);
      const text = renderer.screen.captureText().replace(/\s+/gu, "");
      assert.ok(text.includes(content.replace(/\s+/gu, "")), text);
    }
  } finally {
    renderer.dispose();
    source.dispose();
    shell.dispose();
  }
});

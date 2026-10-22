import assert from "node:assert/strict";
import test from "node:test";
import { createAppSource } from "sytui";
import { Stack } from "sytui/ui";
import { testRender } from "@sytui/testing";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { createOriginalOutputs } from "./originals.tsx";

void test("original controls show expiry honestly and pin only the displayed original", async () => {
  let reply: ControlObject = { status: "available", text: "stored bytes", truncated: false };
  let owner: string | undefined = "session-a";
  const pins: unknown[] = [];
  const settings: unknown[] = [];
  const reads: unknown[] = [];
  const view = createOriginalOutputs(
    {
      async getSessionOriginal(submissionId, effectId) {
        reads.push([submissionId, effectId]);
        return reply;
      },
      async getSessionOriginalLifetime() {
        return { status: "available", pinned: false };
      },
      async pinSessionOriginal(submissionId, effectId, pinned) {
        pins.push([submissionId, effectId, pinned]);
        return { status: pinned ? "pinned" : "unpinned" };
      },
      async getOriginalRetentionSettings() {
        return { revision: 0, retentionDays: 7 };
      },
      async setOriginalRetentionSettings(expectedRevision, retentionDays) {
        settings.push([expectedRevision, retentionDays]);
        return { status: "updated", revision: 1, retentionDays };
      },
    },
    () => owner,
  );
  const source = createAppSource({
    initialState: null,
    render: (_state, context) =>
      Stack({
        direction: "column",
        children: [view.entry(), view.source.render(view.source.getSnapshot(), context)],
      }),
  });
  const unsubscribe = view.source.subscribe(() => source.invalidate());
  const renderer = testRender(source, {
    viewport: { columns: 110, rows: 32 },
    actions: view.actions,
  });
  async function click(name: string) {
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
      true,
    );
    await renderer.user.idle();
    await view.source.whenIdle();
  }
  async function fill(name: string, value: string) {
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole("textbox", { name }))).ok,
      true,
    );
    assert.equal((await renderer.user.fill(value)).ok, true);
    await renderer.user.idle();
  }
  try {
    await click("Original outputs");
    await fill("Request ID", "request-a");
    await fill("Tool-call ID", "call-a");
    await click("Read original");
    assert.deepEqual(reads, [["request-a", "call-a"]]);
    assert.match(renderer.screen.captureText(), /stored bytes/u);
    await fill("Request ID", "request-b");
    await click("Pin original");
    assert.deepEqual(pins, [["request-a", "call-a", true]]);
    assert.match(renderer.screen.captureText(), /will not expire/u);
    await click("Unpin original");
    assert.deepEqual(pins.at(-1), ["request-a", "call-a", false]);
    reply = { status: "expired" };
    await click("Read original");
    assert.match(renderer.screen.captureText(), /Original expired/u);
    assert.match(renderer.screen.captureText(), /history and receipts remain/u);
    assert.doesNotMatch(renderer.screen.captureText(), /stored bytes/u);
    assert.equal(renderer.screen.queryByRole("button", { name: "Pin original" }), null);
    await fill("Original retention days", "10");
    await click("Save retention days");
    assert.deepEqual(settings, [[0, 10]]);
    owner = undefined;
    source.invalidate();
    await renderer.user.idle();
    assert.equal(renderer.screen.queryByRole("dialog", { name: "Original outputs" }), null);
    assert.equal(reads.length, 2);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    unsubscribe();
    source.dispose();
    view.dispose();
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import { createStateSource } from "../presentation/state-source.ts";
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
  const source = createStateSource({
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

void test("partial originals page one bounded byte window at a time", async () => {
  const bytes = Buffer.alloc(30_000);
  bytes.fill("a", 0, 8192);
  bytes.fill("b", 8192, 16_384);
  bytes.fill("c", 16_384, 24_576);
  bytes.fill("d", 24_576);
  Buffer.from("é").copy(bytes, 24_575); // split across the third and fourth windows
  const ranges: [number, number][] = [];
  let expired = false;
  const view = createOriginalOutputs(
    {
      async getSessionOriginal() {
        return {
          status: "available",
          text: bytes.subarray(0, 8192).toString("utf8"),
          truncated: true,
          totalBytes: bytes.length,
        };
      },
      async getSessionOriginalRange(_submission, _effect, offset, length) {
        ranges.push([offset, length]);
        if (expired) return { status: "expired" };
        const part = bytes.subarray(offset, offset + length);
        return { status: "available", base64: part.toString("base64"), byteLength: part.length };
      },
      async getSessionOriginalLifetime() {
        return { status: "available", pinned: false };
      },
      async getOriginalRetentionSettings() {
        return { revision: 0, retentionDays: 7 };
      },
    },
    () => "session-a",
  );
  const source = createStateSource({
    initialState: null,
    render: (_state, context) =>
      Stack({
        direction: "column",
        children: [view.entry(), view.source.render(view.source.getSnapshot(), context)],
      }),
  });
  const unsubscribe = view.source.subscribe(() => source.invalidate());
  const renderer = testRender(source, {
    viewport: { columns: 110, rows: 60 },
    actions: view.actions,
  });
  const button = (name: string) => renderer.screen.getByRole("button", { name });
  async function click(name: string) {
    const clicked = await renderer.user.clickTarget(button(name));
    assert.equal(clicked.ok, true, JSON.stringify(clicked.ok ? null : clicked.error));
    await renderer.user.idle();
    await view.source.whenIdle();
  }
  const screen = () => renderer.screen.captureText();
  try {
    await click("Original outputs");
    await click("Read original");
    assert.match(screen(), /Bytes 0–8192 of 30000/u);
    assert.equal(button("Previous byte window").node?.state.disabled, true);
    assert.deepEqual(ranges, []);
    await click("Next byte window");
    assert.deepEqual(ranges, [[8192, 8192]]);
    assert.match(screen(), /Bytes 8192–16384 of 30000/u);
    assert.match(screen(), /bbbbbbbb/u);
    assert.doesNotMatch(screen(), /aaaaaaaa/u);
    await click("Next byte window");
    assert.match(screen(), /splits a UTF-8 character/u);
    assert.doesNotMatch(screen(), /bbbbbbbb|cccccccc/u);
    await click("Next byte window");
    assert.deepEqual(ranges.at(-1), [24_576, 30_000 - 24_576]);
    assert.equal(button("Next byte window").node?.state.disabled, true);
    await click("Previous byte window");
    assert.deepEqual(ranges.at(-1), [16_384, 8192]);
    expired = true;
    await click("Previous byte window");
    assert.match(screen(), /Original expired/u);
    assert.equal(renderer.screen.queryByRole("button", { name: "Next byte window" }), null);
    assert.equal(ranges.length, 5);
  } finally {
    assert.equal(renderer.dispose().ok, true);
    unsubscribe();
    source.dispose();
    view.dispose();
  }
});

for (const boundary of ["body", "lifetime"] as const)
  void test(
    boundary === "body"
      ? "reference edits fence a pending original read without replay"
      : "reference edits fence pending original lifetime metadata",
    { timeout: 40000 },
    async () => {
      let release: ((value: ControlObject) => void) | undefined;
      let requestStarted: (() => void) | undefined;
      const started = new Promise<void>((accept) => {
        requestStarted = accept;
      });
      const delayed = new Promise<ControlObject>((accept) => {
        release = accept;
      });
      const reads: string[] = [];
      const view = createOriginalOutputs(
        {
          getSessionOriginal: async (submissionId) => {
            reads.push(submissionId);
            if (reads.length === 1 && boundary === "body") {
              requestStarted?.();
              return delayed;
            }
            return {
              status: "available",
              text: reads.length === 1 ? "STALE ORIGINAL" : "FRESH ORIGINAL",
              truncated: false,
            };
          },
          getSessionOriginalLifetime: async () => {
            if (reads.length === 1 && boundary === "lifetime") {
              requestStarted?.();
              return delayed;
            }
            return { status: "available", pinned: false };
          },
          getOriginalRetentionSettings: async () => ({ revision: 0, retentionDays: 7 }),
        },
        () => "session-a",
      );
      const source = createStateSource({
        initialState: null,
        render: (_state, context) =>
          Stack({
            direction: "column",
            children: [view.entry(), view.source.render(view.source.getSnapshot(), context)],
          }),
      });
      const unsubscribe = view.source.subscribe(() => source.invalidate());
      const pending = { promise: Promise.resolve() };
      const renderer = testRender(source, {
        viewport: { columns: 110, rows: 32 },
        actions: {
          ...view.actions,
          "originals.read": (input) => {
            pending.promise = Promise.resolve(view.actions["originals.read"]?.(input));
          },
        },
      });
      const click = async (name: string) => {
        assert.ok(
          (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
        );
        await renderer.user.idle();
      };
      const fill = async (value: string) => {
        assert.ok(
          (
            await renderer.user.clickTarget(
              renderer.screen.getByRole("textbox", { name: "Request ID" }),
            )
          ).ok,
        );
        assert.ok((await renderer.user.fill(value)).ok);
        await renderer.user.idle();
      };
      try {
        await click("Original outputs");
        await fill("request-a");
        await click("Read original");
        await started;
        await fill("request-b");
        await fill("request-a");
        assert.deepEqual(reads, ["request-a"]);
        assert.doesNotMatch(renderer.screen.captureText(), /STALE ORIGINAL/u);
        release?.(
          boundary === "body"
            ? { status: "available", text: "STALE ORIGINAL", truncated: false }
            : { status: "available", pinned: false },
        );
        await pending.promise;
        await renderer.user.idle();
        assert.doesNotMatch(renderer.screen.captureText(), /STALE ORIGINAL/u);
        await click("Read original");
        await pending.promise;
        await renderer.user.idle();
        assert.match(renderer.screen.captureText(), /FRESH ORIGINAL/u);
        assert.deepEqual(reads, ["request-a", "request-a"]);
      } finally {
        release?.({ status: "unavailable" });
        await pending.promise;
        assert.ok(renderer.dispose().ok);
        unsubscribe();
        source.dispose();
        view.dispose();
      }
    },
  );

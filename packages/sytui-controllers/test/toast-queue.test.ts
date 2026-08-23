import { describe, expect, it } from "vitest";

import {
  MAX_TOAST_QUEUE_ITEMS,
  ToastQueueController,
  type ControllerInput,
  type ToastQueueItem,
} from "../src/index.ts";

const first: ToastQueueItem = { id: "first", message: "first message", tone: "info" };
const second: ToastQueueItem = { id: "second", message: "second message", tone: "success" };

function dispatch(controller: ToastQueueController, input: ControllerInput): void {
  expect(controller.dispatch(input)).toMatchObject({ ok: true });
}

describe("ToastQueueController", () => {
  it("retains newest notifications at a bounded capacity", () => {
    const controller = new ToastQueueController({ maxItems: 2 });

    expect(
      controller.enqueue([first, second, { id: "third", message: "third message" }]),
    ).toMatchObject({
      ok: true,
      value: { items: [{ id: "second" }, { id: "third" }], evicted: 1 },
    });
  });

  it("rejects duplicate IDs transactionally", () => {
    const controller = new ToastQueueController({ items: [first] });

    expect(controller.enqueue({ id: "first", message: "replacement" })).toMatchObject({
      ok: false,
      error: { operation: "toast-queue.enqueue", code: "controller-invalid-input" },
    });
    expect(controller.snapshot.items).toEqual([first]);
    expect(controller.snapshot.revision).toBe(0n);
  });

  it("dismisses by identity, index, keyboard, and pointer routes", () => {
    const controller = new ToastQueueController({ items: [first, second] });

    expect(controller.dismiss("first")).toMatchObject({
      ok: true,
      value: { items: [{ id: "second" }], dismissed: 1 },
    });
    expect(controller.enqueue(first)).toMatchObject({ ok: true });
    dispatch(controller, { kind: "pointer", gesture: "activate", index: 0 });
    expect(controller.snapshot.items.map((item) => item.id)).toEqual(["first"]);
    dispatch(controller, { kind: "keyboard", key: "Escape" });
    expect(controller.snapshot.items).toEqual([]);
  });

  it("dispatches an item command without requiring a wall clock", () => {
    const controller = new ToastQueueController({ items: [first, second] });

    expect(
      controller.dispatch({ kind: "command", commandId: "toast-queue.dismiss", text: "second" }),
    ).toMatchObject({
      ok: true,
      value: {
        commandId: "toast-queue.dismiss",
        activated: true,
        snapshot: { items: [{ id: "first" }] },
      },
    });
  });

  it("accepts clear as an idempotent lifecycle operation", () => {
    const controller = new ToastQueueController({ items: [first, second] });

    expect(controller.clear()).toMatchObject({ ok: true, value: { dismissed: 2, items: [] } });
    const revision = controller.snapshot.revision;
    expect(controller.clear()).toMatchObject({ ok: true, value: { revision } });
    expect(controller.snapshot.items).toHaveLength(0);
  });

  it("rejects capacities outside the public bound", () => {
    expect(() => new ToastQueueController({ maxItems: 0 })).toThrow("maxItems");
    expect(() => new ToastQueueController({ maxItems: MAX_TOAST_QUEUE_ITEMS + 1 })).toThrow(
      "maxItems",
    );
  });
});

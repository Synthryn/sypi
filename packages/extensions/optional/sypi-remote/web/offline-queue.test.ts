import { describe, expect, it, vi } from "vitest";

import { createSerializedQueueFlusher } from "./offline-queue.js";

interface QueueItem {
  readonly id: number;
  readonly path: string;
  readonly method: string;
  readonly body: { readonly content: string };
}

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let finish: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { promise, resolve: () => finish?.() };
}

describe("offline queue replay", () => {
  it("serializes concurrent reconnects and replays a queued request exactly once", async () => {
    const gate = deferred();
    const send = vi.fn<(item: QueueItem) => Promise<void>>(async () => gate.promise);
    const remove = vi.fn<(id: number) => Promise<void>>(async () => undefined);
    const flusher = createSerializedQueueFlusher({
      list: async () => [
        { id: 7, path: "api/messages", method: "POST", body: { content: "kept" } },
      ],
      send,
      remove,
    });

    const first = flusher.flush();
    const second = flusher.flush();
    gate.resolve();
    await Promise.all([first, second]);

    expect(send).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledWith(7);
  });

  it("keeps an unsent row when replay fails", async () => {
    const remove = vi.fn<(id: number) => Promise<void>>(async () => undefined);
    const flusher = createSerializedQueueFlusher({
      list: async () => [
        { id: 8, path: "api/messages", method: "POST", body: { content: "kept" } },
      ],
      send: async () => {
        throw new Error("offline");
      },
      remove,
    });

    await flusher.flush();
    expect(remove).not.toHaveBeenCalled();
  });
});

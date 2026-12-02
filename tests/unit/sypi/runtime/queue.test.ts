import { privateRuntimeQueue } from "../../../../packages/client/src/remote-profile-peer/queue-wire.ts";
import { describe, expect, it } from "vitest";
import { fakeQueuePort, queueOf, queuedRow } from "../testing/queue.ts";

import { createQueueSource } from "../../../../apps/sypi/src/runtime/queue.ts";

describe("the queue source", () => {
  it("lists only rows still waiting or running, in admission order, with their text and profile", () => {
    const source = createQueueSource();
    source.follow(
      queueOf([
        queuedRow(0, "completed"),
        queuedRow(1, "running", "work", "First"),
        queuedRow(2, "queued", "personal", "Second"),
        queuedRow(3, "removed"),
        queuedRow(4, "suspended", "work", "Kept"),
      ]),
    );
    expect(source.view.get().rows.map((row) => [row.state, row.profile, row.text])).toEqual([
      ["running", "work", "First"],
      ["queued", "personal", "Second"],
      ["suspended", "work", "Kept"],
    ]);
  });

  it("ignores a readback older than one already seen, but takes a new epoch", () => {
    const source = createQueueSource();
    source.follow(queueOf([queuedRow(0)], 5));
    source.follow(queueOf([], 4));
    expect(source.view.get().rows).toHaveLength(1);
    source.follow({ ...queueOf([], 1), epoch: "after-restart" });
    expect(source.view.get().rows).toHaveLength(0);
  });

  it("applies a queue notice through the reader it was given, and drops it without one", () => {
    const parsed = createQueueSource(undefined, undefined, () => queueOf([queuedRow(0)]));
    parsed.followNotice({ anything: true });
    expect(parsed.view.get().rows).toHaveLength(1);
    const bare = createQueueSource();
    bare.followNotice({ anything: true });
    expect(bare.view.get().rows).toHaveLength(0);
  });

  it("removes the one message asked for and applies the runtime's answer", async () => {
    const runtime = fakeQueuePort(queueOf([queuedRow(0), queuedRow(1)]));
    const source = createQueueSource(runtime.port);
    source.follow(runtime.current());
    const second = source.view.get().rows[1];
    expect(await source.remove(second?.id ?? "")).toEqual({ ok: true });
    expect(runtime.log).toEqual(["remove message-1"]);
    expect(source.view.get().rows.map((row) => row.text)).toEqual(["Draft 1"]);
    expect(await source.remove(second?.id ?? "")).toEqual({
      ok: false,
      reason: "that message is no longer queued",
    });
    expect(runtime.log).toEqual(["remove message-1"]);
  });

  it("continues a paused queue and reports a refusal with the runtime's reason", async () => {
    const runtime = fakeQueuePort(queueOf([queuedRow(0)], 1, ["work"]));
    const source = createQueueSource(runtime.port);
    source.follow(runtime.current());
    expect(source.view.get().pausedSessions).toEqual(["work"]);
    await source.continue();
    expect(source.view.get().pausedSessions).toEqual([]);
    runtime.refuseWith("stop has not been confirmed");
    expect(await source.continue()).toEqual({ ok: false, reason: "stop has not been confirmed" });
    expect(await source.stopAndContinue()).toEqual({
      ok: false,
      reason: "stop has not been confirmed",
    });
  });

  it("drops a malformed notice and keeps the list", () => {
    const source = createQueueSource(undefined, undefined, privateRuntimeQueue);
    source.follow(queueOf([queuedRow(0)]));
    source.followNotice({ rows: "nonsense" });
    expect(source.view.get().rows).toHaveLength(1);
    source.followNotice(queueOf([], 9));
    expect(source.view.get().rows).toHaveLength(0);
  });

  it("hands the queue on to the observer once per accepted readback", () => {
    const seen: string[] = [];
    const source = createQueueSource(undefined, (queue) => seen.push(queue.cursor));
    source.follow(queueOf([], 3));
    source.follow(queueOf([], 2));
    source.follow(queueOf([], 4));
    expect(seen).toEqual(["3", "4"]);
  });

  it("without a runtime refuses every request", async () => {
    const source = createQueueSource();
    expect((await source.continue()).ok).toBe(false);
    expect((await source.stopAndContinue()).ok).toBe(false);
  });
});

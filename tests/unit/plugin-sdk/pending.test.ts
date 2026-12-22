import { describe, expect, it, vi } from "vitest";
import { Pending } from "../../../packages/plugin-sdk/src/pending.ts";

const execute = {
  instanceId: "i",
  occurrenceId: "o",
  actionId: "a",
  actionRevision: "r",
  remainingMs: 1000,
};
function open() {
  const sent: { id: string }[] = [];
  return { sent, pending: new Pending((frame) => sent.push(frame)) };
}

describe("Pending", () => {
  it("cancels an execute that passed its deadline and drops both late replies", async () => {
    vi.useFakeTimers();
    const { sent, pending } = open();
    const failed = pending
      .call("p:1", "host.effect.execute", execute, 5)
      .then(String, (error: unknown) => String(error));
    // The host may take 1800 s; the plugin's own short limit does not apply to an effect.
    await vi.advanceTimersByTimeAsync(1_800_000);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await failed).toContain("deadline");
    vi.useRealTimers();
    expect(sent[1]).toMatchObject({
      method: "host.effect.cancel",
      params: { instanceId: "i", occurrenceId: "o", actionId: "a", reason: "deadline" },
    });
    for (const id of ["p:1", sent[1]?.id ?? ""]) {
      expect(pending.method(id)).toBeDefined();
      expect(pending.settle(id, { result: {} })).toBe(true);
      expect(pending.settle(id, { result: {} })).toBe(false);
    }
  });

  it("sends no cancel for another request that timed out", async () => {
    const { sent, pending } = open();
    const answer = pending.call("p:1", "host.ready", { instanceId: "i", status: "ready" }, 5);
    await expect(answer).rejects.toThrow(/deadline/u);
    expect(sent).toHaveLength(1);
  });

  it("delivers a timely reply and refuses one to a request never made", async () => {
    const { pending } = open();
    expect(pending.settle("p:9", { result: 1 })).toBe(false);
    const answer = pending.call("p:2", "host.ready", { instanceId: "i", status: "ready" }, 1000);
    expect(pending.settle("p:2", { error: "refused" })).toBe(true);
    await expect(answer).rejects.toThrow("refused");
  });
});

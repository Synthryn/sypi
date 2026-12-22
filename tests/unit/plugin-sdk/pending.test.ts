import { describe, expect, it } from "vitest";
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
    const { sent, pending } = open();
    await expect(pending.call("p:1", "host.effect.execute", execute, 5)).rejects.toThrow(
      /deadline/u,
    );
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

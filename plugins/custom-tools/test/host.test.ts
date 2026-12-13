import { describe, expect, it } from "vitest";
import { Host, type Request } from "../src/host.ts";
import { Pending } from "../src/pending.ts";

const instance = { instanceId: "i" } as never;
const admitted = { actionId: "a", actionRevision: "r", remainingMs: 120000 };
const signal = new AbortController().signal;

describe("Host.nested", () => {
  it("cancels the action when the host never answers execute, so the command cannot start later", async () => {
    const sent: string[] = [];
    const request = (async (method: string) => {
      sent.push(method);
      if (method === "host.effect.admit") return admitted;
      if (method === "host.effect.execute") throw new Error("host.effect.execute: deadline");
      return {};
    }) as unknown as Request;
    await expect(new Host(instance, request).nested("o", "command", "{}", signal)).rejects.toThrow(
      /deadline/u,
    );
    expect(sent).toEqual(["host.effect.admit", "host.effect.execute", "host.effect.cancel"]);
  });

  it("reports a command that ended after the deadline as failed, with the host's reason", async () => {
    const request = (async (method: string) =>
      method === "host.effect.admit"
        ? admitted
        : { status: "completed", value: null, reason: "deadline-exceeded" }) as unknown as Request;
    expect(await new Host(instance, request).nested("o", "command", "{}", signal)).toEqual({
      status: "failed",
      text: "deadline-exceeded",
    });
  });
});

describe("Pending", () => {
  it("drops a reply that comes after its deadline instead of treating it as a fault", async () => {
    const pending = new Pending();
    const answer = pending.add("p:1", "host.effect.execute", 5);
    await expect(answer).rejects.toThrow(/deadline/u);
    expect(pending.method("p:1")).toBe("host.effect.execute");
    expect(pending.settle("p:1", { result: {} })).toBe(true);
    expect(pending.settle("p:1", { result: {} })).toBe(false);
  });

  it("still rejects a reply to a request that was never made, and delivers a timely one", async () => {
    const pending = new Pending();
    expect(pending.settle("p:9", { result: 1 })).toBe(false);
    const answer = pending.add("p:2", "host.ready", 1000);
    expect(pending.settle("p:2", { result: 7 })).toBe(true);
    expect(await answer).toBe(7);
  });
});

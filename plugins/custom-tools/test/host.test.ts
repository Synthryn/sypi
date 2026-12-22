import { describe, expect, it } from "vitest";
import { Host, type Request } from "../src/host.ts";

const instance = { instanceId: "i" } as never;
const admitted = { actionId: "a", actionRevision: "r", remainingMs: 120000 };
const signal = new AbortController().signal;

describe("Host.nested", () => {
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

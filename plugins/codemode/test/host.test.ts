import { describe, expect, it } from "vitest";
import { Host, type Request } from "../src/host.ts";

const request =
  (value: unknown): Request =>
  async (method) => {
    if (method === "host.effect.admit")
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 } as never;
    return { status: "completed", effects: "none", value, reason: null, actionId: "a" } as never;
  };
const host = (value: unknown) => new Host({ instanceId: "i" } as never, request(value));

describe("host effect values", () => {
  it("passes a whole nested result through", async () => {
    const outcome = await host({ status: "completed", text: "{}" }).nested(
      "o",
      "echo",
      "{}",
      new AbortController().signal,
    );
    expect(outcome).toEqual({ status: "completed", text: "{}" });
  });

  it("reports a nested result of the wrong shape as a failure", async () => {
    const outcome = await host({ status: "bogus", text: 3 }).nested(
      "o",
      "echo",
      "{}",
      new AbortController().signal,
    );
    expect(outcome.status).toBe("failed");
  });

  it("refuses a malformed catalog", async () => {
    expect(await host({ selected: "yes", tools: [] }).catalog("o")).toBeUndefined();
    const whole = await host({
      selected: true,
      tools: [{ name: "echo", description: "d", schema: "{}" }, { name: 3 }],
    }).catalog("o");
    expect(whole?.tools.map((tool) => tool.name)).toEqual(["echo"]);
  });
});

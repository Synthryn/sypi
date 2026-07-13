import { beforeEach, describe, expect, it } from "vitest";
import { clearUsageCache, getUsage, readAccessToken } from "../../core/usage.ts";
import { createHarness } from "../harness.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

function fakeUsageFetch(counter: { calls: number }): typeof fetch {
  return async (input) => {
    counter.calls += 1;
    expect(String(input)).toContain("api.anthropic.com/api/oauth/usage");
    return new Response(
      JSON.stringify({
        five_hour: { utilization: 42, resets_at: "2026-07-13T20:00:00Z" },
        seven_day: { utilization: 18 },
      }),
      { status: 200 },
    );
  };
}

describe("core/usage", () => {
  beforeEach(() => {
    clearUsageCache();
  });

  it("parses anthropic usage windows", async () => {
    const counter = { calls: 0 };
    const usage = await getUsage("anthropic", {
      accessToken: "tok",
      fetchImpl: fakeUsageFetch(counter),
    });
    expect(usage?.fiveHour?.utilization).toBe(42);
    expect(usage?.fiveHour?.resetsAt).toBe("2026-07-13T20:00:00Z");
    expect(usage?.sevenDay?.utilization).toBe(18);
    expect(counter.calls).toBe(1);
  });

  it("caches for ~60s per provider", async () => {
    const counter = { calls: 0 };
    let clock = 1_000_000;
    const options = {
      accessToken: "tok",
      fetchImpl: fakeUsageFetch(counter),
      now: () => clock,
    };
    await getUsage("anthropic", options);
    await getUsage("anthropic", options);
    expect(counter.calls).toBe(1);
    clock += 61_000;
    await getUsage("anthropic", options);
    expect(counter.calls).toBe(2);
  });

  it("returns undefined without a token or for unknown providers", async () => {
    createHarness(); // temp home → no auth.json
    expect(await getUsage("anthropic")).toBeUndefined();
    expect(await getUsage("openai", { accessToken: "tok" })).toBeUndefined();
  });

  it("reads OAuth access tokens from Pi auth.json", () => {
    const h = createHarness();
    expect(readAccessToken("anthropic")).toBeUndefined();
    writeFileSync(
      join(h.home, "auth.json"),
      JSON.stringify({ anthropic: { type: "oauth", access: "secret-token" } }),
    );
    expect(readAccessToken("anthropic")).toBe("secret-token");
    expect(readAccessToken("openai")).toBeUndefined();
  });
});

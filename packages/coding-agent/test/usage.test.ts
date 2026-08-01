import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearUsageCache, getUsage, readAccessToken } from "../../../core/usage.ts";
import { resetStateCache } from "../../../core/state.ts";
import { readLedger } from "../../../core/usage-ledger.ts";
import { createHarness } from "../../../test/harness.ts";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

/** A throttled response: no usage body, but the rate-limit headers that matter. */
const rateLimitedUsageFetch: typeof fetch = async () =>
  new Response("{}", {
    status: 429,
    headers: { "anthropic-ratelimit-unified-remaining": "0", "retry-after": "45" },
  });

/** A fetch that never resolves on its own — it only rejects once its signal aborts. */
function hangingUsageFetch(counter: { calls: number }): typeof fetch {
  return (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      counter.calls += 1;
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
}

describe("core/usage", () => {
  // A successful fetch folds into the usage ledger, so every test needs a temp
  // agent home — otherwise the suite would write to the developer's real state.
  let previousHome: string | undefined;
  beforeEach(() => {
    previousHome = process.env["SYPI_CODING_AGENT_DIR"];
    process.env["SYPI_CODING_AGENT_DIR"] = mkdtempSync(join(tmpdir(), "sypi-usage-"));
    clearUsageCache();
    resetStateCache();
  });
  afterEach(() => {
    if (previousHome === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
    else process.env["SYPI_CODING_AGENT_DIR"] = previousHome;
    resetStateCache();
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

  it("aborts a hung usage fetch on timeout and negative-caches the failure", async () => {
    const counter = { calls: 0 };
    let clock = 5_000_000;
    const options = {
      accessToken: "tok",
      fetchImpl: hangingUsageFetch(counter),
      now: () => clock,
      timeoutMs: 20,
    };

    // The endpoint hangs; the abort timeout fires and getUsage fails soft.
    expect(await getUsage("anthropic", options)).toBeUndefined();
    expect(counter.calls).toBe(1);

    // Within the negative-cache window, no second network call is made.
    clock += 10_000;
    expect(await getUsage("anthropic", options)).toBeUndefined();
    expect(counter.calls).toBe(1);

    // Once the negative-cache window lapses, it retries.
    clock += 60_000;
    await getUsage("anthropic", options);
    expect(counter.calls).toBe(2);
  });

  it("folds a successful fetch into the usage ledger", async () => {
    const clock = 1_800_000_000_000;
    await getUsage("anthropic", {
      accessToken: "tok",
      fetchImpl: fakeUsageFetch({ calls: 0 }),
      now: () => clock,
    });
    const record = readLedger().providers["anthropic"];
    expect(record?.windows["fiveHour"]).toMatchObject({
      utilization: 42,
      resetsAt: Date.parse("2026-07-13T20:00:00Z"),
      observedAt: clock,
    });
    expect(record?.windows["sevenDay"]?.utilization).toBe(18);
    // seven_day reported no resets_at, so none is invented
    expect(record?.windows["sevenDay"]?.resetsAt).toBeUndefined();
  });

  it("records rate-limit headers from the usage response", async () => {
    const clock = 1_800_000_000_000;
    expect(
      await getUsage("anthropic", {
        accessToken: "tok",
        fetchImpl: rateLimitedUsageFetch,
        now: () => clock,
      }),
    ).toBeUndefined();
    const record = readLedger().providers["anthropic"];
    expect(record?.limits["unified"]?.remaining).toBe(0);
    expect(record?.blockedUntil).toBe(clock + 45_000);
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

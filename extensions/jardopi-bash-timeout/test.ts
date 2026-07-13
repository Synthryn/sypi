import { describe, expect, it } from "vitest";
import { createHarness } from "../../test/harness.ts";
import extension, { applyTimeout, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS } from "./index.ts";

describe("jardopi-bash-timeout", () => {
  it("defaults a missing/invalid timeout and caps an over-long one", () => {
    expect(applyTimeout(undefined)).toEqual({ timeout: DEFAULT_TIMEOUT_MS, changed: true });
    expect(applyTimeout(0)).toEqual({ timeout: DEFAULT_TIMEOUT_MS, changed: true });
    expect(applyTimeout(-5)).toEqual({ timeout: DEFAULT_TIMEOUT_MS, changed: true });
    expect(applyTimeout(5000)).toEqual({ timeout: 5000, changed: false });
    expect(applyTimeout(MAX_TIMEOUT_MS + 1)).toEqual({ timeout: MAX_TIMEOUT_MS, changed: true });
  });

  it("injects a default timeout on a bash call with none", async () => {
    const h = createHarness();
    await h.load(extension);
    const input: Record<string, unknown> = { command: "sleep 1" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t1", input });
    expect(input["timeout"]).toBe(DEFAULT_TIMEOUT_MS);
  });

  it("caps an excessive timeout and leaves a sane one alone", async () => {
    const h = createHarness();
    await h.load(extension);
    const big: Record<string, unknown> = { command: "x", timeout: 999_999_999 };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t1", input: big });
    expect(big["timeout"]).toBe(MAX_TIMEOUT_MS);

    const ok: Record<string, unknown> = { command: "x", timeout: 3000 };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t2", input: ok });
    expect(ok["timeout"]).toBe(3000);
  });

  it("ignores non-bash tools", async () => {
    const h = createHarness();
    await h.load(extension);
    const input: Record<string, unknown> = { path: "a.ts" };
    await h.emitToolCall({ toolName: "read", toolCallId: "t1", input });
    expect(input["timeout"]).toBeUndefined();
  });
});

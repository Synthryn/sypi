import { describe, expect, it } from "vitest";
import { writeProfile } from "../../core/index.ts";
import { createHarness } from "../../test/harness.ts";
import extension, { applyTimeout, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS } from "./index.ts";

describe("jardopi-bash-timeout", () => {
  it("defaults a missing/invalid timeout and caps an over-long one", () => {
    expect(applyTimeout(undefined, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)).toEqual({
      timeout: DEFAULT_TIMEOUT_MS,
      changed: true,
    });
    expect(applyTimeout(0, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)).toEqual({
      timeout: DEFAULT_TIMEOUT_MS,
      changed: true,
    });
    expect(applyTimeout(-5, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)).toEqual({
      timeout: DEFAULT_TIMEOUT_MS,
      changed: true,
    });
    expect(applyTimeout(5000, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)).toEqual({
      timeout: 5000,
      changed: false,
    });
    expect(applyTimeout(MAX_TIMEOUT_MS + 1, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)).toEqual({
      timeout: MAX_TIMEOUT_MS,
      changed: true,
    });
  });

  it("applies explicit non-default default/max args", () => {
    expect(applyTimeout(undefined, 1000, 5000)).toEqual({ timeout: 1000, changed: true });
    expect(applyTimeout(9000, 1000, 5000)).toEqual({ timeout: 5000, changed: true });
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

  it("uses a profile's bashTimeout override for default and max", async () => {
    const h = createHarness();
    writeProfile({ name: "personal", bashTimeout: { defaultMs: 1000, maxMs: 5000 } });
    await h.load(extension);

    const missing: Record<string, unknown> = { command: "sleep 1" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t1", input: missing });
    expect(missing["timeout"]).toBe(1000);

    const over: Record<string, unknown> = { command: "x", timeout: 9000 };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t2", input: over });
    expect(over["timeout"]).toBe(5000);
  });

  it("falls back to the code defaults when the profile omits bashTimeout", async () => {
    const h = createHarness();
    writeProfile({ name: "personal" });
    await h.load(extension);

    const input: Record<string, unknown> = { command: "sleep 1" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t1", input });
    expect(input["timeout"]).toBe(DEFAULT_TIMEOUT_MS);
  });
});

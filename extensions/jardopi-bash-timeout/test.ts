import { describe, expect, it } from "vitest";
import { writeProfile } from "../../core/index.ts";
import { createHarness } from "../../test/harness.ts";
import extension, {
  applyTimeout,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  MS_PER_SECOND,
  requestedToMs,
  timeoutHint,
} from "./index.ts";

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

  it("converts a requested seconds value to ms, passing non-numbers through", () => {
    expect(requestedToMs(120)).toBe(120_000);
    expect(requestedToMs(0.5)).toBe(500);
    expect(requestedToMs(undefined)).toBeUndefined();
    expect(requestedToMs("x")).toBe("x");
  });

  it("injects the default cap in Pi's seconds unit (real wall-clock, not 1000x)", async () => {
    const h = createHarness();
    await h.load(extension);
    const input: Record<string, unknown> = { command: "sleep 1" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t1", input });
    // Injected in seconds; Pi will multiply by 1000 back to the intended ms cap.
    expect(input["timeout"]).toBe(DEFAULT_TIMEOUT_MS / MS_PER_SECOND);
    expect((input["timeout"] as number) * MS_PER_SECOND).toBe(DEFAULT_TIMEOUT_MS);
  });

  it("caps an excessive timeout at the max in seconds and leaves a sane one alone", async () => {
    const h = createHarness();
    await h.load(extension);
    const big: Record<string, unknown> = { command: "x", timeout: 999_999_999 };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t1", input: big });
    expect(big["timeout"]).toBe(MAX_TIMEOUT_MS / MS_PER_SECOND);

    // Regression: a request between the max in seconds and the max in ms (the
    // old buggy comparison unit) must still be capped, not slip through.
    const mid: Record<string, unknown> = { command: "x", timeout: 1000 };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t2", input: mid });
    expect(mid["timeout"]).toBe(MAX_TIMEOUT_MS / MS_PER_SECOND);

    const ok: Record<string, unknown> = { command: "x", timeout: 30 };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t3", input: ok });
    expect(ok["timeout"]).toBe(30);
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
    expect(missing["timeout"]).toBe(1000 / MS_PER_SECOND);

    const over: Record<string, unknown> = { command: "x", timeout: 9000 };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t2", input: over });
    expect(over["timeout"]).toBe(5000 / MS_PER_SECOND);
  });

  it("falls back to the code defaults when the profile omits bashTimeout", async () => {
    const h = createHarness();
    writeProfile({ name: "personal" });
    await h.load(extension);

    const input: Record<string, unknown> = { command: "sleep 1" };
    await h.emitToolCall({ toolName: "bash", toolCallId: "t1", input });
    expect(input["timeout"]).toBe(DEFAULT_TIMEOUT_MS / MS_PER_SECOND);
  });

  it("derives the retry hint (with the reported cap) only from a timeout kill", () => {
    expect(timeoutHint("out\n\nCommand timed out after 120 seconds")).toBe(
      "killed at 120s cap — re-run with a longer timeout (profile bashTimeout)",
    );
    expect(timeoutHint([{ type: "text", text: "Command timed out after 5 seconds" }])).toBe(
      "killed at 5s cap — re-run with a longer timeout (profile bashTimeout)",
    );
    expect(timeoutHint("Command exited with code 1")).toBeUndefined();
    expect(timeoutHint("hello")).toBeUndefined();
  });

  it("appends the retry hint to a timeout-killed bash result", async () => {
    const h = createHarness();
    await h.load(extension);
    const result = await h.emitToolResult({
      toolName: "bash",
      toolCallId: "t1",
      input: { command: "sleep 999" },
      content: [{ type: "text", text: "Command timed out after 120 seconds" }],
      isError: true,
    });
    const text = result.content.map((b) => b.text ?? "").join("");
    expect(text).toContain(
      "killed at 120s cap — re-run with a longer timeout (profile bashTimeout)",
    );
  });

  it("leaves a normally-completed bash result untouched", async () => {
    const h = createHarness();
    await h.load(extension);
    const result = await h.emitToolResult({
      toolName: "bash",
      toolCallId: "t1",
      input: { command: "echo hi" },
      content: [{ type: "text", text: "hi\n" }],
    });
    const text = result.content.map((b) => b.text ?? "").join("");
    expect(text).not.toContain("killed at");
    expect(result.content).toHaveLength(1);
  });
});

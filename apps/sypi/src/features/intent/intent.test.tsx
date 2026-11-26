import { afterEach, describe, expect, it } from "vitest";
import { configWith, mountFeature } from "../testing.tsx";
import { intent } from "./index.tsx";
import { formatElapsed } from "./model.ts";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  mounted = await mountFeature(intent, ["intent"], { settings });
  mounted.client.switchSession("s1");
  return mounted;
}
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

describe("intent line", () => {
  it("is empty when idle, shows the running tool with elapsed time and clears on finish", async () => {
    const { view, emit, settle } = await mount();
    expect(view.frame().trim()).toBe("");
    emit({
      type: "tool.started",
      sessionId: "s1",
      seq: 1,
      callId: "c1",
      tool: "bash",
      startedAt: 10,
    });
    await settle();
    expect(view.frame()).toContain("bash 0.0s");
    emit({ type: "tool.elapsed", sessionId: "s1", seq: 2, callId: "c1", elapsedMs: 2400 });
    await settle();
    expect(view.frame()).toContain("bash 2.4s");
    emit({
      type: "tool.finished",
      sessionId: "s1",
      seq: 3,
      callId: "c1",
      elapsedMs: 2500,
      outcome: "completed",
    });
    await settle();
    expect(view.frame().trim()).toBe("");
  });

  it("shows the stated intent while a run is active and clears when the run ends", async () => {
    const { view, emit, settle } = await mount();
    emit(
      { type: "run.started", sessionId: "s1", seq: 1, runId: "r1" },
      { type: "run.intent", sessionId: "s1", seq: 2, text: "Reading the config" },
    );
    await settle();
    expect(view.frame()).toContain("Reading the config");
    emit({
      type: "tool.started",
      sessionId: "s1",
      seq: 3,
      callId: "c1",
      tool: "read",
      startedAt: 1,
    });
    await settle();
    expect(view.frame()).toContain("Reading the config");
    expect(view.frame()).toContain("read 0.0s");
    emit({ type: "run.finished", sessionId: "s1", seq: 4, runId: "r1", status: "done" });
    emit({
      type: "tool.finished",
      sessionId: "s1",
      seq: 5,
      callId: "c1",
      elapsedMs: 10,
      outcome: "completed",
    });
    await settle();
    expect(view.frame().trim()).toBe("");
  });

  it("drops the stated intent and a tool the run left open when the run ends", async () => {
    const { view, emit, settle } = await mount();
    emit(
      { type: "run.started", sessionId: "s1", seq: 1, runId: "r1" },
      { type: "run.intent", sessionId: "s1", seq: 2, text: "Wait for background jobs" },
      { type: "tool.started", sessionId: "s1", seq: 3, callId: "c1", tool: "wait", startedAt: 1 },
    );
    await settle();
    expect(view.frame()).toContain("Wait for background jobs");
    // The runtime never reported the wait's end; the run ending is what closes it.
    emit({ type: "run.finished", sessionId: "s1", seq: 4, runId: "r1", status: "cancelled" });
    await settle();
    expect(view.frame().trim()).toBe("");
    // A later run starts without the old words or the old tool.
    emit({ type: "run.started", sessionId: "s1", seq: 5, runId: "r2" });
    await settle();
    expect(view.frame()).not.toContain("Wait for background jobs");
    expect(view.frame()).not.toContain("wait ");
  });

  it("the working label, spinner and units are settings", async () => {
    const { view, emit, config, settle } = await mount({
      intent: { working: "thinking hard", spinner: "*" },
    });
    emit({ type: "run.started", sessionId: "s1", seq: 1, runId: "r1" });
    await settle();
    expect(view.frame()).toContain("* thinking hard");
    config.set(configWith({ intent: { working: "busy", spinner: "" } }));
    await settle();
    expect(view.frame()).toContain("busy");
    expect(view.frame()).not.toContain("*");
  });

  it("formats minutes and seconds with the configured units", () => {
    const config = configWith({ intent: { unitSeconds: "sec", unitMinutes: "min" } }).intent;
    expect(formatElapsed(65_000, config)).toBe("1min05sec");
    expect(formatElapsed(1500, config)).toBe("1.5sec");
  });

  it("leaves a generic tool name out of the line, and the hidden names are a setting", async () => {
    const { view, emit, config, settle } = await mount();
    emit(
      { type: "run.started", sessionId: "s1", seq: 1, runId: "r1" },
      { type: "run.intent", sessionId: "s1", seq: 2, text: "Call subagents delegate" },
      {
        type: "tool.started",
        sessionId: "s1",
        seq: 3,
        callId: "c1",
        tool: "mcp-tool",
        startedAt: 1,
      },
    );
    await settle();
    expect(view.frame()).toContain("Call subagents delegate  \u00b7  0.0s");
    expect(view.frame()).not.toContain("mcp-tool");
    config.set(configWith({ intent: { hiddenTools: "" } }));
    await settle();
    expect(view.frame()).toContain("mcp-tool 0.0s");
  });
});

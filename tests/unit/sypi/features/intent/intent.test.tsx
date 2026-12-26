import { afterEach, describe, expect, it, vi } from "vitest";
import { configWith, mountFeature } from "../testing.tsx";
import { intent } from "../../../../../apps/sypi/src/features/intent/index.tsx";
import { formatElapsed } from "../../../../../apps/sypi/src/features/intent/model.ts";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  mounted = await mountFeature(intent, ["intent"], { settings });
  mounted.client.switchSession("s1");
  return mounted;
}
/** Elapsed times stay what the runtime reported, however long the machine takes to draw them. */
const EXACT = { progress: { smoothElapsed: false } };
/** What moves the spinner and the elapsed counter between the runtime's reports. */
const CLOCK = ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] as const;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
  vi.useRealTimers();
});

describe("intent line", () => {
  it("is empty when idle, shows the running tool with elapsed time and clears on finish", async () => {
    const { view, emit, settle } = await mount(EXACT);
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
    const { view, emit, settle } = await mount(EXACT);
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
    expect(formatElapsed(10_400, config)).toBe("10sec");
  });

  it("leaves a generic tool name out of the line, and the hidden names are a setting", async () => {
    const { view, emit, config, settle } = await mount(EXACT);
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
    config.set(configWith({ ...EXACT, intent: { hiddenTools: "" } }));
    await settle();
    expect(view.frame()).toContain("mcp-tool 0.0s");
  });

  it.each([
    ["gem", "\u25c7"],
    ["line", "-"],
    ["pulse", "\u00b7"],
    ["dots", "\u280b"],
  ])("the %s spinner style draws its own frames", async (style, glyph) => {
    const { view, emit, settle } = await mount({ intent: { spinnerStyle: style } });
    vi.useFakeTimers({ toFake: [...CLOCK] });
    emit({ type: "run.started", sessionId: "s1", seq: 1, runId: "r1" });
    await settle();
    expect(view.frame()).toContain(`${glyph} working`);
  });

  it("the spinner steps while a run is active, and holds one frame with reduced motion", async () => {
    const { view, emit, config, settle } = await mount({
      intent: { spinnerStyle: "gem", spinnerMs: 40 },
    });
    vi.useFakeTimers({ toFake: [...CLOCK] });
    emit({ type: "run.started", sessionId: "s1", seq: 1, runId: "r1" });
    await settle();
    const first = view.frame();
    await vi.advanceTimersByTimeAsync(60);
    await settle();
    expect(view.frame()).not.toBe(first);
    config.set(
      configWith({
        intent: { spinnerStyle: "gem", spinnerMs: 40 },
        progress: { reduceMotion: true },
      }),
    );
    await settle();
    const held = view.frame();
    await vi.advanceTimersByTimeAsync(200);
    await settle();
    expect(view.frame()).toBe(held);
  });

  it("keeps a running tool's time counting between the runtime's reports", async () => {
    const { view, emit, config, settle } = await mount({ progress: { tickMs: 50 } });
    vi.useFakeTimers({ toFake: [...CLOCK] });
    emit(
      { type: "run.started", sessionId: "s1", seq: 1, runId: "r1" },
      { type: "tool.started", sessionId: "s1", seq: 2, callId: "c1", tool: "bash", startedAt: 1 },
    );
    await settle();
    expect(view.frame()).toContain("bash 0.0s");
    await vi.advanceTimersByTimeAsync(200);
    await settle();
    expect(view.frame()).not.toContain("bash 0.0s");
    config.set(configWith({ progress: { smoothElapsed: false } }));
    await settle();
    expect(view.frame()).toContain("bash 0.0s");
  });

  it("reads plainly as working while a tool waits for approval", async () => {
    const { view, emit, settle } = await mount();
    emit(
      { type: "run.started", sessionId: "s1", seq: 1, runId: "r1" },
      { type: "tool.started", sessionId: "s1", seq: 2, callId: "c1", tool: "bash", startedAt: 1 },
      { type: "approval.requested", sessionId: "s1", seq: 3, approvalId: "a1", prompt: "run" },
    );
    await settle();
    expect(view.frame()).toContain("working");
    expect(view.frame()).not.toContain("bash");
  });

  it("reads plainly as working while the model waits on a question", async () => {
    const { view, emit, settle } = await mount();
    emit(
      { type: "run.started", sessionId: "s1", seq: 1, runId: "r1" },
      { type: "tool.started", sessionId: "s1", seq: 2, callId: "c1", tool: "ask", startedAt: 1 },
      {
        type: "ask.requested",
        sessionId: "s1",
        seq: 3,
        askId: "q1",
        callId: "c1",
        mode: "single",
        question: "Which one?",
        options: [{ label: "yes", description: "" }],
        recommended: [],
        deadline: null,
      },
    );
    await settle();
    expect(view.frame()).toContain("working");
    expect(view.frame()).not.toMatch(/\bask\b/u);
  });

  it("says it waits for your answer, without spinner or stop hint, while compaction asks", async () => {
    const { view, app, emit, settle } = await mount({ intent: { spinner: "*" } });
    emit({ type: "run.started", sessionId: "s1", seq: 1, runId: "r1" });
    app.set((state) => ({ ...state, compactionAsked: "s1", queuedPrompts: 2 }));
    await settle();
    expect(view.frame()).toContain("Waiting for your answer \u00b7 2 prompts wait");
    expect(view.frame()).not.toContain("*");
    expect(view.frame()).not.toContain("Esc");
    app.set((state) => ({ ...state, compactionAsked: undefined }));
    await settle();
    expect(view.frame()).toContain("* working");
  });
});

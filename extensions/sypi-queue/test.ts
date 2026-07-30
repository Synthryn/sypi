import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { profilePath, readProfile, writeProfile, writeState } from "../../core/profile.ts";
import { writeJsonState } from "../../core/state.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, { cancelAt, listText, pillText, routeInput } from "./index.ts";
import { DEFAULT_WATCHDOG_MS, queueStatePath } from "./store.ts";

/** Write an armed profile with a `queue.defaultLane` and make it active for this harness. */
function activateDefaultLane(lane: "steer" | "followUp"): void {
  writeFileSync(
    profilePath("t242"),
    JSON.stringify({ queue: { enabled: true, defaultLane: lane } }),
  );
  writeState({ activeProfile: "t242" });
}

/** Content of every message the harness has captured, in order. */
function delivered(h: Harness): unknown[] {
  return h.sentMessages.map((m) => (m as { content?: unknown }).content);
}

interface InputResult {
  action: "continue" | "handled" | "transform";
}

/** Fire an input event; `streaming` mimics a mid-run submission. */
async function typeInput(
  h: Harness,
  text: string,
  streaming: boolean,
  source: "interactive" | "extension" = "interactive",
): Promise<InputResult> {
  const results = await h.emit("input", {
    type: "input",
    text,
    source,
    ...(streaming ? { streamingBehavior: "steer" } : {}),
  });
  return results[0] as InputResult;
}

describe("sypi-queue routeInput / pillText / cancelAt", () => {
  it("routes bare text to steer and >> to follow-up", () => {
    expect(routeInput("do the thing")).toEqual({ lane: "steer", text: "do the thing" });
    expect(routeInput(">> later thought")).toEqual({ lane: "followUp", text: "later thought" });
  });

  it("routes << to steer and honors the fallback lane for bare text", () => {
    expect(routeInput("<< do it now")).toEqual({ lane: "steer", text: "do it now" });
    // An explicit marker wins over the fallback in both directions.
    expect(routeInput("<< now", "followUp")).toEqual({ lane: "steer", text: "now" });
    expect(routeInput(">> later", "steer")).toEqual({ lane: "followUp", text: "later" });
    // A bare line takes whatever fallback (profile default) is supplied.
    expect(routeInput("bare", "followUp")).toEqual({ lane: "followUp", text: "bare" });
  });

  it("summarises lane depths for the pill", () => {
    expect(pillText({ steer: [], followUp: [] })).toBeUndefined();
    expect(pillText({ steer: ["a", "b"], followUp: ["c"] })).toBe("queue: 2 steer, 1 follow-up");
  });

  it("cancels the nth item across the combined order", () => {
    const lanes = { steer: ["s1", "s2"], followUp: ["f1"] };
    expect(cancelAt(lanes, 3)).toBe("f1");
    expect(cancelAt(lanes, 1)).toBe("s1");
    expect(cancelAt(lanes, 9)).toBeUndefined();
    expect(listText(lanes).split("\n")[0]).toBe("1. [steer] s2");
  });

  it("advertises every affordance on an empty and a populated listing", () => {
    const empty = listText({ steer: [], followUp: [] });
    const populated = listText({ steer: ["s1"], followUp: [] });
    expect(empty.startsWith("queue: empty")).toBe(true);
    for (const affordance of [">> follow-up", "<< steer", "/q cancel <n>", "/q clear", "/q off"]) {
      expect(empty).toContain(affordance);
      expect(populated).toContain(affordance);
    }
  });
});

describe("sypi-queue input capture", () => {
  let h: Harness;
  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
  });

  it("captures input typed during a run with no command and no arming step", async () => {
    const result = await typeInput(h, "hello", true);
    expect(result.action).toBe("handled");
    // Captured, not delivered yet.
    expect(h.sentMessages.length).toBe(0);
  });

  it("queues input typed during a run and submits it once the run settles", async () => {
    await typeInput(h, "mid-run thought", true);
    expect(delivered(h)).toEqual([]);
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(delivered(h)).toEqual(["mid-run thought"]);
  });

  it("leaves idle input alone — it is a normal turn, not a queued line", async () => {
    const result = await typeInput(h, "hello", false);
    expect(result.action).toBe("continue");
    expect(h.sentMessages.length).toBe(0);
  });

  it("swallows nothing that is not an interactive submission", async () => {
    // Programmatic and overlay-driven prompts arrive as a non-interactive
    // source; capturing those would eat an answer and recurse on delivery.
    const result = await typeInput(h, "an answer", true, "extension");
    expect(result.action).toBe("continue");
  });

  it("passes input through once explicitly disarmed", async () => {
    await h.runCommand("queue", "off");
    const result = await typeInput(h, "hello", true);
    expect(result.action).toBe("continue");
  });

  it("answers to /q as well, so the short word keeps working", async () => {
    await h.runCommand("q", "off");
    expect((await typeInput(h, "passed through", true)).action).toBe("continue");
    await h.runCommand("q", "on");
    expect((await typeInput(h, "steer this", true)).action).toBe("handled");
  });
});

describe("sypi-queue boundary delivery", () => {
  let h: Harness;
  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
    await h.runCommand("queue", "on");
  });

  it("flushes the steer lane at turn_end, holds follow-up", async () => {
    await typeInput(h, "steer one", true);
    await typeInput(h, ">> after the run", true);
    await h.emit("turn_end", { type: "turn_end" });
    expect(h.sentMessages.map((m) => (m as { content?: unknown }).content)).toEqual(["steer one"]);
  });

  it("flushes steer then follow-up at agent_settled", async () => {
    await typeInput(h, "steer one", true);
    await typeInput(h, ">> after the run", true);
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(h.sentMessages.map((m) => (m as { content?: unknown }).content)).toEqual([
      "steer one",
      "after the run",
    ]);
  });

  it("delivers a whole batch FIFO", async () => {
    await typeInput(h, "a", true);
    await typeInput(h, "b", true);
    await typeInput(h, "c", true);
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(h.sentMessages.map((m) => (m as { content?: unknown }).content)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});

describe("sypi-queue two-lane steer at the tool boundary", () => {
  let h: Harness;
  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
    await h.runCommand("queue", "on");
  });

  it("flushes the steer lane at the next tool boundary (between tool exec and next LLM call)", async () => {
    await typeInput(h, "steer this", true);
    // Nothing is delivered until a boundary is reached.
    expect(delivered(h)).toEqual([]);
    await h.emit("tool_result", {
      type: "tool_result",
      toolName: "bash",
      toolCallId: "c1",
      input: {},
      content: [{ type: "text", text: "ok" }],
      isError: false,
    });
    expect(delivered(h)).toEqual(["steer this"]);
  });

  it("holds the follow-up (queue) lane past a tool boundary until the run settles", async () => {
    await typeInput(h, ">> later", true);
    await h.emit("tool_result", {
      type: "tool_result",
      toolName: "bash",
      toolCallId: "c1",
      input: {},
      content: [{ type: "text", text: "ok" }],
      isError: false,
    });
    // A tool boundary does not drain the queue lane.
    expect(delivered(h)).toEqual([]);
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(delivered(h)).toEqual(["later"]);
  });

  it("passes the tool result through unmodified — the running turn is not killed", async () => {
    await typeInput(h, "steer this", true);
    const result = await h.emitToolResult({
      toolName: "bash",
      toolCallId: "c1",
      input: {},
      content: [{ type: "text", text: "original output" }],
      isError: false,
    });
    // The steer message flushed at the boundary...
    expect(delivered(h)).toEqual(["steer this"]);
    // ...but the tool result itself is untouched (no patch, no abort).
    expect(result.content).toEqual([{ type: "text", text: "original output" }]);
    expect(result.isError).toBe(false);
  });
});

describe("sypi-queue profile default lane", () => {
  let h: Harness;
  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
    await h.runCommand("queue", "on");
  });

  it("routes a bare line to the profile default (followUp) — held until settle", async () => {
    activateDefaultLane("followUp");
    await typeInput(h, "bare thought", true);
    await h.emit("tool_result", {
      type: "tool_result",
      toolName: "bash",
      toolCallId: "c1",
      input: {},
      content: [{ type: "text", text: "ok" }],
      isError: false,
    });
    // Default is followUp, so a tool boundary does not deliver it.
    expect(delivered(h)).toEqual([]);
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(delivered(h)).toEqual(["bare thought"]);
  });

  it("lets << override a followUp default back to the steer lane", async () => {
    activateDefaultLane("followUp");
    await typeInput(h, "<< urgent", true);
    await h.emit("tool_result", {
      type: "tool_result",
      toolName: "bash",
      toolCallId: "c1",
      input: {},
      content: [{ type: "text", text: "ok" }],
      isError: false,
    });
    expect(delivered(h)).toEqual(["urgent"]);
  });
});

describe("sypi-queue /q command", () => {
  let h: Harness;
  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
    await h.runCommand("queue", "on");
  });

  it("cancel removes a queued item so it is not delivered", async () => {
    await typeInput(h, "keep", true);
    await typeInput(h, "drop", true);
    await h.runCommand("queue", "cancel 2");
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(h.sentMessages.map((m) => (m as { content?: unknown }).content)).toEqual(["keep"]);
  });

  it("clear empties every lane", async () => {
    await typeInput(h, "one", true);
    await typeInput(h, ">> two", true);
    await h.runCommand("queue", "clear");
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(h.sentMessages.length).toBe(0);
  });
});

describe("sypi-queue flush watchdog", () => {
  let h: Harness;
  beforeEach(async () => {
    vi.useFakeTimers();
    h = createHarness();
    await h.load(extension);
    await h.runCommand("queue", "on");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("force-flushes both lanes after the default timeout when no boundary event arrives", async () => {
    await typeInput(h, "wedged steer", true);
    await typeInput(h, ">> wedged follow-up", true);
    await vi.advanceTimersByTimeAsync(DEFAULT_WATCHDOG_MS - 1);
    expect(delivered(h)).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(delivered(h)).toEqual(["wedged steer", "wedged follow-up"]);
  });

  it("does not fire after a boundary event already drained the lanes", async () => {
    await typeInput(h, "steer this", true);
    await h.emit("tool_result", {
      type: "tool_result",
      toolName: "bash",
      toolCallId: "c1",
      input: {},
      content: [{ type: "text", text: "ok" }],
      isError: false,
    });
    expect(delivered(h)).toEqual(["steer this"]);
    await vi.advanceTimersByTimeAsync(DEFAULT_WATCHDOG_MS * 3);
    // No duplicate delivery — the drain cleared the watchdog.
    expect(delivered(h)).toEqual(["steer this"]);
  });

  it("does not fire after /q clear emptied the lanes", async () => {
    await typeInput(h, "abandoned", true);
    await h.runCommand("queue", "clear");
    await vi.advanceTimersByTimeAsync(DEFAULT_WATCHDOG_MS * 3);
    expect(delivered(h)).toEqual([]);
  });

  it("honors a profile-tuned queue.watchdogMs", async () => {
    writeFileSync(
      profilePath("t303"),
      JSON.stringify({ queue: { enabled: true, watchdogMs: 5_000 } }),
    );
    writeState({ activeProfile: "t303" });
    await typeInput(h, "fast flush", true);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(delivered(h)).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(delivered(h)).toEqual(["fast flush"]);
  });
});

describe("sypi-queue armed-state migration (legacy state.json -> profile)", () => {
  let h: Harness;
  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
  });

  it("honors the legacy armed flag before migration runs", async () => {
    writeJsonState(queueStatePath(), { enabled: true });
    expect((await typeInput(h, "captured", true)).action).toBe("handled");
  });

  it("honors a legacy disarm, so an existing opt-out survives the new default", async () => {
    writeJsonState(queueStatePath(), { enabled: false });
    expect((await typeInput(h, "passed through", true)).action).toBe("continue");
  });

  it("folds the legacy flag into the profile on session_start, then retires it", async () => {
    writeJsonState(queueStatePath(), { enabled: true });
    writeProfile({ name: "personal" });
    writeState({ activeProfile: "personal" });
    await h.emit("session_start", { type: "session_start" });
    expect(readProfile("personal")?.queue?.enabled).toBe(true);
    // Honored once — the legacy file no longer carries the flag.
    expect(JSON.parse(readFileSync(queueStatePath(), "utf8"))).toEqual({});
    expect((await typeInput(h, "still captured", true)).action).toBe("handled");
  });

  it("never clobbers a hand-set profile value — the profile wins over the legacy flag", async () => {
    writeJsonState(queueStatePath(), { enabled: true });
    writeProfile({ name: "personal", queue: { enabled: false } });
    writeState({ activeProfile: "personal" });
    expect((await typeInput(h, "ignored", true)).action).toBe("continue");
    await h.emit("session_start", { type: "session_start" });
    expect(readProfile("personal")?.queue?.enabled).toBe(false);
  });

  it("leaves the legacy flag in place when no profile file exists yet", async () => {
    writeJsonState(queueStatePath(), { enabled: true });
    await h.emit("session_start", { type: "session_start" });
    expect(JSON.parse(readFileSync(queueStatePath(), "utf8"))).toEqual({ enabled: true });
    expect((await typeInput(h, "still honored", true)).action).toBe("handled");
  });
});

describe("sypi-queue /q as a fast toggle over the profile", () => {
  let h: Harness;
  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
  });

  it("/q on and /q off persist queue.enabled on the active profile", async () => {
    await h.runCommand("queue", "on");
    expect(readProfile("personal")?.queue?.enabled).toBe(true);
    expect((await typeInput(h, "captured", true)).action).toBe("handled");
    await h.runCommand("queue", "off");
    expect(readProfile("personal")?.queue?.enabled).toBe(false);
    expect((await typeInput(h, "passed through", true)).action).toBe("continue");
  });

  it("preserves the profile's other queue fields on toggle", async () => {
    writeFileSync(profilePath("t303"), JSON.stringify({ queue: { defaultLane: "followUp" } }));
    writeState({ activeProfile: "t303" });
    await h.runCommand("queue", "on");
    expect(readProfile("t303")?.queue).toEqual({ defaultLane: "followUp", enabled: true });
  });
});

import { writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { profilePath, writeState } from "../../core/index.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, { cancelAt, listText, pillText, routeInput } from "./index.ts";

/** Write a profile with a `queue.defaultLane` and make it active for this harness. */
function activateDefaultLane(lane: "steer" | "followUp"): void {
  writeFileSync(profilePath("t242"), JSON.stringify({ queue: { defaultLane: lane } }));
  writeState({ activeProfile: "t242" });
}

/** Content of every message the harness has captured, in order. */
function delivered(h: Harness): unknown[] {
  return h.sentMessages.map((m) => (m as { content?: unknown }).content);
}

interface InputResult {
  action: "continue" | "handled" | "transform";
}

/** Fire an interactive input event; `streaming` mimics a mid-run submission. */
async function typeInput(h: Harness, text: string, streaming: boolean): Promise<InputResult> {
  const results = await h.emit("input", {
    type: "input",
    text,
    source: "interactive",
    ...(streaming ? { streamingBehavior: "steer" } : {}),
  });
  return results[0] as InputResult;
}

describe("jardopi-queue routeInput / pillText / cancelAt", () => {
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
    expect(listText(lanes)).toBe("1. [steer] s2");
  });
});

describe("jardopi-queue input capture", () => {
  let h: Harness;
  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
  });

  it("passes input through when disarmed (default off)", async () => {
    const result = await typeInput(h, "hello", true);
    expect(result.action).toBe("continue");
  });

  it("passes idle input through even when armed", async () => {
    await h.runCommand("q", "on");
    const result = await typeInput(h, "hello", false);
    expect(result.action).toBe("continue");
  });

  it("captures streaming input into the steer lane when armed", async () => {
    await h.runCommand("q", "on");
    const result = await typeInput(h, "steer this", true);
    expect(result.action).toBe("handled");
    // The captured text is not delivered yet.
    expect(h.sentMessages.length).toBe(0);
  });
});

describe("jardopi-queue boundary delivery", () => {
  let h: Harness;
  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
    await h.runCommand("q", "on");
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

describe("jardopi-queue two-lane steer at the tool boundary (T-242)", () => {
  let h: Harness;
  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
    await h.runCommand("q", "on");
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

describe("jardopi-queue profile default lane (T-242)", () => {
  let h: Harness;
  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
    await h.runCommand("q", "on");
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

describe("jardopi-queue /q command", () => {
  let h: Harness;
  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
    await h.runCommand("q", "on");
  });

  it("cancel removes a queued item so it is not delivered", async () => {
    await typeInput(h, "keep", true);
    await typeInput(h, "drop", true);
    await h.runCommand("q", "cancel 2");
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(h.sentMessages.map((m) => (m as { content?: unknown }).content)).toEqual(["keep"]);
  });

  it("clear empties every lane", async () => {
    await typeInput(h, "one", true);
    await typeInput(h, ">> two", true);
    await h.runCommand("q", "clear");
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(h.sentMessages.length).toBe(0);
  });
});

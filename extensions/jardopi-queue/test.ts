import { beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, { cancelAt, listText, pillText, routeInput } from "./index.ts";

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

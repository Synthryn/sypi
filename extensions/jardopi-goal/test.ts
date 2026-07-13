import { beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension from "./index.ts";

describe("jardopi-goal", () => {
  let h: Harness;

  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
  });

  it("write sets footer status and persists a session entry", async () => {
    const result = await h.callTool("goal", {
      op: "write",
      text: "ship v1",
      criteria: "check green",
    });
    expect(result.isError).not.toBe(true);
    expect(h.statuses.get("jardopi-goal")).toBe("◎ ship v1");
    const entry = h.entries.find((e) => e.customType === "jardopi.goal");
    expect(entry).toBeDefined();
    const read = await h.callTool("goal", { op: "read" });
    expect(read.content[0]?.text).toContain("ship v1");
    expect(read.content[0]?.text).toContain("check green");
  });

  it("re-engages a settled agent while the goal is active", async () => {
    await h.callTool("goal", { op: "write", text: "ship v1" });
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(h.sentMessages.length).toBe(1);
    const message = h.sentMessages[0] as { content?: unknown };
    expect(String(message.content)).toContain("ship v1");
    expect(String(message.content)).toContain("goal op:clear");
  });

  it("clear removes the footer and stops continuations", async () => {
    await h.callTool("goal", { op: "write", text: "ship v1" });
    await h.callTool("goal", { op: "clear" });
    expect(h.statuses.has("jardopi-goal")).toBe(false);
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(h.sentMessages.length).toBe(0);
    const read = await h.callTool("goal", { op: "read" });
    expect(read.content[0]?.text).toBe("no active goal");
  });

  it("restores the goal from session entries on session_start", async () => {
    h.entries.push({
      type: "custom",
      customType: "jardopi.goal",
      data: { goal: { text: "restored goal", continuations: 3 } },
    });
    await h.emit("session_start", { type: "session_start", reason: "resume" });
    expect(h.statuses.get("jardopi-goal")).toBe("◎ restored goal");
  });

  it("caps continuations so a stuck goal cannot loop forever", async () => {
    await h.callTool("goal", { op: "write", text: "endless" });
    for (let i = 0; i < 60; i += 1) {
      await h.emit("agent_settled", { type: "agent_settled" });
    }
    expect(h.sentMessages.length).toBe(50);
  });

  it("rejects write without text", async () => {
    const result = await h.callTool("goal", { op: "write" });
    expect(result.isError).toBe(true);
  });
});

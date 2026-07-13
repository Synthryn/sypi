import { describe, expect, it } from "vitest";
import { createHarness } from "../../test/harness.ts";
import extension, { collectToolCallIds, stripOrphans } from "./index.ts";

const paired = [
  { role: "user", content: "hi" },
  { role: "assistant", content: [{ type: "toolCall", id: "call-1", name: "bash" }] },
  { role: "toolResult", toolCallId: "call-1", content: [{ type: "text", text: "ok" }] },
];

const withOrphan = [
  ...paired,
  { role: "toolResult", toolCallId: "call-ghost", content: [{ type: "text", text: "orphan" }] },
];

describe("jardopi-tool-pair-guard", () => {
  it("collects assistant tool-call ids", () => {
    expect([...collectToolCallIds(paired)]).toEqual(["call-1"]);
  });

  it("keeps paired results, drops orphans", () => {
    expect(stripOrphans(paired)).toHaveLength(3);
    const cleaned = stripOrphans(withOrphan);
    expect(cleaned).toHaveLength(3);
    expect(cleaned.some((m) => m.toolCallId === "call-ghost")).toBe(false);
    expect(cleaned.some((m) => m.toolCallId === "call-1")).toBe(true);
  });

  it("returns a patch only when something was stripped", async () => {
    const h = createHarness();
    await h.load(extension);

    const clean = (await h.emit("context", {
      type: "context",
      messages: [...paired],
    })) as Array<unknown>;
    expect(clean[0]).toBeUndefined();

    const [patched] = (await h.emit("context", {
      type: "context",
      messages: [...withOrphan],
    })) as Array<{ messages: unknown[] }>;
    expect(patched?.messages).toHaveLength(3);
  });
});

import { describe, expect, it } from "vitest";
import { createHarness } from "../../test/harness.ts";
import extension, {
  collectToolCallIds,
  collectToolResultIds,
  stripDanglingCalls,
  stripOrphans,
} from "./index.ts";

type Msg = { role: string; content?: unknown; toolCallId?: string };

const paired = [
  { role: "user", content: "hi" },
  { role: "assistant", content: [{ type: "toolCall", id: "call-1", name: "bash" }] },
  { role: "toolResult", toolCallId: "call-1", content: [{ type: "text", text: "ok" }] },
];

const withOrphan = [
  ...paired,
  { role: "toolResult", toolCallId: "call-ghost", content: [{ type: "text", text: "orphan" }] },
];

// Interrupt mid-turn: an assistant tool call with no result ever produced.
const danglingOnly: Msg[] = [
  { role: "user", content: "hi" },
  { role: "assistant", content: [{ type: "toolCall", id: "call-2", name: "bash" }] },
];

const danglingWithText: Msg[] = [
  { role: "user", content: "hi" },
  {
    role: "assistant",
    content: [
      { type: "text", text: "checking" },
      { type: "toolCall", id: "call-2", name: "bash" },
    ],
  },
];

const mixedCalls: Msg[] = [
  { role: "user", content: "hi" },
  {
    role: "assistant",
    content: [
      { type: "toolCall", id: "call-1", name: "bash" },
      { type: "toolCall", id: "call-2", name: "bash" },
    ],
  },
  { role: "toolResult", toolCallId: "call-1", content: [{ type: "text", text: "ok" }] },
];

function partsOf(message: Msg): readonly unknown[] {
  return Array.isArray(message.content) ? message.content : [];
}

function hasCall(parts: readonly unknown[], id: string): boolean {
  return parts.some(
    (part) =>
      typeof part === "object" &&
      part !== null &&
      (part as { type?: unknown }).type === "toolCall" &&
      (part as { id?: unknown }).id === id,
  );
}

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

  it("collects tool-result ids", () => {
    expect([...collectToolResultIds(mixedCalls)]).toEqual(["call-1"]);
  });

  it("keeps paired calls, drops dangling ones", () => {
    // A resolved pair is untouched.
    expect(stripDanglingCalls(paired)).toHaveLength(3);

    // A dangling call that was the message's only content drops the message.
    const trimmed = stripDanglingCalls(danglingOnly);
    expect(trimmed).toHaveLength(1);
    expect(trimmed[0]?.role).toBe("user");

    // A dangling call beside text keeps the message, minus the call.
    const kept = stripDanglingCalls(danglingWithText);
    expect(kept).toHaveLength(2);
    expect(partsOf(kept[1] as Msg)).toHaveLength(1);
    expect(hasCall(partsOf(kept[1] as Msg), "call-2")).toBe(false);

    // A resolved call and a dangling call in one message: keep the resolved.
    const pruned = stripDanglingCalls(mixedCalls);
    expect(pruned).toHaveLength(3);
    const callParts = partsOf(pruned[1] as Msg);
    expect(hasCall(callParts, "call-1")).toBe(true);
    expect(hasCall(callParts, "call-2")).toBe(false);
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

  it("strips a dangling tool call before the provider request", async () => {
    const h = createHarness();
    await h.load(extension);

    const [patched] = (await h.emit("context", {
      type: "context",
      messages: [...danglingOnly],
    })) as Array<{ messages: unknown[] }>;
    expect(patched?.messages).toHaveLength(1);
  });
});

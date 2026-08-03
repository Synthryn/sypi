import { describe, expect, it } from "vitest";
import { cleanAssistantContent, cleanAssistantText } from "../src/core/output-clean.ts";

describe("output cleaning", () => {
  it("removes configured filler without changing code spans", () => {
    expect(cleanAssistantText("This is the very simple `the value`.")).toBe(
      "This is simple `the value`.",
    );
    expect(cleanAssistantText("\n    const theValue = true;\n\nActually useful.")).toBe(
      "\n    const theValue = true;\n\nuseful.",
    );
  });

  it("preserves signed text and non-text content", () => {
    const content = [
      { type: "text", text: "the answer", textSignature: "provider-bound" },
      { type: "toolCall", name: "read", arguments: { path: "the-file" } },
    ] as const;
    expect(cleanAssistantContent(content)).toBeUndefined();
  });

  it("returns only changed text parts", () => {
    expect(cleanAssistantContent([{ type: "text", text: "the answer" }])).toEqual([
      { type: "text", text: "answer" },
    ]);
  });
});

import { describe, expect, it } from "vitest";
import type { ExtensionAPI as PackagedExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
import { createHarness } from "../../../../test/harness.ts";
import redact, { Allowlist, SecretMemory, redactContent } from "./index.js";

function packagedApi(value: unknown): PackagedExtensionAPI {
  return value as PackagedExtensionAPI;
}

describe("sypi-redact", () => {
  it("masks key values, token shapes, and recurrence without storing entries", async () => {
    const harness = createHarness();
    await harness.load((api) => redact(packagedApi(api)));
    const first = await harness.emitToolResult({
      toolName: "read",
      toolCallId: "one",
      input: { path: ".env" },
      content: [{ type: "text", text: "API_KEY=sk-abcdef1234567890abcdefghij\nPORT=8080" }],
    });
    const marker = first.content[0]?.text?.split("=")[1]?.split("\n")[0] ?? "";
    expect(marker).toMatch(/^\[redacted:[^\]]+\]$/);
    expect(first.content[0]?.text).toContain("PORT=8080");
    const later = await harness.emitToolResult({
      toolName: "read",
      toolCallId: "two",
      input: { path: "log.txt" },
      content: [{ type: "text", text: "resumed sk-abcdef1234567890abcdefghij" }],
    });
    expect(later.content[0]?.text).toContain(marker);
    expect(harness.entries).toHaveLength(0);
  });

  it("preserves non-text blocks and honors host-scoped allowlist", () => {
    const token = "aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xYz3A5c7E9";
    const result = redactContent(
      [
        { type: "text", text: token },
        { type: "image", data: "abc", mimeType: "image/png" },
      ],
      new SecretMemory(),
      new Allowlist([token]),
    );
    expect(result.changed).toBe(false);
    expect(result.content[1]).toEqual({ type: "image", data: "abc", mimeType: "image/png" });
  });
});

import { expect, it } from "vitest";
import { mcpPromptCommandHold } from "./prompt-command.ts";

it("holds possible mapped commands while loading or failed, but permits a resolved empty mapping", () => {
  const draft = '/review-code {"code":"private input"}';
  expect(mcpPromptCommandHold(draft, "loading")).toBe("MCP prompt mappings loading");
  expect(mcpPromptCommandHold(draft, "failed")).toBe("MCP prompt mappings unavailable");
  expect(mcpPromptCommandHold(draft, "ready")).toBeUndefined();
  expect(mcpPromptCommandHold("ordinary message", "loading")).toBeUndefined();
  expect(mcpPromptCommandHold("ordinary message", "failed")).toBeUndefined();
});

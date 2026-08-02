import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { discover } from "../tooling/commands/scan.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("subagent tool discovery", () => {
  it("records the rendered factory under its stable agent tool name", () => {
    const found = discover(ROOT);
    expect(found.tools.get("agent")).toBe("extensions/sypi-subagents");
    expect(found.dynamicTools).not.toContain("extensions/sypi-subagents");
  });
});

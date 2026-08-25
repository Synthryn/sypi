import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { discover } from "../tooling/commands/scan.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("subagent tool discovery", () => {
  it("records the rendered factory under its stable agent tool name", () => {
    const found = discover(ROOT);
    // The agent tool moved to the optional package with the sypi-subagents
    // port; the scanner's last-registered owner wins when the frozen legacy
    // extension still registers it beside the package.
    expect(found.tools.get("agent")).toBe("packages/extensions/core/sypi-subagents");
    expect(found.dynamicTools).not.toContain("extensions/sypi-subagents");
  });
});

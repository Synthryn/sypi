import { describe, expect, it } from "vitest";
import { createHarness } from "../../../../test/harness.ts";
import {
  commandFinishedMark,
  createOscExtension,
  detectTerminal,
  hyperlink,
  linkifyCitations,
  readOscConfig,
} from "./index.js";

describe("sypi-osc", () => {
  it("writes only supported OSC families and preserves terminal-safe text", () => {
    expect(detectTerminal({ TERM: "xterm-256color", TERM_PROGRAM: "WezTerm" }, true)).toEqual({
      hyperlinks: true,
      marks: true,
      progress: true,
    });
    expect(detectTerminal({ TERM: "dumb" }, true)).toEqual({
      hyperlinks: false,
      marks: false,
      progress: false,
    });
    expect(commandFinishedMark(-1)).toContain("133;D;1");
    expect(linkifyCitations("src/main.ts:12", "/work")).toBe(
      hyperlink("file:///work/src/main.ts", "src/main.ts:12"),
    );
    expect(linkifyCitations("../secret.ts:1", "/work")).toBe("../secret.ts:1");
  });

  it("uses only validated true scoped settings", () => {
    expect(
      readOscConfig({ readScopedSettings: () => ({ hyperlinks: true, marks: "yes" }) }),
    ).toEqual({ hyperlinks: true, marks: false, progress: false });
  });

  it("rewrites interactive citations and emits enabled marks", async () => {
    const harness = createHarness();
    const writes: string[] = [];
    createOscExtension(harness.pi, {
      write: (bytes: string): void => {
        writes.push(bytes);
      },
      caps: { hyperlinks: true, marks: true, progress: false },
      readConfig: (): { hyperlinks: boolean; marks: boolean; progress: boolean } => ({
        hyperlinks: true,
        marks: true,
        progress: false,
      }),
    });
    await harness.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 0 });
    const result = await harness.emitToolResult({
      toolName: "read",
      toolCallId: "one",
      input: { path: "src/main.ts" },
      content: [{ type: "text", text: "src/main.ts:4" }],
    });
    expect(writes).toHaveLength(1);
    expect(result.content[0]?.text).toContain("file://");
  });
});

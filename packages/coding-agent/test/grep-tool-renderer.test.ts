import { type TUI } from "@synthryn/sypi-tui";
import { describe, expect, test } from "vitest";
import { createGrepToolDefinition, createGrepToolRenderer } from "../src/core/tools/grep.ts";
import { ToolExecutionComponent } from "../src/modes/interactive/components/tool-execution.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function createFakeTui(): TUI {
  return { requestRender: () => {} } as unknown as TUI;
}

function renderText(component: ToolExecutionComponent): string {
  return stripAnsi(component.render(120).join("\n"));
}

describe("grep tool renderer", () => {
  test("preserves built-in call and truncated result rendering", () => {
    initTheme("dark");
    const args = { pattern: "needle", path: "src", glob: "*.ts", limit: 1 };
    const result = {
      content: [{ type: "text" as const, text: "index.ts:1:needle\nother.ts:2:needle" }],
      details: { matchLimitReached: 1, linesTruncated: true },
      isError: false,
    };
    const transferredDefinition: ReturnType<typeof createGrepToolDefinition> = {
      ...createGrepToolDefinition(process.cwd()),
      ...createGrepToolRenderer(),
    };
    const builtIn = new ToolExecutionComponent(
      "grep",
      "grep-built-in",
      args,
      {},
      createGrepToolDefinition(process.cwd()),
      createFakeTui(),
      process.cwd(),
    );
    const transferred = new ToolExecutionComponent(
      "grep",
      "grep-transferred",
      args,
      {},
      transferredDefinition,
      createFakeTui(),
      process.cwd(),
    );

    builtIn.updateResult(result);
    transferred.updateResult(result);
    expect(renderText(transferred)).toBe(renderText(builtIn));
  });
});

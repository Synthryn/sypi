import { type TUI } from "@synthryn/sypi-tui";
import { describe, expect, test } from "vitest";
import { createFindToolDefinition, createFindToolRenderer } from "../src/core/tools/find.ts";
import { ToolExecutionComponent } from "../src/modes/interactive/components/tool-execution.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function createFakeTui(): TUI {
  return { requestRender: () => {} } as unknown as TUI;
}

function renderText(component: ToolExecutionComponent): string {
  return stripAnsi(component.render(120).join("\n"));
}

describe("find tool renderer", () => {
  test("preserves built-in call and truncated result rendering", () => {
    initTheme("dark");
    const args = { pattern: "*.ts", path: "src", limit: 1 };
    const result = {
      content: [{ type: "text" as const, text: "index.ts\n\n[1 results limit reached]" }],
      details: { resultLimitReached: 1 },
      isError: false,
    };
    const transferredDefinition: ReturnType<typeof createFindToolDefinition> = {
      ...createFindToolDefinition(process.cwd()),
      ...createFindToolRenderer(),
    };
    const builtIn = new ToolExecutionComponent(
      "find",
      "find-built-in",
      args,
      {},
      createFindToolDefinition(process.cwd()),
      createFakeTui(),
      process.cwd(),
    );
    const transferred = new ToolExecutionComponent(
      "find",
      "find-transferred",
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

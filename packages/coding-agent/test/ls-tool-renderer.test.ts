import { type TUI } from "@synthryn/sypi-tui";
import { describe, expect, test } from "vitest";
import { createLsToolDefinition, createLsToolRenderer } from "../src/core/tools/ls.ts";
import { ToolExecutionComponent } from "../src/modes/interactive/components/tool-execution.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function createFakeTui(): TUI {
  return { requestRender: () => {} } as unknown as TUI;
}

function renderText(component: ToolExecutionComponent): string {
  return stripAnsi(component.render(120).join("\n"));
}

describe("ls tool renderer", () => {
  test("preserves built-in call and truncated result rendering", () => {
    initTheme("dark");
    const args = { path: "src", limit: 1 };
    const result = {
      content: [{ type: "text" as const, text: "index.ts\n\n[1 entries limit reached]" }],
      details: { entryLimitReached: 1 },
      isError: false,
    };
    const transferredDefinition: ReturnType<typeof createLsToolDefinition> = {
      ...createLsToolDefinition(process.cwd()),
      ...createLsToolRenderer(),
    };
    const builtIn = new ToolExecutionComponent(
      "ls",
      "ls-built-in",
      args,
      {},
      createLsToolDefinition(process.cwd()),
      createFakeTui(),
      process.cwd(),
    );
    const transferred = new ToolExecutionComponent(
      "ls",
      "ls-transferred",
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

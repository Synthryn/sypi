import { type TUI } from "@synthryn/sypi-tui";
import { describe, expect, test } from "vitest";
import { createBashToolDefinition, createBashToolRenderer } from "../src/core/tools/bash.ts";
import { ToolExecutionComponent } from "../src/modes/interactive/components/tool-execution.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function createFakeTui(): TUI {
  return {
    requestRender: () => {},
  } as unknown as TUI;
}

function renderText(component: ToolExecutionComponent): string {
  return stripAnsi(component.render(120).join("\n"));
}

describe("bash tool renderer", () => {
  test("preserves built-in call and result rendering", () => {
    initTheme("dark");
    const args = { command: "printf done", timeout: 5 };
    const result = {
      content: [{ type: "text" as const, text: "done" }],
      details: undefined,
      isError: false,
    };
    const transferredDefinition: ReturnType<typeof createBashToolDefinition> = {
      ...createBashToolDefinition(process.cwd(), { exposeSessionEnvironment: false }),
      ...createBashToolRenderer(),
    };
    const builtIn = new ToolExecutionComponent(
      "bash",
      "bash-built-in",
      args,
      {},
      createBashToolDefinition(process.cwd(), { exposeSessionEnvironment: false }),
      createFakeTui(),
      process.cwd(),
    );
    const transferred = new ToolExecutionComponent(
      "bash",
      "bash-transferred",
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

import { type TUI } from "@synthryn/sypi-tui";
import { describe, expect, test } from "vitest";
import { createWriteToolDefinition, createWriteToolRenderer } from "../src/core/tools/write.ts";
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

describe("write tool renderer", () => {
  test("preserves built-in call and error-result rendering", () => {
    initTheme("dark");
    const args = { path: "README.md", content: "one\ntwo\n" };
    const result = { content: [{ type: "text" as const, text: "write failed" }], isError: true };
    const transferredDefinition: ReturnType<typeof createWriteToolDefinition> = {
      ...createWriteToolDefinition(process.cwd()),
      ...createWriteToolRenderer(),
    };
    const builtIn = new ToolExecutionComponent(
      "write",
      "write-built-in",
      args,
      {},
      createWriteToolDefinition(process.cwd()),
      createFakeTui(),
      process.cwd(),
    );
    const transferred = new ToolExecutionComponent(
      "write",
      "write-transferred",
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

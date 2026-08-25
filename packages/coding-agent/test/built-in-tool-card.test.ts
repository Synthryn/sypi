import type { TUI } from "@synthryn/sypi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import { createAllToolDefinitions } from "../src/core/tools/index.ts";
import { ToolExecutionComponent } from "../src/modes/interactive/components/tool-execution.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function fakeTui(): TUI {
  return { requestRender: () => {} } as unknown as TUI;
}

function render(component: ToolExecutionComponent): string {
  return stripAnsi(component.render(160).join("\n"));
}

describe("package-owned built-in cards", () => {
  beforeAll(() => initTheme("dark"));

  it("keeps the settled bash truncation receipt", () => {
    const cwd = process.cwd();
    const component = new ToolExecutionComponent(
      "bash",
      "card-bash",
      { command: "generate output" },
      {},
      createAllToolDefinitions(cwd).bash,
      fakeTui(),
      cwd,
    );
    const truncation = {
      truncated: true,
      truncatedBy: "lines" as const,
      outputLines: 2000,
      totalLines: 4000,
    };
    component.updateResult({
      content: [{ type: "text", text: "line-2001\nline-4000" }],
      details: { truncation, fullOutputPath: "/tmp/sypi-bash-output.log" },
      isError: false,
    });
    expect(render(component)).toContain("Full output: /tmp/sypi-bash-output.log");
    expect(render(component)).toContain("Truncated: showing 2000 of 4000 lines");
  });

  it("keeps the byte limit in a settled bash truncation receipt", () => {
    const cwd = process.cwd();
    const component = new ToolExecutionComponent(
      "bash",
      "card-bash-bytes",
      { command: "generate output" },
      {},
      createAllToolDefinitions(cwd).bash,
      fakeTui(),
      cwd,
    );
    component.updateResult({
      content: [{ type: "text", text: "partial line" }],
      details: {
        truncation: { truncated: true, truncatedBy: "bytes", outputLines: 1, maxBytes: 50 * 1024 },
      },
      isError: false,
    });
    expect(render(component)).toContain("Truncated: 1 line shown (50.0KB limit)");
  });

  it("keeps the command above expanded settled bash output", () => {
    const cwd = process.cwd();
    const component = new ToolExecutionComponent(
      "bash",
      "card-bash-expanded",
      { command: "printf 'hello\\nworld\\n'" },
      {},
      createAllToolDefinitions(cwd).bash,
      fakeTui(),
      cwd,
    );
    component.updateResult({
      content: [{ type: "text", text: "hello\nworld" }],
      isError: false,
    });
    component.setExpanded(true);
    const expanded = render(component);
    expect(expanded).toContain("$ printf 'hello\\nworld\\n'");
    expect(expanded).toContain("hello");
    expect(expanded).toContain("world");
    expect(expanded.lastIndexOf("$ printf")).toBeLessThan(expanded.lastIndexOf("hello"));
  });
});

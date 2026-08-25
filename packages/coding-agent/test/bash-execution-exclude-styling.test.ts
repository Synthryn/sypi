/**
 * Test that the dim styling marking a `!!`-prefixed (excluded-from-context)
 * bash command survives past construction — it is the only signal the user
 * has that the command's output will not be sent to the LLM.
 */
import { type TUI, visibleWidth } from "@synthryn/sypi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import { BashExecutionComponent } from "../src/modes/interactive/components/bash-execution.ts";
import { initTheme, theme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

/** Minimal TUI stub that only exposes terminal.columns and the interval hooks Loader needs. */
function createTuiStub(columns = 80): TUI {
  return {
    terminal: {
      get columns() {
        return columns;
      },
      get rows() {
        return 24;
      },
    },
    addInterval: (_cb: () => void, _ms: number) => ({ dispose: () => {} }),
    removeInterval: () => {},
    requestRender: () => {},
  } as unknown as TUI;
}

describe("BashExecutionComponent dim styling for excluded-from-context commands", () => {
  beforeAll(() => {
    initTheme(undefined, false);
  });

  it("keeps the header dim once output arrives and rebuilds the display", () => {
    const stub = createTuiStub();
    const component = new BashExecutionComponent("pwd", stub, true);

    const dimHeader = theme.fg("dim", theme.bold("$ pwd"));
    const bashModeHeader = theme.fg("bashMode", theme.bold("$ pwd"));

    // Constructor-time render: dim, as expected.
    expect(component.render(80).join("\n")).toContain(dimHeader);

    // The first output chunk drives updateDisplay(), which used to rebuild
    // the header unconditionally in "bashMode" color, losing the only
    // visual signal that this command's output is excluded from context.
    component.appendOutput("hello\n");
    const afterOutput = component.render(80).join("\n");
    expect(afterOutput).toContain(dimHeader);
    expect(afterOutput).not.toContain(bashModeHeader);
  });

  it("keeps the header dim through completion", () => {
    const stub = createTuiStub();
    const component = new BashExecutionComponent("pwd", stub, true);

    component.appendOutput("hello\n");
    component.setComplete(0, false);

    const dimHeader = theme.fg("dim", theme.bold("$ pwd"));
    const bashModeHeader = theme.fg("bashMode", theme.bold("$ pwd"));
    const rendered = component.render(80).join("\n");
    expect(rendered).toContain(dimHeader);
    expect(rendered).not.toContain(bashModeHeader);
  });

  it("keeps a normal (non-excluded) command in bashMode color throughout", () => {
    const stub = createTuiStub();
    const component = new BashExecutionComponent("pwd", stub, false);

    component.appendOutput("hello\n");

    const bashModeHeader = theme.fg("bashMode", theme.bold("$ pwd"));
    const dimHeader = theme.fg("dim", theme.bold("$ pwd"));
    const rendered = component.render(80).join("\n");
    expect(rendered).toContain(bashModeHeader);
    expect(rendered).not.toContain(dimHeader);
  });

  it.each([
    ["! prefix", false],
    ["!! prefix", true],
  ] as const)("renders the %s command with a complete card border", (_prefix, excluded) => {
    const component = new BashExecutionComponent("pwd", createTuiStub(), excluded);
    component.appendOutput("hello\n");
    component.setComplete(0, false);

    for (const width of [20, 40]) {
      const lines = component.render(width).map(stripAnsi);
      expect(lines[0]?.startsWith("╭─")).toBe(true);
      expect(lines.at(-1)?.startsWith("╰─")).toBe(true);
      expect(lines.some((line) => line.startsWith("│ "))).toBe(true);
      for (const line of lines) expect(visibleWidth(line)).toBe(width);
    }
  });
});

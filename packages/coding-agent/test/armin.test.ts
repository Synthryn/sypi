import type { TUI } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import { ArminComponent } from "../src/modes/interactive/components/armin.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function createTui(): TUI {
  return { requestRender: () => {} } as unknown as TUI;
}

describe("ArminComponent", () => {
  it("renders stable XBM art at wide and narrow widths", () => {
    initTheme("dark");
    const component = new ArminComponent(createTui());
    const wide = component.render(40);

    expect(wide).toHaveLength(19);
    expect(stripAnsi(wide.at(-1) ?? "").trim()).toBe("ARMIN SAYS HI");
    expect(component.render(40)).toBe(wide);

    component.invalidate();
    const narrow = component.render(1);
    expect(narrow).toHaveLength(19);
    expect(stripAnsi(narrow.at(-1) ?? "").trim()).toBe("ARMIN SAYS HI");
  });
});

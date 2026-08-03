import { TUI } from "@synthryn/sypi-tui";
import { describe, expect, test, vi } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { BorderedLoader } from "../src/modes/interactive/components/bordered-loader.ts";
import { initTheme, theme } from "../src/modes/interactive/theme/theme.ts";

function createLoader(): BorderedLoader {
  initTheme("dark");
  return new BorderedLoader(new TUI(new VirtualTerminal(80, 24)), theme, "working");
}

describe("BorderedLoader", () => {
  test("removes an absent abort callback", () => {
    const loader = createLoader();
    const onAbort = vi.fn<() => void>();
    try {
      loader.onAbort = onAbort;
      loader.onAbort = undefined;
      loader.handleInput("\u001b");

      expect(loader.signal.aborted).toBe(true);
      expect(onAbort).not.toHaveBeenCalled();
    } finally {
      loader.dispose();
    }
  });
});

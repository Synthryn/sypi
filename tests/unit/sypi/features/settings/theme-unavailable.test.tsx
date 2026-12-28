import { describe, expect, it, vi } from "vitest";
import { ALT, mountEditors } from "./editors-harness.tsx";

// The published SyTUI alpha, which cannot ask the terminal for its colours.
vi.mock(
  "../../../../../apps/sypi/src/features/theme-scheme/terminal-bridge.tsx",
  async (original) => ({ ...(await original<object>()), terminalReports: false }),
);

describe("theme picker without terminal colours", () => {
  it("says the Terminal theme needs a newer SyTUI", async () => {
    const m = await mountEditors({}, 48);
    await m.open();
    await m.keys(ALT("t"));
    await m.keys("terminal");
    expect(m.frame()).toContain("needs a newer SyTUI");
  });
});

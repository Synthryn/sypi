import { describe, expect, it, vi } from "vitest";
import { createStatuslineLiveHooks } from "../src/core/tui/statusline/controller.ts";
import type { ExtensionContext, ExtensionUIContext } from "../src/core/extensions/types.ts";

describe("package-owned statusline HUD", () => {
  it("installs and tears down without an optional extension", async () => {
    const setFooter = vi.fn<ExtensionUIContext["setFooter"]>();
    const setWorkingIndicator = vi.fn<ExtensionUIContext["setWorkingIndicator"]>();
    const setWorkingMessage = vi.fn<ExtensionUIContext["setWorkingMessage"]>();
    const hooks = createStatuslineLiveHooks({
      exec: async () => ({ stdout: "", stderr: "", code: 1, killed: false }),
    });
    const context = {
      mode: "tui",
      cwd: process.cwd(),
      model: { name: "test", id: "test", provider: "test" },
      activeProfileName: "personal",
      readScopedSettings: () => undefined,
      getContextUsage: () => undefined,
      sessionManager: { getEntries: () => [], getHeader: () => undefined },
      modelRegistry: { find: () => undefined, isUsingOAuth: () => false },
      ui: {
        readUsageSnapshot: async () => ({
          providers: [],
          warnAt: 75,
          criticalAt: 90,
          freshnessMs: 60_000,
        }),
        setFooter,
        setWorkingIndicator,
        setWorkingMessage,
        notify: vi.fn<ExtensionUIContext["notify"]>(),
        theme: { fg: (_color: string, text: string) => text },
      },
    } as unknown as ExtensionContext;

    await hooks.sessionStart({ type: "session_start", reason: "new" }, context);
    expect(setFooter).toHaveBeenCalledOnce();
    expect(setWorkingIndicator).toHaveBeenCalledOnce();
    expect(setFooter.mock.calls[0]?.[0]).toBeTypeOf("function");

    await hooks.sessionShutdown({ type: "session_shutdown", reason: "quit" }, context);
    expect(setWorkingMessage).not.toHaveBeenCalled();
  });
});

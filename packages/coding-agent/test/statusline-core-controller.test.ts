import { describe, expect, it, vi } from "vitest";
import {
  configuredUsageSurface,
  createStatuslineLiveHooks,
  createTpsHold,
} from "../src/core/tui/statusline/controller.ts";
import type { ExtensionContext, ExtensionUIContext } from "../src/core/extensions/types.ts";
import type { UsageSurface } from "../src/core/usage-surface.ts";

const USAGE_SURFACE: UsageSurface = {
  rows: ["anthropic", "openai", "xai"].map((id) => ({
    id,
    label: id,
    icon: "",
    observedAt: 1,
    items: [
      {
        kind: "window" as const,
        name: "sevenDay",
        utilization: 50,
        stale: false,
        expired: false,
      },
    ],
  })),
  thresholds: { warn: 75, critical: 90 },
  freshnessMs: 60_000,
};

describe("package-owned statusline HUD", () => {
  it("holds the last live token rate through the configured window", () => {
    const hold = createTpsHold(100);

    expect(hold.value(12, 0)).toBe(12);
    expect(hold.value(undefined, 100)).toBe(12);
    expect(hold.value(undefined, 101)).toBeUndefined();
  });

  it("shows provider windows only for configured or available providers", () => {
    const registry = {
      getAvailable: () => [{ provider: "openai" }],
      getProviderAuthStatus: (provider: string) => ({ configured: provider === "anthropic" }),
    } as unknown as Pick<
      ExtensionContext["modelRegistry"],
      "getAvailable" | "getProviderAuthStatus"
    >;

    expect(configuredUsageSurface(USAGE_SURFACE, registry).rows.map((row) => row.id)).toEqual([
      "anthropic",
      "openai",
    ]);
  });

  it("does not synthesize usage windows when no provider is configured", () => {
    const registry = {
      getAvailable: () => [],
      getProviderAuthStatus: () => ({ configured: false }),
    } as unknown as Pick<
      ExtensionContext["modelRegistry"],
      "getAvailable" | "getProviderAuthStatus"
    >;

    expect(configuredUsageSurface(USAGE_SURFACE, registry).rows).toEqual([]);
  });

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

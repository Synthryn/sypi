import type { RenderContext, RenderedRegion, TUI } from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import {
  configuredUsageSurface,
  createStatuslineLiveHooks,
  createTpsHold,
  type HudAction,
} from "../src/core/tui/statusline/controller.ts";
import type { ExtensionContext, ExtensionUIContext } from "../src/core/extensions/types.ts";
import type { ReadonlyFooterDataProvider } from "../src/core/footer-data-provider.ts";
import type { UsageSurface } from "../src/core/usage-surface.ts";
import type { Theme } from "../src/modes/interactive/theme/theme-model.ts";

function pointerContext(regions: RenderedRegion[], row = 0, column = 0): RenderContext {
  return {
    publish: (region) =>
      regions.push({ ...region, row: region.row + row, column: region.column + column }),
    offset: (rows, columns = 0) => pointerContext(regions, row + rows, column + columns),
  };
}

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
    const onActivate = vi.fn<(action: HudAction) => void>();
    const footerStatuses = new Map([
      ["caffeinate", "caffeinate: display awake"],
      ["subagents", "2 agents live"],
    ]);
    const hooks = createStatuslineLiveHooks(
      {
        exec: async () => ({ stdout: "", stderr: "", code: 1, killed: false }),
      },
      { onActivate },
    );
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

    const footerFactory = setFooter.mock.calls[0]?.[0];
    if (footerFactory === undefined) throw new Error("statusline footer factory missing");
    const footer = footerFactory(
      { requestRender: vi.fn<() => void>() } as unknown as TUI,
      { fg: (_color: string, text: string) => text } as unknown as Theme,
      {
        getExtensionStatuses: () => footerStatuses,
      } as unknown as ReadonlyFooterDataProvider,
    );
    const regions: RenderedRegion[] = [];
    const lines = footer.render(120, pointerContext(regions));
    expect(lines.join("\n")).not.toContain("caffeinate: display awake");
    expect(lines.join("\n")).toContain("2 agents live");
    const model = regions.find((region) => region.id.startsWith("statusline-model-"));
    expect(model).toBeDefined();
    model?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(onActivate).toHaveBeenCalledWith("model");
    model?.handlePointer({ kind: "activate", column: 0, row: 0, copyMode: true });
    expect(onActivate).toHaveBeenCalledOnce();

    await hooks.sessionShutdown({ type: "session_shutdown", reason: "quit" }, context);
    expect(setWorkingMessage).not.toHaveBeenCalled();
  });
});

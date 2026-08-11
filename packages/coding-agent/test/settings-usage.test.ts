import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { SettingsUsageComponent } from "../src/modes/interactive/components/settings-usage.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const snapshot = {
  providers: [
    {
      id: "anthropic",
      label: "Anthropic",
      observedAt: 1,
      items: [
        {
          kind: "window" as const,
          name: "fiveHour",
          utilization: 72,
          stale: false,
          expired: false,
        },
      ],
    },
  ],
  warnAt: 75,
  criticalAt: 90,
  freshnessMs: 600_000,
};

function context(regions: RenderedRegion[]): RenderContext {
  const current: RenderContext = {
    publish: (region) => regions.push(region),
    offset: () => current,
  };
  return current;
}

async function settled(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("settings usage", () => {
  beforeEach(() => initTheme("dark"));

  it("uses the same inspect action for keyboard and pointer at responsive widths", async () => {
    const source = { read: async () => snapshot };
    const keyboard = new SettingsUsageComponent({ source, close: () => undefined });
    await settled();
    keyboard.handleInput("\u001b[B");
    keyboard.handleInput("\r");
    expect(keyboard.render(80).join("\n")).toContain("current cached reading");

    const pointer = new SettingsUsageComponent({ source, close: () => undefined });
    await settled();
    const regions: RenderedRegion[] = [];
    for (const width of [20, 80, 160]) {
      const lines = pointer.render(width, context(regions));
      expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
      expect(lines).not.toContain("─".repeat(width));
    }
    const row = regions.find((region) => region.id === "settings-item-usage:anthropic:0");
    expect(row).toBeDefined();
    row?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(pointer.render(80).join("\n")).toContain("current cached reading");
  });

  it("keeps refresh explicit and reports an actionable empty state", async () => {
    const reads: ({ readonly refresh?: boolean } | undefined)[] = [];
    const component = new SettingsUsageComponent({
      source: {
        read: async (options) => {
          reads.push(options);
          return { ...snapshot, providers: [] };
        },
      },
      close: () => undefined,
    });
    await settled();
    expect(component.render(80).join("\n")).toContain("no usage recorded yet");
    component.handleInput("\r");
    await settled();
    expect(reads).toEqual([undefined, { refresh: true }]);
  });

  it("hides cached providers that are no longer configured", async () => {
    const component = new SettingsUsageComponent({
      source: { read: async () => snapshot },
      close: () => undefined,
      isProviderConfigured: () => false,
    });
    await settled();
    const text = component.render(80).join("\n");
    expect(text).not.toContain("Anthropic");
    expect(text).toContain("no configured provider usage");
  });
});

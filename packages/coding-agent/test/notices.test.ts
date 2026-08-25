import { visibleWidth } from "@synthryn/sypi-tui";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ReadonlyFooterDataProvider } from "../src/core/footer-data-provider.ts";
import { NoticesComponent } from "../src/modes/interactive/components/notices.ts";
import { NotificationCenter } from "../src/modes/interactive/components/notification-center.ts";
import { StatusNoticesComponent } from "../src/modes/interactive/components/status-notices.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function footerData(statuses: {
  readonly core?: ReadonlyMap<string, string>;
  readonly extension?: ReadonlyMap<string, string>;
}): ReadonlyFooterDataProvider {
  return {
    getGitBranch: () => "main",
    getCoreStatuses: () => statuses.core ?? new Map<string, string>(),
    getExtensionStatuses: () => statuses.extension ?? new Map<string, string>(),
    getAvailableProviderCount: () => 1,
    onBranchChange: () => () => {},
  };
}

function render(
  statuses: {
    readonly core?: ReadonlyMap<string, string>;
    readonly extension?: ReadonlyMap<string, string>;
  },
  width = 120,
): string[] {
  return new NoticesComponent(footerData(statuses)).render(width);
}

describe("NoticesComponent", () => {
  beforeAll(() => {
    initTheme(undefined, false);
  });

  it("renders no line at all when nothing has a notice", () => {
    expect(render({})).toEqual([]);
  });

  it("renders settled core native fallback with no extensions loaded", () => {
    const lines = render({ core: new Map([["native", "sqlite-vec: fallback pure-js"]]) });

    expect(lines).toHaveLength(1);
    expect(stripAnsi(lines[0] ?? "")).toContain("sqlite-vec: fallback pure-js");
  });

  it("renders core and extension notices together, sorted by key", () => {
    const lines = render({
      core: new Map([["native", "sqlite-vec: fallback pure-js"]]),
      extension: new Map([["memory", "memory ready"]]),
    });

    const line = stripAnsi(lines[0] ?? "");
    expect(line).toContain("sqlite-vec: fallback pure-js");
    expect(line).toContain("memory ready");
    expect(line.indexOf("memory ready")).toBeLessThan(line.indexOf("sqlite-vec"));
  });

  it("leaves the subagents pill to the HUD statusline", () => {
    expect(render({ extension: new Map([["subagents", "2 agents"]]) })).toEqual([]);

    const mixed = render({
      extension: new Map([
        ["subagents", "2 agents"],
        ["memory", "ready"],
      ]),
    });
    expect(stripAnsi(mixed[0] ?? "").trim()).toBe("ready");
  });

  it("keeps a multi-line or padded notice on one row", () => {
    const lines = render({ core: new Map([["audit", "cache audit:\n\t3  high"]]) });

    expect(lines).toHaveLength(1);
    expect(stripAnsi(lines[0] ?? "").trim()).toBe("cache audit: 3 high");
  });

  it("stays within the viewport at every width", () => {
    const statuses = {
      core: new Map([["native", "sqlite-vec: fallback pure-js"]]),
      extension: new Map([["memory", "메모리".repeat(20)]]),
    };
    for (const width of [20, 80, 160]) {
      for (const line of render(statuses, width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });

  it("composes persistent statuses and transient notifications in the floating rail", () => {
    const notifications = new NotificationCenter({ requestRender: vi.fn<() => void>() });
    notifications.publish("info", "session ready");
    const rail = new StatusNoticesComponent(
      notifications,
      footerData({ core: new Map([["native", "sqlite-vec: fallback pure-js"]]) }),
    );

    const lines = rail.render(120).map((line) => stripAnsi(line));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("session ready");
    expect(lines[1]).toContain("sqlite-vec: fallback pure-js");
    rail.dispose();
  });
});

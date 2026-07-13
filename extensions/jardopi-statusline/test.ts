import { describe, expect, it } from "vitest";
import type { ProviderUsage } from "../../core/index.ts";
import {
  bar,
  formatReset,
  providerCompact,
  providerRow,
  renderHud,
  type HudState,
} from "./index.ts";

const NOW = Date.parse("2026-07-13T12:00:00Z");

function usage(five: number, seven: number | undefined, resetsAt?: string): ProviderUsage {
  return {
    fetchedAt: NOW,
    fiveHour: { utilization: five, ...(resetsAt !== undefined ? { resetsAt } : {}) },
    ...(seven !== undefined ? { sevenDay: { utilization: seven } } : {}),
  };
}

describe("jardopi-statusline rendering", () => {
  it("draws 5-cell utilization bars", () => {
    expect(bar(0)).toBe("░░░░░");
    expect(bar(42)).toBe("▓▓░░░");
    expect(bar(100)).toBe("▓▓▓▓▓");
  });

  it("formats reset time as ↺HhMM or ↺Mm", () => {
    expect(formatReset("2026-07-13T14:04:00Z", NOW)).toBe("↺2h04");
    expect(formatReset("2026-07-13T12:40:00Z", NOW)).toBe("↺40m");
    expect(formatReset("2026-07-13T11:00:00Z", NOW)).toBe("↺now");
    expect(formatReset(undefined, NOW)).toBe("");
  });

  it("renders a full provider row and omits 7d when absent", () => {
    const row = providerRow("Claude", usage(42, 18, "2026-07-13T14:04:00Z"), NOW);
    expect(row).toContain("Claude");
    expect(row).toContain("5h ▓▓░░░ 42%");
    expect(row).toContain("7d ▓░░░░ 18%");
    expect(row).toContain("↺2h04");
    const noSeven = providerRow("Grok", usage(61, undefined, "2026-07-13T12:40:00Z"), NOW);
    expect(noSeven).not.toContain("7d");
    expect(noSeven).toContain("5h ▓▓▓░░ 61%");
  });

  it("renders the compact single-line provider form", () => {
    expect(providerCompact("Claude", usage(42, 18, "2026-07-13T14:00:00Z"), NOW)).toBe(
      "Claude 42%/18% ↺2h00",
    );
    expect(providerCompact("Grok", usage(61, undefined, "2026-07-13T12:40:00Z"), NOW)).toBe(
      "Grok 61% ↺40m",
    );
  });

  const base: HudState = {
    modelName: "Opus",
    contextPercent: 37,
    tokensUp: 1200,
    tokensDown: 800,
    costUsd: 0.42,
    tps: 55,
    profile: "work",
    branch: "main",
    unpushed: 2,
    goal: "ship v1",
    usage: [
      { label: "Claude", usage: usage(42, 18, "2026-07-13T14:04:00Z") },
      { label: "OpenAI", usage: usage(8, undefined, "2026-07-13T16:00:00Z") },
      { label: "Grok", usage: usage(61, undefined, "2026-07-13T12:40:00Z") },
    ],
    columns: 120,
  };

  it("builds a wide multi-line HUD: one row per provider", () => {
    const lines = renderHud(base, NOW);
    expect(lines[0]).toContain("Opus");
    expect(lines[0]).toContain("ctx 37%");
    expect(lines[0]).toContain("↑1200 ↓800");
    expect(lines[0]).toContain("$0.42");
    expect(lines[1]).toContain("work");
    expect(lines[1]).toContain("main ↑2");
    expect(lines[1]).toContain("◎ ship v1");
    expect(lines).toHaveLength(5); // l1, l2, + 3 provider rows
    expect(lines[2]).toContain("Claude");
    expect(lines[4]).toContain("Grok");
  });

  it("collapses provider rows to one compact line when narrow", () => {
    const lines = renderHud({ ...base, columns: 60 }, NOW);
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain("Claude 42%/18%");
    expect(lines[2]).toContain("·");
    expect(lines[2]).toContain("Grok 61%");
  });

  it("omits ↑N when nothing is unpushed and drops provider rows when unauthed", () => {
    const lines = renderHud({ ...base, unpushed: 0, usage: [] }, NOW);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("main");
    expect(lines[1]).not.toContain("↑");
  });
});

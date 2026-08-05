import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fillMeter } from "../../../coding-agent/src/core/tui/index.ts";

const repoRoot = fileURLToPath(new URL("../../../..", import.meta.url));

describe("core/tui/meter fillMeter", () => {
  it("uses the package owner without a duplicate root implementation", () => {
    expect(existsSync(join(repoRoot, "core/tui/meter.ts"))).toBe(false);
    expect(existsSync(join(repoRoot, "packages/coding-agent/src/core/tui/meter.ts"))).toBe(true);
  });

  it("fills none / some / all of the cells by ratio", () => {
    expect(fillMeter(0, 5)).toBe("░░░░░");
    expect(fillMeter(0.42, 5)).toBe("▓▓░░░");
    expect(fillMeter(1, 5)).toBe("▓▓▓▓▓");
  });

  it("rounds the filled count and clamps out-of-range ratios", () => {
    expect(fillMeter(0.5, 10)).toBe("▓▓▓▓▓░░░░░");
    expect(fillMeter(2, 4)).toBe("▓▓▓▓");
    expect(fillMeter(-1, 4)).toBe("░░░░");
    expect(fillMeter(Number.NaN, 4)).toBe("░░░░");
  });

  it("honours custom glyphs (full-block meter)", () => {
    expect(fillMeter(0.5, 4, { filled: "█", empty: " " })).toBe("██  ");
  });

  it("matches the statusline bar: filled = round(ratio * cells)", () => {
    expect(fillMeter(0.61, 5)).toBe("▓▓▓░░");
  });
});

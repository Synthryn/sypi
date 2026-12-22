import { describe, expect, it } from "vitest";
import { formatRelativeAge } from "../../../../apps/sypi/src/shell/session-sidebar.tsx";

describe("formatRelativeAge", () => {
  const now = Date.UTC(2026, 11, 15, 12);
  const ago = (ms: number) => formatRelativeAge(now - ms, now);
  it("writes an age as now, minutes, hours, yesterday, a weekday or last week", () => {
    expect(ago(10_000)).toBe("now");
    expect(ago(5 * 60_000)).toBe("5m");
    expect(ago(2 * 3_600_000)).toBe("2h");
    expect(ago(30 * 3_600_000)).toBe("Yesterday");
    expect(ago(3 * 86_400_000)).toMatch(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)$/);
    expect(ago(10 * 86_400_000)).toBe("Last week");
    expect(ago(14 * 86_400_000)).toBe("2w");
    expect(ago(365 * 86_400_000)).toBe("52w");
    expect(formatRelativeAge(undefined, now)).toBe("");
  });
});

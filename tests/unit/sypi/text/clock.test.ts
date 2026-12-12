import { describe, expect, it } from "vitest";
import { clockText } from "../../../../apps/sypi/src/text/clock.ts";
import { whenText } from "../../../../apps/sypi/src/features/memory/model.ts";

const at = (h: number, m: number) => new Date(2026, 11, 11, h, m).getTime();

describe("clockText", () => {
  it("writes 12-hour time with AM/PM, midnight and noon as 12", () => {
    expect(clockText(at(0, 5), "12h")).toBe("12:05 AM");
    expect(clockText(at(9, 30), "12h")).toBe("9:30 AM");
    expect(clockText(at(12, 0), "12h")).toBe("12:00 PM");
    expect(clockText(at(23, 59), "12h")).toBe("11:59 PM");
  });

  it("writes 24-hour time with a padded hour", () => {
    expect(clockText(at(0, 5), "24h")).toBe("00:05");
    expect(clockText(at(14, 7), "24h")).toBe("14:07");
  });

  it("reads the UTC clock when asked", () => {
    const ms = Date.UTC(2026, 11, 11, 15, 4);
    expect(clockText(ms, "24h", true)).toBe("15:04");
    expect(clockText(ms, "12h", true)).toBe("3:04 PM");
  });
});

describe("memory dates", () => {
  it("write the time of an absolute date in the chosen format", () => {
    expect(whenText(at(14, 7), at(15, 0), "absolute", "12h")).toBe("2026-12-11 2:07 PM");
    expect(whenText(at(14, 7), at(15, 0), "absolute", "24h")).toBe("2026-12-11 14:07");
  });
});

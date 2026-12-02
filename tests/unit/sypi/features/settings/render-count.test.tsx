import { describe, expect, it, vi } from "vitest";
import type * as Model from "../../../../../apps/sypi/src/features/settings/model.ts";
import { mountSettings } from "./harness.tsx";

const drawn = vi.hoisted(() => ({ rows: 0 }));
// `shownValue` runs once per SettingRow render: a counter of rows drawn.
vi.mock("../../../../../apps/sypi/src/features/settings/model.ts", async (original) => {
  const model = await original<typeof Model>();
  return {
    ...model,
    shownValue: (...args: Parameters<typeof model.shownValue>) => {
      drawn.rows++;
      return model.shownValue(...args);
    },
  };
});

describe("settings rows", () => {
  it("stay as drawn while text is typed into one setting", async () => {
    const m = await mountSettings({}, [], { rows: 60, still: true });
    await m.open("palette.title");
    await m.keys("{Enter}");
    const mounted = drawn.rows;
    drawn.rows = 0;
    await m.keys("abc");
    expect(mounted).toBeGreaterThan(30);
    // Three keystrokes redraw the edited row at most; the other rows are not touched.
    expect(drawn.rows).toBeLessThanOrEqual(3);
    expect(m.frame()).toContain("abc");
  });
});

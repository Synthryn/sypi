import { describe, expect, it } from "vitest";
import { mount, ready } from "./harness.tsx";
import type { SegmentData } from "../statusline/segments.ts";
import { testConfig } from "../../testing/settings.ts";

const segment = (t: Awaited<ReturnType<typeof mount>>, percent: boolean) => {
  const draw = t.slots.resolve("statusline.segment.context")[0]?.render as (
    data: Pick<SegmentData, "app" | "config">,
  ) => string | null;
  return draw({
    app: percent ? t.app.get() : { ...t.app.get(), context: undefined },
    config: t.config.get(),
  });
};

describe("context usage", () => {
  it("shows the share of the window and follows the label setting", async () => {
    const t = await mount();
    try {
      expect(segment(t, true)).toBeNull();
      t.control.report(ready("req-1", 0.424));
      await t.settle();
      expect(segment(t, true)).toBe("ctx 42%");
      const settings = testConfig({ session: { contextLabel: "{percent} percent used" } });
      t.config.set(settings);
      expect(segment(t, true)).toBe("42 percent used");
    } finally {
      await t.close();
    }
  });

  it("shows nothing when the model's limit is unknown or the setting is off", async () => {
    const t = await mount();
    try {
      t.control.report(ready("req-1", null));
      await t.settle();
      expect(segment(t, true)).toBeNull();
      t.control.report(ready("req-2", 0.3));
      await t.settle();
      t.config.set(testConfig({ session: { contextShow: false } }));
      expect(segment(t, true)).toBeNull();
    } finally {
      await t.close();
    }
  });
});

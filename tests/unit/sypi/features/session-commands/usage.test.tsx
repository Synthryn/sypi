import { describe, expect, it } from "vitest";
import { mount, ready } from "./harness.tsx";
import type {
  SegmentData,
  TonedText,
} from "../../../../../apps/sypi/src/features/statusline/segments.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";

const segment = (t: Awaited<ReturnType<typeof mount>>) => {
  const draw = t.slots.resolve("statusline.segment.context")[0]?.render as (
    data: Pick<SegmentData, "app" | "config">,
  ) => TonedText | null;
  return draw({ app: t.app.get(), config: t.config.get() })?.text ?? null;
};

describe("context usage", () => {
  it("shows the share of the window and follows the label setting", async () => {
    const t = await mount();
    try {
      expect(segment(t)).toBeNull();
      t.control.report(ready("req-1", 0.424));
      await t.settle();
      expect(segment(t)).toBe("ctx 42%");
      const settings = testConfig({ session: { contextLabel: "{percent} percent used" } });
      t.config.set(settings);
      expect(segment(t)).toBe("42 percent used");
    } finally {
      await t.close();
    }
  });

  it("words a runtime estimate apart from a provider count", async () => {
    const t = await mount();
    try {
      t.control.report(ready("req-1", 0.3, "estimated"));
      await t.settle();
      expect(segment(t)).toBe("ctx ~30%");
      t.config.set(testConfig({ session: { contextEstimatedLabel: "about {percent}%" } }));
      expect(segment(t)).toBe("about 30%");
    } finally {
      await t.close();
    }
  });

  it("hides an unknown usage by default and words it when the setting says so", async () => {
    const t = await mount();
    try {
      t.control.report(ready("req-1", null));
      await t.settle();
      expect(segment(t)).toBeNull();
      t.config.set(testConfig({ session: { contextUnavailableLabel: "ctx ?" } }));
      expect(segment(t)).toBe("ctx ?");
      t.control.report(ready("req-2", 0.3));
      await t.settle();
      expect(segment(t)).toBe("ctx 30%");
      t.config.set(testConfig({ session: { contextShow: false } }));
      expect(segment(t)).toBeNull();
    } finally {
      await t.close();
    }
  });
});

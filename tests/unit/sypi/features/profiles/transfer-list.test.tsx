import { describe, expect, it } from "vitest";
import { List } from "../../../../../apps/sypi/src/features/profiles/transfer-view.tsx";
import { mountKit } from "../../ui/testing.tsx";

const items = Array.from({ length: 5 }, (_, at) => `skill-${at}`);

describe("profile transfer list", () => {
  it("shows the first rows and a Load more row that brings in the rest", async () => {
    const t = await mountKit(
      <List heading="Skills" items={items} tone="text-ink" />,
      { profileEditor: { listLimit: 2 } },
      { columns: 60, rows: 20 },
    );
    try {
      expect(t.view.frame()).toContain("skill-1");
      expect(t.view.frame()).not.toContain("skill-2");
      expect(t.view.frame()).toContain("Load more (3)");
      await t.view.user.keyboard("{Tab}{Enter}");
      expect(t.view.frame()).toContain("skill-3");
      expect(t.view.frame()).toContain("Load more (1)");
      await t.view.user.keyboard("{Enter}");
      expect(t.view.frame()).toContain("skill-4");
      expect(t.view.frame()).not.toContain("Load more");
    } finally {
      await t.view.unmount();
    }
  });
});

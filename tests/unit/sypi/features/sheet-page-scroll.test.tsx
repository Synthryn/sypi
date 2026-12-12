import { describe, expect, it } from "vitest";
import { Button } from "../../../../apps/sypi/src/ui/button.tsx";
import { SheetPage } from "../../../../apps/sypi/src/features/sheet-page.tsx";
import { mountKit } from "../ui/testing.tsx";

/** A manager sheet with sixty rows of body and only buttons to hold the keys. */
const sheet = (
  <SheetPage
    label="Manager"
    title="Manager"
    onClose={() => undefined}
    footer={<Button variant="cancel" label="Back" onPress={() => undefined} />}
  >
    <div className="flex flex-col">
      {Array.from({ length: 60 }, (_, n) => (
        <span key={n}>{`Row ${String(n + 1).padStart(2, "0")}`}</span>
      ))}
    </div>
  </SheetPage>
);

const settings = { progress: { reduceMotion: true } };

describe("a manager sheet whose keys sit on a button", () => {
  it("pages its body with PageDown and PageUp", async () => {
    const t = await mountKit(sheet, settings, { columns: 100, rows: 24 });
    try {
      expect(t.view.frame()).toContain("Row 01");
      await t.view.user.keyboard("{PageDown}");
      await t.redraw(sheet);
      expect(t.view.frame()).not.toContain("Row 01");
      await t.view.user.keyboard("{PageUp}");
      await t.redraw(sheet);
      expect(t.view.frame()).toContain("Row 01");
    } finally {
      await t.view.unmount();
    }
  });

  it("pages on from where the wheel left the body", async () => {
    const t = await mountKit(sheet, settings, { columns: 100, rows: 24 });
    try {
      await t.view.user.keyboard("{PageDown}{PageDown}");
      await t.redraw(sheet);
      expect(t.view.frame()).not.toContain("Row 20");
      await t.view.user.scroll(t.view.getByText(/Row 30/u), -60);
      await t.redraw(sheet);
      expect(t.view.frame()).toContain("Row 01");
      await t.view.user.keyboard("{PageDown}");
      await t.redraw(sheet);
      // One page down from the top, not three.
      expect(t.view.frame()).toContain("Row 20");
    } finally {
      await t.view.unmount();
    }
  });
});

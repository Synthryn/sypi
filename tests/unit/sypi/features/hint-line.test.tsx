import { describe, expect, it } from "vitest";
import { mountKit } from "../ui/testing.tsx";
import { HintLine } from "../../../../apps/sypi/src/features/hint-line.tsx";

const HINTS = "Enter open  Tab view  Esc close";
const draw = async (
  settings: Record<string, Record<string, unknown>>,
  columns = 80,
): Promise<string> => {
  const t = await mountKit(<HintLine hints={HINTS} />, settings, { columns, rows: 10 });
  try {
    return t.view.frame();
  } finally {
    await t.view.unmount();
  }
};

describe("HintLine", () => {
  it("is one footnote line of the keys joined by the separator setting", async () => {
    expect(await draw({})).toContain("Enter open  \u00b7  Tab view  \u00b7  Esc close");
    expect(await draw({ ui: { hintSeparator: " / " } })).toContain(
      "Enter open / Tab view / Esc close",
    );
  });

  it("goes away with ui.pageHints and in a phone-sized window, where there are no keys", async () => {
    expect(await draw({ ui: { pageHints: false } })).not.toContain("Esc");
    expect(await draw({}, 45)).not.toContain("Esc");
  });

  it("keeps Esc when the line is short of room and drops the least important hints", async () => {
    const t = await mountKit(<HintLine hints={HINTS} width={26} />, {}, { columns: 80, rows: 10 });
    const frame = t.view.frame();
    await t.view.unmount();
    expect(frame).toContain("Esc close");
    expect(frame).toContain("Enter open");
    expect(frame).not.toContain("Tab view");
  });
});

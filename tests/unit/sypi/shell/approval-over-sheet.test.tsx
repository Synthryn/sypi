import { describe, expect, it, vi } from "vitest";
import { selectApprovalQueue } from "../../../../apps/sypi/src/features/approvals/model.ts";
import { sheetTakesKeys } from "../../../../apps/sypi/src/ui/modals-open.ts";
import { installLiveClock, lineOf, waiting } from "./live-client.tsx";

installLiveClock();

type Live = Awaited<ReturnType<typeof waiting>>;

const draw = async (t: Live): Promise<string> => {
  await t.settle();
  await vi.advanceTimersByTimeAsync(100);
  await t.settle();
  return t.view.frame();
};

const SHEETS = [
  ["Help", "help.open", "Help"],
  ["Hotkeys", "cheatsheet.open", "Hotkeys"],
] as const;

/** What is left on screen: the approval still waits and the run goes on. */
const left = (t: Live, frame: string) => ({
  sheet: sheetTakesKeys(),
  card: frame.includes("Allow once"),
  working: frame.includes("working"),
  approval: selectApprovalQueue(t.client.get()).current?.status,
});
const ONLY_THE_SHEET_CLOSED = { sheet: false, card: true, working: true, approval: "pending" };

describe.each(SHEETS)("%s open while an approval waits", (_name, action, title) => {
  const open = async (rows: number): Promise<Live> => {
    const t = await waiting({ columns: 110, rows });
    await t.actions.run(action);
    const frame = await draw(t);
    expect(frame).toContain(title);
    expect(frame).toContain("Allow once");
    expect(sheetTakesKeys()).toBe(true);
    return t;
  };
  it("closes on one Escape, and nothing else does", async () => {
    for (const rows of [24, 32]) {
      const t = await open(rows);
      await t.view.user.keyboard("{Escape}");
      // The app's key bindings read the same press once the sheet is gone: it still is the sheet's.
      expect(sheetTakesKeys()).toBe(true);
      expect(left(t, await draw(t))).toEqual(ONLY_THE_SHEET_CLOSED);
    }
  });

  it("closes on one Escape after the card was clicked too", async () => {
    const t = await open(32);
    await t.view.user.press(t.view.getByText(/^Scope/u));
    await t.view.user.keyboard("{Escape}");
    expect(left(t, await draw(t))).toEqual(ONLY_THE_SHEET_CLOSED);
  });

  it("closes from its close button", async () => {
    const t = await open(32);
    // The right rail has a close button too: this one is on the sheet's title row.
    const frame = t.view.frame();
    const row = lineOf(frame, title);
    const line = frame.split("\n")[row] ?? "";
    await t.view.user.pointer({ row, column: line.indexOf("\u2715", line.indexOf(title)) });
    expect(left(t, await draw(t))).toEqual(ONLY_THE_SHEET_CLOSED);
  });
});

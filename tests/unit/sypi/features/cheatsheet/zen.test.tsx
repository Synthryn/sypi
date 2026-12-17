import { afterEach, describe, expect, it } from "vitest";
import {
  cheatsheetFeature,
  CHEATSHEET_OPEN,
} from "../../../../../apps/sypi/src/features/cheatsheet/index.tsx";
import { mountFeature } from "../testing.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

describe("Zen hotkey sheet", () => {
  it("is a plain two-column list: no icons, slash names or rebind button", async () => {
    const m = await mountFeature(cheatsheetFeature, ["palette"], {
      settings: { ui: { mode: "zen" }, progress: { reduceMotion: true } },
      columns: 100,
      rows: 30,
      before: ({ actions }) => {
        actions.register({
          id: "session.new",
          title: "New session",
          keys: ["ctrl+n"],
          slash: ["new"],
          run: () => undefined,
        });
        actions.register({
          id: CHEATSHEET_OPEN,
          title: "Hotkeys",
          keys: ["f1"],
          run: () => undefined,
        });
      },
    });
    unmount = () => m.view.unmount();
    await m.actions.run(CHEATSHEET_OPEN);
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toMatch(/New session\s+Ctrl\+N/u);
    expect(frame).toContain("Global");
    expect(frame).not.toContain("/new");
    expect(frame).not.toContain("Rebind");
  });
});

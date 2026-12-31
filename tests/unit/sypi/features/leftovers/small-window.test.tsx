import { expect, it, vi } from "vitest";
import { createLeftoverSource } from "../../../../../apps/sypi/src/runtime/leftovers.ts";
import { leftoversFeature } from "../../../../../apps/sypi/src/features/leftovers/index.ts";
import { installLiveClock, lineOf, play, waiting } from "../../shell/live-client.tsx";
import { cellAt } from "../testing.tsx";
import { GUARDED, pause, SMALL, words } from "../../ui/reading.ts";

installLiveClock();

it.each(SMALL)(
  "leaves the message box its rows and still shows every file before Apply, at %i x %i",
  async (columns, rows) => {
    const t = await waiting({ columns: 120, rows: 36 }, GUARDED);
    await pause();
    await t.view.user.press(t.view.getByRole("button", { name: /Allow once/u }));
    await play(() => !t.view.frame().includes("Permission needed"));
    await vi.advanceTimersByTimeAsync(20_000);
    const applied: string[] = [];
    const source = createLeftoverSource((_, { action, id }) => {
      applied.push(`${action} ${id}`);
      return Promise.resolve({ ok: true });
    });
    leftoversFeature({ source }).feature.install({
      slots: t.slots,
      client: t.client,
      app: t.store,
      config: t.configStore,
      actions: t.actions,
    });
    const files = words(40);
    await t.view.user.resize(columns, rows);
    source.items.set([{ id: "a1", branch: "sypi/child-aaaa", files, stat: "" }]);
    await t.settle();
    await pause();
    expect(t.view.frame()).toContain("Send");
    const seen = new Set<string>();
    // Read with the wheel over the card, and pressed as soon as the button is there.
    for (let notch = 0; notch < 90 && applied.length === 0; notch++) {
      const frame = t.view.frame();
      for (const file of files) if (frame.includes(file)) seen.add(file);
      const button = t.view.getByRole("button", { name: /^(?:Show rest|Apply)$/u });
      if (button.row === null)
        await t.view.user.scroll(cellAt(20, lineOf(frame, "More below") - 1), 1);
      else await t.view.user.press(button);
      await pause();
    }
    expect(applied).toEqual(["apply a1"]);
    expect(files.filter((file) => !seen.has(file))).toEqual([]);
  },
);

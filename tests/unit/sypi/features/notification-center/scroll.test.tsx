import { afterEach, describe, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { showToast } from "../../../../../apps/sypi/src/features/toasts/hub.ts";
import { toastsFeature } from "../../../../../apps/sypi/src/features/toasts/index.tsx";
import { notificationCenter } from "../../../../../apps/sypi/src/features/notification-center/index.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

const stack: Feature = {
  id: "stack",
  install(context) {
    const undo = [statusline, toastsFeature, notificationCenter].map((f) => f.install(context));
    return () => undo.toReversed().forEach((step) => step());
  },
};

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

describe("the notification center's list", () => {
  it("pages on from where the wheel left it", async () => {
    const t = await mountFeature(stack, ["statusline", "toasts", "palette"], {
      settings: {
        toasts: { durationMs: 10 },
        center: { limit: 60 },
        progress: { reduceMotion: true },
      },
      rows: 40,
      columns: 120,
    });
    mounted = t;
    for (let n = 1; n <= 40; n++) showToast(t.app, { text: `note-${String(n).padStart(2, "0")}` });
    await eventually(async () => {
      await t.settle();
      expect(t.view.frame()).not.toContain("note-40");
    });
    await t.actions.run("center.open");
    await t.settle();
    // Newest first: note-40 tops the list.
    expect(t.view.frame()).toContain("note-40");
    const first = async (): Promise<string> => {
      await t.settle();
      const [entry] = /note-\d\d/u.exec(t.view.frame()) ?? [];
      if (entry === undefined) throw new Error("no entry in view");
      return entry;
    };
    await t.view.user.keyboard("{PageDown}");
    const second = await first();
    await t.view.user.keyboard("{PageDown}");
    const third = await first();
    expect(third).not.toBe(second);
    await t.view.user.scroll(t.view.getByText(new RegExp(third, "u")), -200);
    expect(await first()).toBe("note-40");
    // One page from the top again, not on from the third page.
    await t.view.user.keyboard("{PageDown}");
    expect(await first()).toBe(second);
  });
});

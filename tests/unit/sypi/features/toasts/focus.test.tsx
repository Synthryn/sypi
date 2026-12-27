import { afterEach, describe, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { notificationCenter } from "../../../../../apps/sypi/src/features/notification-center/index.tsx";
import { showToast } from "../../../../../apps/sypi/src/features/toasts/hub.ts";
import { toastsFeature } from "../../../../../apps/sypi/src/features/toasts/index.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

/** Something that holds the keys before a toast does, and says whether it still does. */
let presses = 0;
const field: Feature = {
  id: "field",
  install({ slots }) {
    slots.declare("field", () => <button onClick={() => (presses += 1)}>field</button>);
    return () => undefined;
  },
};
const stack: Feature = {
  id: "stack",
  install(context) {
    const undo = [field, toastsFeature, notificationCenter].map((f) => f.install(context));
    return () => undo.toReversed().forEach((step) => step());
  },
};

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;
afterEach(async () => {
  presses = 0;
  await mounted?.view.unmount();
  mounted = undefined;
});

async function mount(mode: "full" | "minimal") {
  const t = await mountFeature(stack, ["field", "toasts", "palette"], {
    settings: { ui: { mode }, progress: { reduceMotion: true } },
    rows: 40,
    columns: 100,
  });
  mounted = t;
  await t.view.user.press(t.view.getByRole("button", { name: "field" }));
  return t;
}
const jump = async (t: Mounted) => {
  await t.actions.run("toast.focus");
  await t.settle();
};
/** Enter reaches the field only while it holds the keys. */
const fieldHasKeys = async (t: Mounted) => {
  const before = presses;
  await t.view.user.keyboard("{Enter}");
  await t.settle();
  expect(presses).toBe(before + 1);
};

describe.each(["full", "minimal"] as const)("focusing a toast (%s)", (mode) => {
  it("does nothing without a toast: the keys stay where they were", async () => {
    const t = await mount(mode);
    const before = t.focused();
    await jump(t);
    expect(t.focused()).toEqual(before);
    await fieldHasKeys(t);
  });

  it("moves to the newest toast and hands focus back once it is closed", async () => {
    const t = await mount(mode);
    const picked: string[] = [];
    t.actions.register({
      id: "probe.pick",
      title: "Pick",
      run: (arg) => void picked.push(arg ?? ""),
    });
    for (const name of ["older", "newer"]) {
      showToast(t.app, {
        text: name,
        durationMs: 0,
        actionId: "probe.pick",
        argument: name,
      });
    }
    await t.settle();
    await jump(t);
    await t.view.user.keyboard("{Enter}");
    await t.settle();
    expect(picked).toEqual(["newer"]);
    await fieldHasKeys(t);
  });
});

describe("a toast that goes by itself", () => {
  it("is still in the notification centre", async () => {
    const t = await mount("full");
    showToast(t.app, { text: "gone soon", durationMs: 30 });
    await t.settle();
    await eventually(() => expect(t.view.frame()).not.toContain("gone soon"));
    await t.actions.run("center.open");
    await t.settle();
    expect(t.view.frame()).toContain("gone soon");
  });

  // Focus shown to a keyboard user holds the timer; one reached after pointer use can still expire.
  it("hands focus back when it held the keys", async () => {
    const t = await mount("full");
    showToast(t.app, { text: "brief", durationMs: 300 });
    await t.settle();
    await jump(t);
    await eventually(() => expect(t.view.frame()).not.toContain("brief"));
    await fieldHasKeys(t);
  });
});

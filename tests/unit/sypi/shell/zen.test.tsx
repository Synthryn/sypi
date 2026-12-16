import { afterEach, describe, expect, it } from "vitest";
import { columnOf, mountShell } from "./testing.tsx";
import { toastsFeature } from "../../../../apps/sypi/src/features/toasts/index.tsx";
import { zenFeature } from "../../../../apps/sypi/src/shell/zen.ts";

type Mounted = Awaited<ReturnType<typeof mountShell>>;
let mounted: Mounted | undefined;
async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  // The header is found by its title, which is off by default.
  mounted = await mountShell(
    [toastsFeature, zenFeature],
    {
      ...settings,
      header: { showTitle: true },
    },
    undefined,
    { right: true },
  );
  return mounted;
}
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

describe("zen mode", () => {
  it("drops the header, sidebars and status line, and puts them back when left", async () => {
    // The toast sits mid-top so it covers none of the labels checked below.
    const t = await mount({ toasts: { placement: "top center" } });
    const before = t.view.frame();
    for (const text of ["LEFTBAR", "RIGHTBAR", "STATUS", "SyPi"]) expect(before).toContain(text);
    await t.actions.run("zen.toggle");
    await t.settle();
    const zen = t.view.frame();
    for (const text of ["LEFTBAR", "RIGHTBAR", "STATUS"]) expect(zen).not.toContain(text);
    expect(zen).toContain("TRANSCRIPT");
    expect(zen).toContain("COMPOSER");
    expect(zen).toContain("Zen mode on");
    await t.actions.run("zen.toggle");
    await t.settle();
    for (const text of ["LEFTBAR", "RIGHTBAR", "STATUS"]) expect(t.view.frame()).toContain(text);
  });

  it("centres the conversation at the reading width the setting names", async () => {
    const t = await mount({ zen: { width: 60 } });
    await t.actions.run("zen.toggle");
    await t.settle();
    const narrow = columnOf(t.view.frame(), "COMPOSER");
    expect(narrow).toBeGreaterThanOrEqual(28);
    expect(narrow).toBeLessThanOrEqual(32);
    t.change("zen", { width: 100 });
    await t.settle();
    const wide = columnOf(t.view.frame(), "COMPOSER");
    expect(wide).toBeGreaterThanOrEqual(8);
    expect(wide).toBeLessThanOrEqual(12);
    t.change("zen", { width: 300 });
    await t.settle();
    expect(columnOf(t.view.frame(), "COMPOSER")).toBe(0);
  });

  it("keeps the status line and todos only when the settings say so", async () => {
    const t = await mount({ zen: { statusline: true, todos: false } });
    await t.actions.run("zen.toggle");
    await t.settle();
    expect(t.view.frame()).toContain("STATUS");
    expect(t.view.frame()).not.toContain("TODOS");
    t.change("zen", { statusline: false, todos: true });
    await t.settle();
    expect(t.view.frame()).not.toContain("STATUS");
    expect(t.view.frame()).toContain("TODOS");
  });

  it("starts on when the setting says so", async () => {
    const t = await mount({ zen: { startOn: true } });
    expect(t.view.frame()).not.toContain("LEFTBAR");
  });
});

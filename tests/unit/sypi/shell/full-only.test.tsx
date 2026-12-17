import { afterEach, describe, expect, it } from "vitest";
import { mountShell } from "./testing.tsx";
import { toastsFeature } from "../../../../apps/sypi/src/features/toasts/index.tsx";
import { sidebarsFeature } from "../../../../apps/sypi/src/shell/sidebars.tsx";
import { focusFeature } from "../../../../apps/sypi/src/shell/focus.ts";

type Mounted = Awaited<ReturnType<typeof mountShell>>;
let mounted: Mounted | undefined;
// A zen toast wraps inside its box; read its words across the wrap.
const flat = (frame: string) => frame.replaceAll(/\s+/gu, " ");
async function mount(mode: "full" | "zen") {
  mounted = await mountShell([toastsFeature, focusFeature, sidebarsFeature], {
    ui: { mode },
    toasts: { placement: "top center" },
  });
  return mounted;
}
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

describe("focus and the sidebars in the Zen interface", () => {
  it("the focus key says focus belongs to Full and leaves the state alone", async () => {
    const t = await mount("zen");
    await t.actions.run("focus.toggle");
    await t.settle();
    expect(t.app.get().focus).not.toBe(true);
    const frame = flat(t.view.frame());
    expect(frame).toContain("Focus mode is part of the Full interface");
    expect(frame).not.toContain("Focus mode on");
  });

  it("each sidebar key says the sidebar belongs to Full and records no preference", async () => {
    const t = await mount("zen");
    await t.actions.run("sidebar.left.toggle");
    await t.settle();
    expect(flat(t.view.frame())).toContain("The left sidebar is part of the Full interface");
    await t.actions.run("sidebar.right.toggle");
    await t.settle();
    expect(flat(t.view.frame())).toContain("The right sidebar is part of the Full interface");
    expect(t.app.get().sidebars ?? {}).toEqual({});
  });

  it("in Full the same keys still act, with no notice", async () => {
    const t = await mount("full");
    await t.actions.run("focus.toggle");
    await t.actions.run("sidebar.left.toggle");
    await t.settle();
    expect(t.app.get().focus).toBe(true);
    expect(t.app.get().sidebars?.left).toBe(false);
    expect(t.view.frame()).not.toContain("Full interface");
  });
});

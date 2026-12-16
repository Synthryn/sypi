import { afterEach, describe, expect, it } from "vitest";
import { mountShell } from "./testing.tsx";
import { toastsFeature } from "../../../../apps/sypi/src/features/toasts/index.tsx";
import { sidebarsFeature } from "../../../../apps/sypi/src/shell/sidebars.tsx";
import { zenFeature } from "../../../../apps/sypi/src/shell/zen.ts";

type Mounted = Awaited<ReturnType<typeof mountShell>>;
let mounted: Mounted | undefined;
// A minimal toast wraps inside its box; read its words across the wrap.
const flat = (frame: string) => frame.replaceAll(/\s+/gu, " ");
async function mount(mode: "full" | "minimal") {
  mounted = await mountShell([toastsFeature, zenFeature, sidebarsFeature], {
    ui: { mode },
    toasts: { placement: "top center" },
  });
  return mounted;
}
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

describe("zen and the sidebars in the Minimal interface", () => {
  it("the zen key says zen belongs to Full and leaves the state alone", async () => {
    const t = await mount("minimal");
    await t.actions.run("zen.toggle");
    await t.settle();
    expect(t.app.get().zen).not.toBe(true);
    const frame = flat(t.view.frame());
    expect(frame).toContain("Zen mode is part of the Full interface");
    expect(frame).not.toContain("Zen mode on");
  });

  it("each sidebar key says the sidebar belongs to Full and records no preference", async () => {
    const t = await mount("minimal");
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
    await t.actions.run("zen.toggle");
    await t.actions.run("sidebar.left.toggle");
    await t.settle();
    expect(t.app.get().zen).toBe(true);
    expect(t.app.get().sidebars?.left).toBe(false);
    expect(t.view.frame()).not.toContain("Full interface");
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { inMemoryExtensions } from "../../runtime/extensions.ts";
import { inMemoryPluginProfile, type PluginProfileSource } from "../../runtime/plugin-profile.ts";
import { mountFeature } from "../testing.tsx";
import { fakeViews, toolRecord } from "../plugin-views/testing.ts";
import { EXTENSIONS_OPEN, extensionsFeature } from "./index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const fixture = { origin: "fixture", packageId: "reader", contributionId: "pdf.read" };

async function mount(
  profile: PluginProfileSource,
  settings: Record<string, Record<string, unknown>> = {},
) {
  const views = fakeViews();
  views.set({ records: [toolRecord("reader", "pdf.read", "Read a PDF")] });
  const m = await mountFeature(
    extensionsFeature({
      source: inMemoryExtensions({}),
      run: () => Promise.resolve({ ok: true }),
      profile: { source: profile, views: views.views },
    }),
    ["palette"],
    { settings, columns: 110 },
  );
  unmount = () => m.view.unmount();
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  return m;
}

describe("model tools in the profile editor", () => {
  it("lists a registered tool as off, offers it with a button into the draft and withdraws it again", async () => {
    const profile = inMemoryPluginProfile();
    const m = await mount(profile);
    expect(m.view.frame()).toContain("reader.pdf.read");
    expect(m.view.frame()).toContain("Read a PDF");
    expect(m.view.frame()).toContain("off");

    await m.view.user.press(m.view.getByRole("button", { name: /^Offer$/u }));
    await m.settle();
    expect((await profile.tools()).ok && (await profile.tools())).toMatchObject({
      tools: [fixture],
    });
    expect(profile.dirty()).toBe(true);
    expect(m.view.frame()).toContain("offered");

    await m.view.user.press(m.view.getByRole("button", { name: /^Withdraw$/u }));
    await m.settle();
    expect(await profile.tools()).toEqual({ ok: true, tools: [] });
  });

  it("shows a tool the profile already offers as on, and the wording follows the settings", async () => {
    const m = await mount(inMemoryPluginProfile({ tools: [fixture] }), {
      extensionOps: { toolOffButton: "Stop offering" },
    });
    expect(m.view.frame()).toContain("offered");
    expect(m.view.frame()).toContain("Stop offering");
  });
});

import { afterEach, describe, expect, it } from "vitest";
import {
  inMemoryExtensions,
  type ExtensionDetails,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import type { PluginProfileSource } from "../../../../../apps/sypi/src/runtime/plugin-profile.ts";
import { mountFeature } from "../testing.tsx";
import {
  fakeViews,
  toolRecord,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";
import {
  EXTENSIONS_OPEN,
  extensionsFeature,
} from "../../../../../apps/sypi/src/features/extensions/index.tsx";
import { inMemoryPluginProfile } from "./harness.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const READER: ExtensionDetails = {
  id: "reader",
  name: "reader",
  version: "1.0.0",
  description: "Reads files",
  permissions: { mode: "inherit-profile" },
  program: undefined,
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
};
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
      profile: { source: profile, views: views.views },
    }),
    ["palette"],
    { settings, columns: 110, rows: 40 },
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
    expect(await profile.tools()).toMatchObject({ ok: true, tools: [fixture] });
    expect(profile.dirty()).toBe(true);
    expect(m.view.frame()).toContain("offered");

    await m.view.user.press(m.view.getByRole("button", { name: /^Withdraw$/u }));
    await m.settle();
    expect(await profile.tools()).toEqual({ ok: true, tools: [] });
  });

  it("reads the offered tools again after a package is turned on", async () => {
    const profile = inMemoryPluginProfile();
    const views = fakeViews();
    views.set({ records: [toolRecord("reader", "pdf.read", "Read a PDF")] });
    const source = inMemoryExtensions({
      "/ext/reader": { ...READER, tools: [{ name: "pdf.read", description: "Read a PDF" }] },
    });
    const m = await mountFeature(
      extensionsFeature({
        source,
        profile: { source: profile, views: views.views },
      }),
      ["palette"],
      { columns: 110, rows: 40 },
    );
    unmount = () => m.view.unmount();
    await m.actions.run(EXTENSIONS_OPEN);
    await m.settle();
    await m.view.user.press(m.view.getByRole("button", { name: /^Install from path…$/u }));
    await m.settle();
    await m.view.user.keyboard("/ext/reader");
    await m.view.user.press(m.view.getByRole("button", { name: /^Review$/u }));
    await m.settle();
    await m.view.user.press(m.view.getByRole("button", { name: /^Install and enable$/u }));
    await m.settle();
    expect(m.view.queryByRole("button", { name: /^Offer$/u })).not.toBeNull();
    // The runtime offers a package's tools when it is turned on; the panel must follow.
    await profile.setTools([fixture]);
    await m.view.user.press(m.view.getByRole("button", { name: /^Disable$/u }));
    await m.settle();
    await m.view.user.press(m.view.getByRole("button", { name: /^Enable…$/u }));
    await m.settle();
    await m.view.user.press(m.view.getByRole("button", { name: /^Enable$/u }));
    await m.settle();
    await m.view.user.keyboard("{Escape}");
    await m.settle();
    expect(m.view.queryByRole("button", { name: /^Withdraw$/u })).not.toBeNull();
  });

  it("shows a tool the profile already offers as on, and the wording follows the settings", async () => {
    const m = await mount(inMemoryPluginProfile({ tools: [fixture] }), {
      extensionOps: { toolOffButton: "Stop offering" },
    });
    expect(m.view.frame()).toContain("offered");
    expect(m.view.frame()).toContain("Stop offering");
  });
});

import { toolSwitches } from "./grants/switches.ts";
import { afterEach, describe, expect, it } from "vitest";
import { inMemoryDestinations } from "../../../../apps/sypi/src/runtime/destinations.ts";
import { inMemoryGrants } from "../../../../apps/sypi/src/runtime/grants.ts";
import {
  destinationsFeature,
  DESTINATIONS_OPEN,
} from "../../../../apps/sypi/src/features/destinations/index.tsx";
import { GRANTS_OPEN, grantsFeature } from "../../../../apps/sypi/src/features/grants/index.tsx";
import { configWith, mountFeature } from "./testing.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function openGrants(settings: Record<string, Record<string, unknown>> = {}) {
  const m = await mountFeature(
    grantsFeature({ source: inMemoryGrants({ profile: "default" }), tools: toolSwitches().tools }),
    ["palette"],
    {
      settings,
      columns: 100,
      before: ({ slots }) => {
        slots.declare("header", () => <span>SHELL-HEADER</span>);
        slots.declare("statusline", () => <span>SHELL-STATUS</span>);
      },
    },
  );
  unmount = () => m.view.unmount();
  await m.actions.run(GRANTS_OPEN);
  await m.settle();
  return m;
}

describe("a full-screen sheet", () => {
  it("is a modal dialog: a titled, closable body with hints, over the shell", async () => {
    const m = await openGrants();
    const frame = m.view.frame().replaceAll(/[ ]{2,}/gu, " ");
    for (const text of ["Permissions", "Esc close"]) expect(frame).toContain(text);
    expect(frame.indexOf("Permissions")).toBeLessThan(frame.indexOf("Esc close"));
    await m.view.user.press(m.view.getByRole("button", { name: /^Close$/u }));
    await m.settle();
    expect(m.view.frame()).not.toContain("Permissions");
  });

  it("follows the settings: its hints and its title", async () => {
    const m = await openGrants();
    m.config.set(
      configWith({
        sheets: { hints: "q leave" },
        grants: { title: "Access" },
      }),
    );
    await m.settle();
    const frame = m.view.frame().replaceAll(/[ ]{2,}/gu, " ");
    expect(frame).toContain("q leave");
    expect(frame).toContain("Access");
    expect(frame).not.toContain("Esc close");
  });

  it("shows an empty state with a title, a line of explanation and the action", async () => {
    const m = await openGrants();
    const frame = m.view.frame();
    expect(frame).toContain("No permission is granted.");
    expect(frame).toContain("Permissions appear here");
    // The action is an icon button: its name is the accessible label, not drawn text.
    expect(m.view.getByRole("button", { name: "Refresh permissions" })).toBeDefined();
    m.config.set(configWith({ grants: { emptyHint: "Nothing yet, come back later." } }));
    await m.settle();
    expect(m.view.frame()).toContain("Nothing yet, come back later.");
  });

  it("opens with its own first control focused, not Close", async () => {
    const m = await mountFeature(
      destinationsFeature({ source: inMemoryDestinations() }),
      ["palette"],
      { columns: 100, rows: 50 },
    );
    unmount = () => m.view.unmount();
    await m.actions.run(DESTINATIONS_OPEN);
    await m.settle();
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.view.frame()).toContain("Save destination");
  });
});

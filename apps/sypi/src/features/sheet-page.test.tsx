import { afterEach, describe, expect, it } from "vitest";
import { inMemoryDestinations } from "../runtime/destinations.ts";
import { inMemoryGrants } from "../runtime/grants.ts";
import { destinationsFeature, DESTINATIONS_OPEN } from "./destinations/index.tsx";
import { GRANTS_OPEN, grantsFeature } from "./grants/index.tsx";
import { configWith, mountFeature } from "./testing.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function openGrants(settings: Record<string, Record<string, unknown>> = {}) {
  const m = await mountFeature(
    grantsFeature({ source: inMemoryGrants({ profile: "default" }) }),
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
  it("is a page: the shell header and status line around a titled, closable body with hints", async () => {
    const m = await openGrants();
    const frame = m.view.frame().replaceAll(/[ ]{2,}/gu, " ");
    for (const text of ["SHELL-HEADER", "Permissions", "Close", "Esc close", "SHELL-STATUS"])
      expect(frame).toContain(text);
    expect(frame.indexOf("SHELL-HEADER")).toBeLessThan(frame.indexOf("Permissions"));
    expect(frame.indexOf("Permissions")).toBeLessThan(frame.indexOf("SHELL-STATUS"));
    await m.view.user.press(m.view.getByRole("button", { name: /^Close$/u }));
    await m.settle();
    expect(m.view.frame()).not.toContain("Permissions");
  });

  it("follows the settings: its hints, its title and the header with the composition", async () => {
    const m = await openGrants();
    m.config.set(
      configWith({
        sheets: { hints: "q leave" },
        grants: { title: "Access" },
        layout: { composition: "minimal" },
      }),
    );
    await m.settle();
    const frame = m.view.frame().replaceAll(/[ ]{2,}/gu, " ");
    expect(frame).toContain("q leave");
    expect(frame).toContain("Access");
    expect(frame).not.toContain("Esc close");
    expect(frame).not.toContain("SHELL-HEADER");
  });

  it("shows an empty state with a title, a line of explanation and the action", async () => {
    const m = await openGrants();
    const frame = m.view.frame();
    expect(frame).toContain("No permission is granted.");
    expect(frame).toContain("Permissions appear here");
    expect(frame).toContain("Refresh grants");
    m.config.set(configWith({ grants: { emptyHint: "Nothing yet, come back later." } }));
    await m.settle();
    expect(m.view.frame()).toContain("Nothing yet, come back later.");
  });

  it("opens with its own first control focused, not Close", async () => {
    const m = await mountFeature(
      destinationsFeature({ source: inMemoryDestinations() }),
      ["palette"],
      { columns: 100 },
    );
    unmount = () => m.view.unmount();
    await m.actions.run(DESTINATIONS_OPEN);
    await m.settle();
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.view.frame()).toContain("Save destination");
  });
});

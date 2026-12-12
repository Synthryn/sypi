import { describe, expect, it } from "vitest";
import { inMemoryDestinations } from "../../../../../apps/sypi/src/runtime/destinations.ts";
import { destinationsFeature } from "../../../../../apps/sypi/src/features/destinations/index.tsx";
import { mountSettings } from "./harness.tsx";

describe("a click on text in a tab's managed section", () => {
  it("keeps the keys in the page, so Escape still closes it", async () => {
    const m = await mountSettings({}, [destinationsFeature({ source: inMemoryDestinations() })], {
      columns: 150,
      rows: 44,
    });
    await m.open();
    await m.view.user.press(m.view.getByText("Destinations"));
    await m.settle();
    await m.view.user.press(m.view.getByText(/^The web addresses plugins may contact/u));
    await m.settle();
    await m.keys("{Escape}");
    expect(m.frame()).toContain("TRANSCRIPT");
  });

  it("still lets a control in the section take the keys: Add destination's id field gets the typing", async () => {
    const m = await mountSettings({}, [destinationsFeature({ source: inMemoryDestinations() })], {
      columns: 150,
      rows: 44,
    });
    await m.open();
    await m.view.user.press(m.view.getByText("Destinations"));
    await m.settle();
    await m.view.user.press(m.view.getByRole("button", { name: /^Add destination$/u }));
    await m.settle();
    await m.view.user.keyboard("alerts");
    await m.settle();
    // The typing lands in the form's id field, not the page's search field (the line with ⌕).
    const typed = m
      .frame()
      .split("\n")
      .filter((line) => line.includes("alerts"));
    expect(typed).toHaveLength(1);
    expect(typed[0]).not.toContain("⌕");
  });

  it("leaves the keys in a field the pointer pressed inside the section", async () => {
    const m = await mountSettings({}, [destinationsFeature({ source: inMemoryDestinations() })], {
      columns: 150,
      rows: 44,
    });
    await m.open();
    await m.view.user.press(m.view.getByText("Destinations"));
    await m.settle();
    await m.view.user.press(m.view.getByRole("button", { name: /^Add destination$/u }));
    await m.settle();
    // The id field took the focus on open; a press moves it to the URL field, not to the page's search.
    await m.view.user.press(m.view.getByRole("textbox", { name: "Destination URL" }));
    await m.settle();
    await m.view.user.keyboard("https://hooks.test");
    await m.settle();
    const typed = m
      .frame()
      .split("\n")
      .filter((line) => line.includes("https://hooks.test"));
    expect(typed).toHaveLength(1);
    expect(typed[0]).not.toContain("⌕");
    expect(m.frame()).toContain("Search settings");
  });
});

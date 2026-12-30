import { describe, expect, it } from "vitest";
import { inMemoryExtensions } from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { freshRoot, mountOnboarding, pkg } from "./harness.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

describe("first-run preselected bundle", () => {
  it("starts with the essentials picked, and None drops them", async () => {
    const source = inMemoryExtensions(
      { "catalog:plan": pkg("plan") },
      [],
      [
        {
          id: "essentials",
          title: "Plan and undo",
          icon: "code",
          description: "Plans and rewind",
          plugins: ["plan"],
        },
      ],
    );
    const m = await mountOnboarding(
      freshRoot('[onboarding]\nsteps = "bundles,done"\ncardRows = 100\n'),
      undefined,
      undefined,
      source,
      { columns: 100, rows: 120 },
    );
    await eventually(() => expect(m.view.frame()).toContain("Selected: 1 plugin"));
    await m.view.user.press(m.view.getByText(/Start bare/u));
    expect(m.view.frame()).not.toContain("Selected: 1 plugin");
    await m.keys("{Enter}");
    expect(m.frame()).not.toContain("Review 1");
    const listing = await source.list();
    expect(listing.ok && listing.installed).toEqual([]);
  });

  it("keeps None after Next and Back", async () => {
    const source = inMemoryExtensions(
      { "catalog:plan": pkg("plan") },
      [],
      [
        {
          id: "essentials",
          title: "Plan and undo",
          icon: "code",
          description: "Plans and rewind",
          plugins: ["plan"],
        },
      ],
    );
    const m = await mountOnboarding(
      freshRoot('[onboarding]\nsteps = "bundles,done"\ncardRows = 100\n'),
      undefined,
      undefined,
      source,
      { columns: 100, rows: 120 },
    );
    await eventually(() => expect(m.view.frame()).toContain("Selected: 1 plugin"));
    await m.view.user.press(m.view.getByText(/Start bare/u));
    expect(m.view.frame()).not.toContain("Selected: 1 plugin");
    await m.keys("{Enter}");
    await m.keys("{ArrowLeft}");
    await eventually(() => expect(m.frame()).toContain("Plan and undo"));
    expect(m.frame()).not.toContain("Selected: 1 plugin");
  });
});

import { describe, expect, it } from "vitest";
import { modelsSources } from "../../../../../apps/sypi/src/config/domains/models-catalogs.ts";
import { freshRoot, mountOnboarding, type Mounted } from "./harness.tsx";

const ALL = "provider,models.dev,pi.dev,openrouter";

/** The catalogs checkbox in the given state, or null when it is drawn in another. */
const box = (m: Mounted, checked: boolean | "mixed") =>
  m.view.queryByRole("checkbox", { name: "Use public model catalogs", checked });

/** Mounts the flow and walks to the provider step (welcome, starter and import come first). */
async function atProvider(globalToml = "", columns = 120): Promise<Mounted> {
  const m = await mountOnboarding(freshRoot(globalToml), undefined, undefined, undefined, {
    columns,
    rows: 60,
  });
  await m.keys("{ArrowRight}{ArrowRight}{ArrowRight}");
  expect(m.frame()).toContain("Sign in to providers");
  // The search field holds the focus; the step's keys are for the buttons past it.
  await m.keys("{Tab}");
  return m;
}

describe("onboarding public model catalogs", () => {
  it("starts off, m turns every catalog on, and m again leaves only the provider's list", async () => {
    const m = await atProvider();
    expect(m.frame()).toContain("Use public model catalogs");
    expect(box(m, false)).not.toBeNull();
    await m.keys("m");
    expect(m.settings.get(modelsSources)).toBe(ALL);
    expect(box(m, true)).not.toBeNull();
    await m.keys("m");
    expect(m.settings.get(modelsSources)).toBe("provider");
    expect(box(m, false)).not.toBeNull();
  });

  it("with some catalogs on it says how many, and m turns on the rest", async () => {
    const m = await atProvider('[models]\nsources = "provider,pi.dev"\n');
    expect(m.frame()).toContain("Use public model catalogs  On: 1 of 3");
    expect(box(m, true)).toBeNull();
    await m.keys("m");
    expect(m.settings.get(modelsSources)).toBe(ALL);
    expect(box(m, true)).not.toBeNull();
    expect(m.frame()).not.toContain("On: 1 of 3");
  });

  it("skipping the provider step writes no model sources", async () => {
    const m = await atProvider();
    await m.keys("s");
    expect(m.frame()).toContain("Permissions");
    expect(m.settings.get(modelsSources)).toBe("provider");
    expect(m.written()).not.toContain("sources");
  });

  it("with a profile open the catalogs are turned on and off in that profile, not for every profile", async () => {
    const m = await atProvider();
    m.settings.useProfile("work");
    await m.keys("m");
    expect(m.settings.get(modelsSources)).toBe(ALL);
    expect(m.settings.get(modelsSources, "profile")).toBe(ALL);
    expect(m.written()).not.toContain("sources");
    await m.keys("m");
    expect(m.settings.get(modelsSources, "profile")).toBe("provider");
    expect(m.written()).not.toContain("sources");
  });

  it("on a phone the text wraps whole, the label names no key, and a tap turns the catalogs on", async () => {
    const m = await atProvider("", 45);
    const words = m
      .frame()
      .replaceAll(/[^\w.,:()\s-]/gu, " ")
      .split(/\s+/u)
      .join(" ");
    expect(words).toContain(
      "Keeps model lists accurate (models.dev, pi.dev, OpenRouter). No keys are sent.",
    );
    expect(m.frame()).not.toContain("(m)");
    await m.view.user.press(m.view.getByText(/Use public model catalogs/u));
    await m.settle();
    expect(m.settings.get(modelsSources)).toBe(ALL);
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { openHome } from "../home/harness.tsx";

let opened: Awaited<ReturnType<typeof openHome>> | undefined;
afterEach(async () => {
  await opened?.view.unmount();
  opened = undefined;
});

describe("launch.quiet", () => {
  it("turns the landing and the intro off whatever their own settings say", () => {
    const loud = testConfig({ launch: { mode: "every" }, hero: { enabled: true } });
    expect(loud.hero.enabled).toBe(true);
    expect(loud.launch.mode).toBe("every");
    const quiet = testConfig({
      launch: { quiet: true, mode: "every" },
      hero: { enabled: true },
    });
    expect(quiet.hero.enabled).toBe(false);
    expect(quiet.launch.mode).toBe("off");
  });

  it("leaves the home page without the startup tip, and shows it otherwise", async () => {
    const tips = { tour: { tips: "Alpha tip | Beta tip" }, hero: { enabled: false } };
    opened = await openHome({ settings: tips, seed: 0 });
    expect(opened.view.frame()).toContain("Alpha tip");
    await opened.view.unmount();
    opened = await openHome({ settings: { ...tips, launch: { quiet: true } }, seed: 0 });
    expect(opened.view.frame()).not.toContain("Alpha tip");
  });
});

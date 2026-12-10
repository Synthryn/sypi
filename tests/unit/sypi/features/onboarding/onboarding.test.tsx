import { describe, expect, it } from "vitest";
import { seededSource } from "../models/harness.tsx";
import { freshRoot, mountOnboarding } from "./harness.tsx";

describe("onboarding", () => {
  it("opens on a fresh home, walks every step, and finishing is remembered across a restart", async () => {
    const root = freshRoot();
    const m = await mountOnboarding(root);
    expect(m.frame()).not.toMatch(/Step \d+ of \d+/u);
    expect(m.frame()).toContain("Welcome");
    expect(m.frame()).not.toContain("TRANSCRIPT");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Choose a starter");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Bring your settings");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Sign in to a provider");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Pick a model");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Permissions");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Quick-start bundles");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Choose a theme");
    await m.keys("{ArrowDown}");
    expect(m.app.get().themeId).toBe("midnight");
    await m.keys("{ArrowRight}");
    expect(m.app.get().themeId).toBe("github-light");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Key basics");
    expect(m.frame()).toContain("Command palette");
    expect(m.frame()).toContain("ctrl+shift+p");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("You are set");
    expect(m.written()).not.toContain("done");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("TRANSCRIPT");
    expect(m.written()).toMatch(/\[onboarding\]\s+done = true/u);
    expect(m.written()).toMatch(/id = "github-light"/u);
    expect(m.app.get().themeId).toBe("github-light");

    const restarted = await mountOnboarding(root);
    expect(restarted.frame()).toContain("TRANSCRIPT");
    expect(restarted.frame()).not.toContain("Set up SyPi");
  });

  it("skips a step without keeping its choice, and Escape skips everything", async () => {
    const root = freshRoot();
    const m = await mountOnboarding(root);
    await m.keys("{ArrowRight}".repeat(7));
    await m.keys("{ArrowDown}{ArrowDown}");
    expect(m.app.get().themeId).toBe("midnight");
    await m.keys("s");
    expect(m.app.get().themeId).toBe("synthryn");
    expect(m.frame()).toContain("Key basics");
    await m.keys("{ArrowLeft}{ArrowDown}");
    expect(m.app.get().themeId).toBe("midnight");
    await m.keys("{Escape}");
    expect(m.app.get().themeId).toBe("synthryn");
    expect(m.frame()).toContain("TRANSCRIPT");
    expect(m.written()).toMatch(/done = true/u);
    expect(m.written()).not.toContain("[theme]");
  });

  it("is not shown when already done", async () => {
    const m = await mountOnboarding(freshRoot("[onboarding]\ndone = true\n"));
    expect(m.frame()).toContain("TRANSCRIPT");
  });

  it("draws the steps and labels the settings name, and says when a button has no action", async () => {
    const m = await mountOnboarding(
      freshRoot(
        '[onboarding]\nsteps = "welcome,provider"\nwelcomeTitle = "Hello there"\nnext = "Go on"\nfinish = "All done"\nproviderAction = "custom.nowhere"\n',
      ),
    );
    expect(m.frame()).not.toMatch(/Step \d+ of \d+/u);
    expect(m.frame()).toContain("Hello there");
    expect(m.frame()).toContain("Go on");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("All done");
    await m.keys("a");
    expect(m.frame()).toContain("Not available yet");
    m.actions.register({
      id: "custom.nowhere",
      title: "Sign in",
      run: () => ({ ok: false, reason: "no network" }),
    });
    await m.keys("a");
    expect(m.frame()).toContain("no network");
  });

  it("the provider step opens the sign-in and the model step opens the picker", async () => {
    const m = await mountOnboarding(freshRoot(), seededSource(), undefined, undefined, {
      columns: 120,
      rows: 60,
    });
    await m.keys("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(m.frame()).toContain("Sign in to a provider");
    await m.keys("a");
    expect(m.frame()).toContain("Search providers");
    expect(m.frame()).toContain("Beta");
    expect(m.frame()).not.toContain("Not available yet");
    await m.keys("{Escape}");
    await m.keys("{ArrowRight}");
    await m.keys("a");
    expect(m.frame()).toContain("Search models and providers");
    expect(m.frame()).toContain("Groq Large");
  });

  it("confirms a finished sign-in on the provider step once the sheet is closed", async () => {
    const m = await mountOnboarding(
      freshRoot('[models]\nsignInModels = "beta=beta-1"\n'),
      seededSource(),
    );
    await m.keys("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(m.frame()).not.toContain("Signed in to Beta");
    await m.keys("a");
    await m.keys("Beta{Enter}");
    await m.keys("sk-1");
    await m.keys("{Enter}");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("Sign in to a provider");
    expect(m.frame()).toContain("Signed in to Beta.");
  });

  it("shows the runtime's reason when the model step cannot list models", async () => {
    const source = {
      ...seededSource(),
      models: () => Promise.resolve({ ok: false as const, reason: "the runtime is not reachable" }),
    };
    const m = await mountOnboarding(freshRoot(), source);
    await m.keys("{ArrowRight}".repeat(4));
    await m.keys("a");
    expect(m.frame()).toContain("the runtime is not reachable");
  });

  it("runs again from the palette after it was done", async () => {
    const m = await mountOnboarding(freshRoot("[onboarding]\ndone = true\n"));
    await m.actions.run("palette.open");
    await m.settle();
    expect(m.frame()).toContain("Run onboarding");
    await m.keys("Run onb");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Set up SyPi");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("TRANSCRIPT");
  });
});

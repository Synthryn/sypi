import { describe, expect, it } from "vitest";
import { freshRoot, mountOnboarding } from "./harness.tsx";

describe("onboarding", () => {
  it("opens on a fresh home, walks every step, and finishing is remembered across a restart", async () => {
    const root = freshRoot();
    const m = await mountOnboarding(root);
    expect(m.frame()).toContain("Step 1 of 6");
    expect(m.frame()).toContain("Welcome");
    expect(m.frame()).not.toContain("TRANSCRIPT");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Sign in to a provider");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Pick a model");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Choose a theme");
    await m.keys("{ArrowDown}");
    expect(m.app.get().themeId).toBe("paper");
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
    expect(m.written()).toMatch(/id = "paper"/u);
    expect(m.app.get().themeId).toBe("paper");

    const restarted = await mountOnboarding(root);
    expect(restarted.frame()).toContain("TRANSCRIPT");
    expect(restarted.frame()).not.toContain("Step 1");
  });

  it("skips a step without keeping its choice, and Escape skips everything", async () => {
    const root = freshRoot();
    const m = await mountOnboarding(root);
    await m.keys("{ArrowRight}{ArrowRight}{ArrowRight}");
    await m.keys("{ArrowDown}{ArrowDown}");
    expect(m.app.get().themeId).toBe("midnight");
    await m.keys("s");
    expect(m.app.get().themeId).toBe("synthryn");
    expect(m.frame()).toContain("Key basics");
    await m.keys("{ArrowLeft}{ArrowDown}");
    expect(m.app.get().themeId).toBe("paper");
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
        '[onboarding]\nsteps = "welcome,provider"\nwelcomeTitle = "Hello there"\nnext = "Go on"\nfinish = "All done"\n',
      ),
    );
    expect(m.frame()).toContain("Step 1 of 2");
    expect(m.frame()).toContain("Hello there");
    expect(m.frame()).toContain("Go on");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("All done");
    await m.keys("a");
    expect(m.frame()).toContain("Not available yet");
    m.actions.register({
      id: "provider.login",
      title: "Sign in",
      run: () => ({ ok: false, reason: "no network" }),
    });
    await m.keys("a");
    expect(m.frame()).toContain("no network");
  });

  it("runs again from the palette after it was done", async () => {
    const m = await mountOnboarding(freshRoot("[onboarding]\ndone = true\n"));
    await m.actions.run("palette.open");
    await m.settle();
    expect(m.frame()).toContain("Run onboarding");
    await m.keys("Run onb");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Step 1 of 6");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("TRANSCRIPT");
  });
});

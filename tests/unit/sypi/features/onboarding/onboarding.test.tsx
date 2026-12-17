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
    expect(m.frame()).toContain("Ctrl+K");
    // The test terminal has no enhanced key reporting: Settings shows the key it can send.
    expect(m.frame()).toContain("Ctrl+S");
    expect(m.frame()).not.toContain("Ctrl+,");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("You are set");
    expect(m.written()).not.toContain("done = true");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("TRANSCRIPT");
    expect(m.written()).toMatch(/\[onboarding\][^[]*done = true/u);
    expect(m.written()).toMatch(/id = "github-light"/u);
    expect(m.app.get().themeId).toBe("github-light");

    const restarted = await mountOnboarding(root);
    expect(restarted.frame()).toContain("TRANSCRIPT");
    expect(restarted.frame()).not.toContain("Set up SyPi");
  });

  it("skips a step without keeping its choice, and Escape skips everything", async () => {
    const root = freshRoot();
    const m = await mountOnboarding(root);
    await m.keys("{ArrowRight}".repeat(6));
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

  it("key basics lists grouped essentials with the keys the keymap holds now", async () => {
    const m = await mountOnboarding(
      freshRoot(
        [
          "[onboarding]",
          'steps = "keys"',
          'keyActions = "session.send,run.stop;palette.open,no.such;missing.one"',
          'keyGroups = "Chat;Get around;Gone"',
          '[actions.keymap."palette.open"]',
          'keys = ["alt+j"]',
          "",
        ].join("\n"),
      ),
    );
    const frame = m.frame();
    expect(frame).toContain("Key basics");
    expect(frame).toMatch(/Chat[\s\S]*Send message[\s▐]+Enter[\s\S]*Stop current task[\s▐]+Esc/u);
    expect(frame).toMatch(/Get around[\s\S]*Command palette[\s▐]+Alt\+J/u);
    expect(frame).not.toContain("Ctrl+K");
    // A group whose actions are all unknown is left out, title and all.
    expect(frame).not.toContain("Gone");
    expect(frame).toContain("/help, or Settings");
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

  it("on a keyboard Sign in names its key, the hint names Esc, and a opens the sign-in", async () => {
    const m = await mountOnboarding(freshRoot(), seededSource(), undefined, undefined, {
      columns: 120,
      rows: 60,
    });
    await m.keys("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(m.frame()).toContain("Sign in (a)");
    expect(m.frame()).toContain("Esc skip all");
    await m.keys("a");
    expect(m.frame()).toContain("Search providers");
    const phone = await mountOnboarding(freshRoot(), seededSource(), undefined, undefined, {
      columns: 45,
      rows: 60,
    });
    await phone.keys("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(phone.frame()).toContain("Sign in to a provider");
    expect(phone.frame()).not.toContain("(a)");
    expect(phone.frame()).not.toContain("Esc");
  });

  it("Enter on the provider step signs in first, shows the model picked there, then moves on", async () => {
    const m = await mountOnboarding(freshRoot(), seededSource(), undefined, undefined, {
      columns: 120,
      rows: 60,
    });
    await m.keys("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(m.frame()).toContain("Sign in to a provider");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Search providers");
    expect(m.frame()).not.toContain("Not available yet");
    await m.keys("Groq{Enter}");
    await m.keys("sk-groq-2{Enter}");
    await m.view.user.press(m.view.getByText(/Groq Small/u));
    await m.settle();
    await m.keys("{Escape}");
    expect(m.frame()).toContain("Using Groq Small");
    // Signed in, Enter is Next again; the model was chosen in the sign-in, so the next step is
    // permissions, not a model step.
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Permissions");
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

  it("runs again from the palette after it was done", async () => {
    const m = await mountOnboarding(freshRoot("[onboarding]\ndone = true\n"));
    await m.actions.run("palette.open");
    await m.settle();
    await m.keys("Run onb");
    expect(m.frame()).toContain("Run onboarding");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Set up SyPi");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("TRANSCRIPT");
  });
});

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
    expect(m.frame()).toContain("Sign in to providers");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Permissions");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Quick start");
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
    expect(m.frame()).toContain("Connect a provider to start");
    expect(m.written()).not.toContain("done = true");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("TRANSCRIPT");
    expect(m.written()).toMatch(/\[onboarding\][^[]*done = true/u);
    expect(m.written()).toMatch(/id = "github-light"/u);
    expect(m.app.get().themeId).toBe("github-light");

    const restarted = await mountOnboarding(root);
    expect(restarted.frame()).toContain("TRANSCRIPT");
    expect(restarted.frame()).not.toContain("Welcome to SyPi");
  });

  it("skips a step without keeping its choice, and Escape goes back a step", async () => {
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
    expect(m.frame()).toContain("Quick start");
  });

  it("Escape on the welcome skips setup and writes no choices", async () => {
    const m = await mountOnboarding(freshRoot());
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
        '[onboarding]\nsteps = "welcome,provider"\nwelcomeTitle = "Hello there"\nstart = "Go on"\nfinish = "All done"\nproviderAction = "custom.nowhere"\n',
      ),
    );
    expect(m.frame()).not.toMatch(/Step \d+ of \d+/u);
    expect(m.frame()).toContain("Hello there");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("All done");
    await m.keys("{Tab}a");
    expect(m.frame()).toContain("Not available yet");
    m.actions.register({
      id: "custom.nowhere",
      title: "Sign in",
      run: () => ({ ok: false, reason: "no network" }),
    });
    await m.keys("a");
    expect(m.frame()).toContain("no network");
  });

  it("on a keyboard a opens the sign-in, and a phone names no keys", async () => {
    const m = await mountOnboarding(freshRoot(), seededSource(), undefined, undefined, {
      columns: 120,
      rows: 60,
    });
    await m.keys("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(m.frame()).toContain("Sign in to providers");
    await m.keys("{Tab}a");
    expect(m.frame()).toContain("Search providers");
    const phone = await mountOnboarding(freshRoot(), seededSource(), undefined, undefined, {
      columns: 45,
      rows: 60,
    });
    await phone.keys("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(phone.frame()).toContain("Sign in to providers");
    expect(phone.frame()).not.toContain("(a)");
    expect(phone.frame()).not.toContain("Esc");
  });

  it("Enter on the provider step always advances, signed in or not", async () => {
    const m = await mountOnboarding(freshRoot(), seededSource(), undefined, undefined, {
      columns: 120,
      rows: 60,
    });
    await m.keys("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(m.frame()).toContain("Sign in to providers");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Permissions");
    expect(m.frame()).not.toContain("Search providers");
  });

  it("confirms a finished sign-in on the provider step once the sheet is closed", async () => {
    const m = await mountOnboarding(
      freshRoot('[models]\nsignInModels = "beta=beta-1"\n'),
      seededSource(),
    );
    await m.keys("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(m.frame()).not.toContain("Signed in to Beta");
    await m.keys("{Tab}a");
    await m.keys("Beta{Enter}");
    await m.keys("sk-1");
    await m.keys("{Enter}");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("Sign in to providers");
    expect(m.frame()).toContain("Signed in to Beta.");
  });

  it("runs again from the palette after it was done", async () => {
    const m = await mountOnboarding(freshRoot("[onboarding]\ndone = true\n"));
    await m.actions.run("palette.open");
    await m.settle();
    await m.keys("Run onb");
    expect(m.frame()).toContain("Run onboarding");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Welcome to SyPi");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("TRANSCRIPT");
  });
});

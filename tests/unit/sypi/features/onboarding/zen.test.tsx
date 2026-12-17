import { describe, expect, it } from "vitest";
import { freshRoot, mountOnboarding } from "./harness.tsx";

const STEPS = "welcome,theme,provider,bundles,import,permissions,done";
const zen = (): string => freshRoot(`[onboarding]\nsteps = "${STEPS}"\n[ui]\nmode = "zen"\n`);

describe("Zen onboarding", () => {
  it("walks every step with its own header, body, cursor and choice", async () => {
    const m = await mountOnboarding(zen(), undefined, undefined, undefined, {
      columns: 100,
      rows: 50,
    });
    expect(m.frame()).toContain("Welcome to SyPi");
    expect(m.frame()).toContain("1 of 7");

    await m.keys("{Enter}");
    expect(m.frame()).toContain("2 of 7");
    expect(m.frame()).toContain("Choose a theme");
    expect(m.frame()).toContain("(\u25cf)");
    await m.keys("{ArrowDown}");
    expect(m.themed.length).toBeGreaterThan(0);

    await m.keys("{Enter}");
    expect(m.frame()).toContain("3 of 7");
    expect(m.frame()).toContain("Sign in to providers");

    await m.keys("{Enter}");
    expect(m.frame()).toContain("4 of 7");
    expect(m.frame()).toContain("Quick start");
    expect(m.frame()).toContain("\u25b8 ( ) None");
    await m.keys("{ArrowDown}{ArrowDown}");
    expect(m.frame()).toContain("\u25b8 ( ) Developer");
    await m.keys(" ");
    expect(m.frame()).toContain("\u25b8 (\u25cf) Developer");
    expect(m.frame()).toContain("Pick plugins one by one");
    await m.keys(" ");
    expect(m.frame()).toContain("\u25b8 ( ) Developer");

    await m.keys("{Enter}");
    expect(m.frame()).toContain("5 of 7");
    expect(m.frame()).toContain("Bring your settings");

    await m.keys("{Enter}");
    expect(m.frame()).toContain("6 of 7");
    expect(m.frame()).toContain("Permissions");
    expect(m.frame()).toContain("Without asking");
    expect(m.frame()).toContain("Asks first");

    await m.keys("{Enter}");
    expect(m.frame()).toContain("7 of 7");
    expect(m.frame()).toContain("You are all set");
    expect(m.frame()).toContain("Theme");
    expect(m.frame()).toContain("Defaults");
    expect(m.frame()).toContain("None connected");
  });
});

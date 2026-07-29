/**
 * Motion is gated on two things: what the user asked for, and whether the
 * surface is being operated rather than read.
 */
import { describe, expect, it } from "vitest";
import { abortReachSetting, motionSetting } from "../../core/profile.ts";
import { motionAllowed, motionLevel, parseMotionLevel } from "../../core/tui/motion.ts";

describe("motionLevel", () => {
  it("defaults to full and coerces a known level", () => {
    expect(motionLevel(undefined, {})).toBe("full");
    expect(motionLevel("reduced", {})).toBe("reduced");
    expect(motionLevel("none", {})).toBe("none");
  });

  it("ignores a level it does not recognise", () => {
    expect(motionLevel("sparkly", {})).toBe("full");
    expect(motionLevel(7, {})).toBe("full");
    expect(parseMotionLevel("sparkly")).toBeUndefined();
  });

  it("lets the environment override the profile", () => {
    expect(motionLevel("full", { SYPI_MOTION: "reduced" })).toBe("reduced");
  });

  it("lets NO_MOTION win over everything, but not when it is empty or 0", () => {
    expect(motionLevel("full", { NO_MOTION: "1", SYPI_MOTION: "full" })).toBe("none");
    expect(motionLevel("full", { NO_MOTION: "" })).toBe("full");
    expect(motionLevel("full", { NO_MOTION: "0" })).toBe("full");
  });
});

describe("profile fields", () => {
  it("reads the animation level straight through for motionLevel to coerce", () => {
    expect(motionSetting(undefined)).toBeUndefined();
    expect(motionSetting({ name: "p", ui: { motion: "reduced" } })).toBe("reduced");
    expect(motionLevel(motionSetting({ name: "p", ui: { motion: "none" } }), {})).toBe("none");
  });

  it("treats anything but an explicit foreground as the session-wide abort reach", () => {
    expect(abortReachSetting(undefined)).toBe("session");
    expect(abortReachSetting({ name: "p" })).toBe("session");
    expect(abortReachSetting({ name: "p", ui: { abortReach: "nonsense" } })).toBe("session");
    expect(abortReachSetting({ name: "p", ui: { abortReach: "foreground" } })).toBe("foreground");
  });
});

describe("motionAllowed", () => {
  it("never animates a surface being read", () => {
    expect(motionAllowed("full", "essential", false)).toBe(false);
    expect(motionAllowed("full", "decorative", false)).toBe(false);
  });

  it("animates everything on an operated surface at full", () => {
    expect(motionAllowed("full", "essential", true)).toBe(true);
    expect(motionAllowed("full", "decorative", true)).toBe(true);
  });

  it("keeps only meaning-carrying motion when reduced", () => {
    expect(motionAllowed("reduced", "essential", true)).toBe(true);
    expect(motionAllowed("reduced", "decorative", true)).toBe(false);
  });

  it("animates nothing at none", () => {
    expect(motionAllowed("none", "essential", true)).toBe(false);
    expect(motionAllowed("none", "decorative", true)).toBe(false);
  });
});

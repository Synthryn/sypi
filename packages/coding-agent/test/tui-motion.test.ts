/**
 * Motion is gated on two things: what the user asked for, and whether the
 * surface is being operated rather than read.
 */
import { describe, expect, it } from "vitest";
import {
  abortReachSetting,
  motionSetting,
  type Profile,
} from "@synthryn/sypi-coding-agent";
import {
  abortReachSetting as rootAbortReachSetting,
  motionSetting as rootMotionSetting,
} from "../../../core/profile.ts";
import {
  ACTIVITY_MOTION,
  INTRO_MOTION,
  MOTION_SPECS,
  motionAllowed,
  motionFrame,
  motionLevel,
  motionPeriodMs,
  motionSpec,
  parseMotionLevel,
  signatureMotion,
} from "../src/core/tui/motion.ts";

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
  it("keeps the root compatibility facade on the package-owned readers", () => {
    const profile: Profile = { name: "p", ui: { motion: "reduced", abortReach: "foreground" } };
    expect(rootMotionSetting(profile)).toBe(motionSetting(profile));
    expect(rootAbortReachSetting(profile)).toBe(abortReachSetting(profile));
  });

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
    for (const intensity of ["essential", "decorative", "signature"] as const) {
      expect(motionAllowed("full", intensity, "settled")).toBe(false);
    }
  });

  it("lets a live surface say work is happening and nothing more", () => {
    expect(motionAllowed("full", "essential", "live")).toBe(true);
    expect(motionAllowed("full", "decorative", "live")).toBe(false);
    expect(motionAllowed("full", "signature", "live")).toBe(false);
  });

  it("animates everything on an operated surface at full", () => {
    expect(motionAllowed("full", "essential", "operated")).toBe(true);
    expect(motionAllowed("full", "decorative", "operated")).toBe(true);
    expect(motionAllowed("full", "signature", "operated")).toBe(true);
  });

  it("keeps only meaning-carrying motion when reduced", () => {
    expect(motionAllowed("reduced", "essential", "operated")).toBe(true);
    expect(motionAllowed("reduced", "essential", "live")).toBe(true);
    expect(motionAllowed("reduced", "decorative", "operated")).toBe(false);
    expect(motionAllowed("reduced", "signature", "operated")).toBe(false);
  });

  it("animates nothing at none", () => {
    for (const intensity of ["essential", "decorative", "signature"] as const) {
      expect(motionAllowed("none", intensity, "operated")).toBe(false);
    }
  });
});

describe("the motion registry", () => {
  it("admits exactly one signature moment", () => {
    const signatures = MOTION_SPECS.filter((spec) => spec.intensity === "signature");
    expect(signatures).toEqual([INTRO_MOTION]);
    expect(signatureMotion()).toBe(INTRO_MOTION);
  });

  it("gives every animation a frame budget, a run time and a stated reason", () => {
    for (const spec of MOTION_SPECS) {
      expect(spec.periodMs, spec.id).toBeGreaterThan(0);
      expect(spec.reason.trim(), spec.id).not.toBe("");
      const runTime = spec.durationMs === "sustained" ? Number.POSITIVE_INFINITY : spec.durationMs;
      expect(runTime, spec.id).toBeGreaterThan(0);
      expect(motionSpec(spec.id)).toBe(spec);
    }
  });

  it("names no motion the registry does not carry", () => {
    expect(motionSpec("confetti")).toBeUndefined();
  });
});

describe("motionPeriodMs", () => {
  it("schedules nothing when the animation is not allowed", () => {
    expect(motionPeriodMs(ACTIVITY_MOTION, "none", "live")).toBe(0);
    expect(motionPeriodMs(ACTIVITY_MOTION, "full", "settled")).toBe(0);
    expect(motionPeriodMs(INTRO_MOTION, "reduced", "operated")).toBe(0);
  });

  it("stretches the repaint interval rather than only dropping rows", () => {
    const full = motionPeriodMs(ACTIVITY_MOTION, "full", "live");
    const reduced = motionPeriodMs(ACTIVITY_MOTION, "reduced", "live");
    expect(full).toBe(ACTIVITY_MOTION.periodMs);
    expect(reduced).toBeGreaterThan(full);
  });
});

describe("motionFrame", () => {
  it("wraps a sustained animation and holds a finite one on its last frame", () => {
    expect(motionFrame(ACTIVITY_MOTION, 0, 4)).toBe(0);
    expect(motionFrame(ACTIVITY_MOTION, ACTIVITY_MOTION.periodMs * 5, 4)).toBe(1);
    expect(motionFrame(INTRO_MOTION, 10 * 60 * 60 * 1000, 20)).toBe(19);
  });

  it("treats a nonsense clock as the first frame", () => {
    expect(motionFrame(ACTIVITY_MOTION, Number.NaN, 8)).toBe(0);
    expect(motionFrame(ACTIVITY_MOTION, -500, 8)).toBe(0);
  });
});

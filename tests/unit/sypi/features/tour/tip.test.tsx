import { describe, expect, it } from "vitest";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { freshRoot, mountTour } from "./harness.tsx";
import { tipIndex } from "../../../../../apps/sypi/src/features/tour/model.ts";

const DAY = 86_400_000;

describe("tip of the day", () => {
  it("picks by the day, by launch or the first", () => {
    expect(tipIndex("daily", 5, 3 * DAY + 10, 0.9)).toBe(3);
    expect(tipIndex("daily", 5, 3 * DAY + DAY - 1, 0.1)).toBe(3);
    expect(tipIndex("daily", 5, 5 * DAY, 0.9)).toBe(0);
    expect(tipIndex("launch", 5, 3 * DAY, 0.45)).toBe(2);
    expect(tipIndex("first", 5, 3 * DAY, 0.9)).toBe(0);
    expect(tipIndex("daily", 0, DAY, 0.5)).toBe(0);
  });

  it("shows one tip, a new one the next day, with key names filled in", async () => {
    let now = 0;
    const t = await mountTour(freshRoot(), { now: () => now });
    await t.set("tour.tips", "First tip {palette.open} | Second tip | Third tip");
    expect(t.frame()).toContain("Tip");
    expect(t.frame()).toContain("First tip ctrl+shift+p");
    expect(t.frame()).not.toContain("Second tip");
    now = DAY;
    await t.settle();
    expect(t.frame()).toContain("Second tip");
    expect(t.frame()).not.toContain("First tip");
  });

  it("follows the rotation mode, the label and the on switch", async () => {
    const t = await mountTour(freshRoot(), { now: () => 5 * DAY, seed: 0.9 });
    await t.set("tour.tips", "One | Two | Three");
    expect(t.frame()).toContain("Three");
    await t.set("tour.tipMode", "first");
    expect(t.frame()).toContain("One");
    await t.set("tour.tipLabel", "Did you know");
    expect(t.frame()).toContain("Did you know");
    await t.set("tour.tipsEnabled", false);
    expect(t.frame()).not.toContain("One");
    await t.set("tour.tipsEnabled", true);
    await t.set("tour.tips", "");
    expect(t.frame()).not.toContain("Did you know");
  });

  it("draws on the welcome card of an empty conversation", async () => {
    const t = await mountTour(freshRoot(), { slots: ["transcript"] });
    transcriptFeature.install(t);
    await t.set("tour.tips", "Only tip");
    expect(t.frame()).toContain("Welcome to SyPi");
    expect(t.frame()).toContain("Only tip");
  });
});

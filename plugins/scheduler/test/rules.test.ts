import { expect, it } from "vitest";
import { firstRun, inText, nextCron, nextRun, parseWhen, whenText } from "../src/rules.ts";
import { parseAction } from "../src/schedule.ts";
import { at } from "./helpers.ts";

// Friday 2026-12-04 10:30 local.
const NOW = at(2026, 12, 4, 10, 30);
const when = (text: string) => parseWhen(text, NOW);

it("reads relative one-time schedules", () => {
  expect(when("in 20m remind me to x")).toMatchObject({
    rule: { kind: "once", at: NOW + 20 * 60_000 },
    rest: "remind me to x",
    spec: "in 20m",
  });
  expect(when("in 1h30m run: y").rule).toEqual({ kind: "once", at: NOW + 90 * 60_000 });
  expect(when("in 2 hours run: y").rule).toEqual({ kind: "once", at: NOW + 120 * 60_000 });
  expect(() => when("in soon run: y")).toThrow("Say how long");
  expect(() => when("in 500d run: y")).toThrow("a second to a year");
});

it("reads clock-time one-time schedules, rolling a past time to tomorrow", () => {
  expect(when("at 9am run: y").rule).toEqual({ kind: "once", at: at(2026, 12, 5, 9) });
  expect(when("at 5:15pm run: y").rule).toEqual({ kind: "once", at: at(2026, 12, 4, 17, 15) });
  expect(when("tomorrow 14:30 run: y").rule).toEqual({ kind: "once", at: at(2026, 12, 5, 14, 30) });
  expect(when("tomorrow at 8 run: y").rule).toEqual({ kind: "once", at: at(2026, 12, 5, 8) });
  expect(when("2026-12-24 8:00 run: y").rule).toEqual({ kind: "once", at: at(2026, 12, 24, 8) });
  expect(() => when("today at 9:00 run: y")).toThrow("passed");
  expect(() => when("at 13pm run: y")).toThrow("not a time");
  expect(() => when("2026-02-31 run: y")).toThrow("not a date");
});

it("reads a limit reset time as a one-time schedule a minute after the provider's reset, and asks for a time when none is given", () => {
  const parsed = when("at limit reset 3:40pm run: y");
  expect(parsed).toMatchObject({ rest: "run: y", spec: "at limit reset 3:40pm" });
  expect(parsed.rule).toEqual({ kind: "reset", at: at(2026, 12, 4, 15, 41) });
  expect(when("when the usage limit resets at 9:00 remind: y").rule).toEqual({
    kind: "reset",
    at: at(2026, 12, 5, 9, 1),
  });
  expect(firstRun(parsed.rule, NOW)).toBe(at(2026, 12, 4, 15, 41));
  expect(nextRun(parsed.rule, NOW)).toBeNull();
  expect(() => when("at limit reset run: y")).toThrow("Say when the limit resets");
  // the plain clock-time form is unchanged
  expect(when("at 9am run: y").rule).toEqual({ kind: "once", at: at(2026, 12, 5, 9) });
});

it("reads repeating schedules as intervals or cron", () => {
  expect(when("every 2h run: y").rule).toEqual({ kind: "every", ms: 2 * 3_600_000 });
  expect(when("every 30 minutes remind: y").rule).toEqual({ kind: "every", ms: 30 * 60_000 });
  expect(() => when("every 10s run: y")).toThrow("shortest");
  expect(when("every weekday 9:00 run: y")).toMatchObject({
    rule: { kind: "cron", expr: "0 9 * * 1-5" },
    spec: "every weekday 9:00",
    rest: "run: y",
  });
  expect(when("every weekday run: y").rule).toEqual({ kind: "cron", expr: "0 9 * * 1-5" });
  expect(when("daily at 8 run: y").rule).toEqual({ kind: "cron", expr: "0 8 * * *" });
  expect(when("every day at 6:45pm run: y").rule).toEqual({ kind: "cron", expr: "45 18 * * *" });
  expect(when("every weekend 10:00 run: y").rule).toEqual({ kind: "cron", expr: "0 10 * * 0,6" });
  expect(when("every mon,thu 17:30 run: y").rule).toEqual({ kind: "cron", expr: "30 17 * * 1,4" });
  expect(when("every Monday and Friday at 9 run: y").rule).toEqual({
    kind: "cron",
    expr: "0 9 * * 1,5",
  });
  expect(when("hourly run: y").rule).toEqual({ kind: "cron", expr: "0 * * * *" });
  expect(() => when("every monthly run: y")).toThrow("not a day");
});

it("reads cron expressions, with or without the word cron", () => {
  expect(when("0 9 * * 1-5 run: y")).toMatchObject({
    rule: { kind: "cron", expr: "0 9 * * 1-5" },
    rest: "run: y",
  });
  expect(when("cron */15 8-18 * * mon-fri remind me to stretch")).toMatchObject({
    rule: { kind: "cron", expr: "*/15 8-18 * * mon-fri" },
    spec: "cron */15 8-18 * * mon-fri",
    rest: "remind me to stretch",
  });
  expect(() => when("61 * * * * run: y")).toThrow("minute");
  expect(() => when("* * * * 9 run: y")).toThrow("day of week");
  expect(() => when("5-1 * * * * run: y")).toThrow("backwards");
  expect(() => when("whenever you like run: y")).toThrow("When? Try:");
});

it("finds the next cron minute by field, with day of month and weekday as either", () => {
  expect(nextCron("0 9 * * 1-5", NOW)).toBe(at(2026, 12, 7, 9)); // Friday 10:30 -> Monday
  expect(nextCron("0 9 * * 1-5", at(2026, 12, 4, 8))).toBe(at(2026, 12, 4, 9));
  expect(nextCron("*/15 * * * *", NOW)).toBe(at(2026, 12, 4, 10, 45));
  expect(nextCron("30 10 * * *", NOW)).toBe(at(2026, 12, 5, 10, 30)); // strictly after
  expect(nextCron("0 0 1 jan *", NOW)).toBe(at(2027, 1, 1));
  expect(nextCron("0 12 13 * 5", NOW)).toBe(at(2026, 12, 4, 12)); // Fridays or the 13th
  expect(nextCron("0 12 13 * 5", at(2026, 12, 4, 13))).toBe(at(2026, 12, 11, 12));
  expect(nextCron("0 12 29 2 *", NOW)).toBe(at(2028, 2, 29, 12));
  expect(nextCron("0 12 31 2 *", NOW)).toBeNull();
  expect(nextCron("0 9 * * 7", NOW)).toBe(at(2026, 12, 6, 9)); // 7 is Sunday
});

it("computes the first and following runs", () => {
  expect(firstRun({ kind: "every", ms: 60_000 }, NOW)).toBe(NOW + 60_000);
  expect(nextRun({ kind: "every", ms: 3_600_000 }, NOW)).toBe(NOW + 3_600_000);
  expect(nextRun({ kind: "once", at: NOW }, NOW)).toBeNull();
  expect(nextRun({ kind: "cron", expr: "0 9 * * *" }, NOW)).toBe(at(2026, 12, 5, 9));
});

it("says times in words", () => {
  expect(whenText(at(2026, 12, 4, 14, 5), NOW)).toBe("today 14:05");
  expect(whenText(at(2026, 12, 5, 9), NOW)).toBe("tomorrow 09:00");
  expect(whenText(at(2026, 12, 7, 9), NOW)).toBe("Mon 09:00");
  expect(whenText(at(2026, 12, 24, 8), NOW)).toBe("Dec 24 08:00");
  expect(inText(NOW - 1, NOW)).toBe("due now");
  expect(inText(NOW + 20 * 60_000, NOW)).toBe("in 20 min");
  expect(inText(NOW + 3 * 3_600_000, NOW)).toBe("in 3 h");
  expect(inText(NOW + 3 * 86_400_000, NOW)).toBe("in 3 days");
});

it("splits what to do from when", () => {
  expect(parseAction("run: summarize open PRs")).toEqual({
    kind: "run",
    text: "summarize open PRs",
  });
  expect(parseAction("run summarize")).toEqual({ kind: "run", text: "summarize" });
  expect(parseAction(", remind me to check the deploy")).toEqual({
    kind: "remind",
    text: "check the deploy",
  });
  expect(parseAction("remind: stand up")).toEqual({ kind: "remind", text: "stand up" });
  expect(() => parseAction("summarize")).toThrow("Say what to do");
  expect(() => parseAction("run:")).toThrow("Say what to do");
});

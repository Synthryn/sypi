/**
 * The live indicator says what a tool declared it is doing, never what a
 * renderer guessed, and never nothing-shaped-like-something.
 */
import { describe, expect, it } from "vitest";
import type { Fg } from "../../../coding-agent/src/core/card.ts";
import {
  ACTIVITY_STILL_MARK,
  ActivityRegistry,
  ActivityTracker,
  activityLine,
  activityMessage,
  activityPhrase,
  activitySubject,
  PLAIN_ACTIVITY,
  SUBJECT_MAX_COLUMNS,
} from "../../../../core/tui/activity.ts";
import { SPINNER_FRAMES } from "../../../coding-agent/src/core/tui/progress.ts";
import { visibleWidth } from "../../../../core/width.ts";

const fg: Fg = (role, text) => `«${role}:${text}»`;

function registry(): ActivityRegistry {
  const reg = new ActivityRegistry();
  reg.declare("read", {
    verb: "reading",
    subject: (args) => String((args as never)["path"] ?? ""),
  });
  reg.declare("bash", {
    verb: "running",
    subject: (args) => String((args as never)["command"] ?? ""),
  });
  reg.declare("think", { verb: "thinking" });
  return reg;
}

describe("activitySubject", () => {
  it("reduces a path to its basename", () => {
    expect(activitySubject("/a/b/manager.ts")).toBe("manager.ts");
    expect(activitySubject("core/tui/motion.ts")).toBe("motion.ts");
    expect(activitySubject("manager.ts")).toBe("manager.ts");
  });

  it("reduces a command to its program, dropping inline assignments", () => {
    expect(activitySubject("npm run check")).toBe("npm");
    expect(activitySubject("TOKEN=hunter2 mysql -uroot app")).toBe("mysql");
    expect(activitySubject("mysql -uroot -phunter2 app_db")).not.toContain("hunter2");
  });

  it("caps a long subject rather than handing the ladder something unusable", () => {
    const cut = activitySubject("x".repeat(80));
    expect(visibleWidth(cut)).toBeLessThanOrEqual(SUBJECT_MAX_COLUMNS);
  });

  it("has nothing to say about empty arguments", () => {
    expect(activitySubject("   ")).toBe("");
    expect(activitySubject("")).toBe("");
  });
});

describe("ActivityRegistry", () => {
  it("returns nothing for a tool that declared nothing", () => {
    expect(registry().get("mystery")).toBeUndefined();
    expect(activityPhrase(registry(), "mystery", {})).toBeUndefined();
  });

  it("refuses a blank verb rather than declaring an empty phrase", () => {
    const reg = new ActivityRegistry();
    reg.declare("hollow", { verb: "  " });
    expect(reg.size).toBe(0);
  });

  it("composes a phrase from the declaration and the call arguments", () => {
    expect(activityPhrase(registry(), "read", { path: "/x/manager.ts" })).toEqual({
      verb: "reading",
      subject: "manager.ts",
    });
    expect(activityPhrase(registry(), "think", {})).toEqual({ verb: "thinking", subject: "" });
  });

  it("clears for a reload", () => {
    const reg = registry();
    reg.clear();
    expect(reg.size).toBe(0);
  });
});

describe("ActivityTracker", () => {
  it("reports nothing for an undeclared tool", () => {
    const tracker = new ActivityTracker(registry(), () => 0);
    expect(tracker.begin("1", "mystery", {})).toBe(false);
    expect(tracker.current()).toBeUndefined();
  });

  it("follows the turn from one activity to the next", () => {
    const tracker = new ActivityTracker(registry(), () => 0);
    tracker.begin("read", "read", { path: "a/one.ts" });
    expect(tracker.current()?.verb).toBe("reading");
    tracker.begin("bash", "bash", { command: "npm test" });
    expect(tracker.current()).toMatchObject({ verb: "running", subject: "npm" });
    tracker.end("bash");
    expect(tracker.current()?.verb).toBe("reading");
    tracker.end("read");
    expect(tracker.current()).toBeUndefined();
  });

  it("names the subject only once arguments have resolved", () => {
    const tracker = new ActivityTracker(registry(), () => 0);
    tracker.begin("read", "read", {});
    expect(tracker.current()?.subject).toBe("");
    tracker.update("read", { path: "/x/late.ts" });
    expect(tracker.current()?.subject).toBe("late.ts");
    // A later fragment that resolves to nothing must not erase what is known.
    tracker.update("read", {});
    expect(tracker.current()?.subject).toBe("late.ts");
  });

  it("stamps the start from the injected clock and clears wholesale", () => {
    let now = 1_000;
    const tracker = new ActivityTracker(registry(), () => now);
    tracker.begin("read", "read", { path: "a.ts" });
    now = 5_000;
    expect(tracker.current()?.startedAt).toBe(1_000);
    tracker.clear();
    expect(tracker.size).toBe(0);
  });
});

describe("activityMessage", () => {
  const phrase = { verb: "reading", subject: "motion.ts" };

  it("names the activity instead of saying working", () => {
    expect(activityMessage(phrase, 60, 12_000)).toBe("reading motion.ts · 12s");
  });

  it("falls back to a plain indicator when nothing true is known", () => {
    expect(activityMessage(undefined, 60)).toBe(PLAIN_ACTIVITY);
  });

  it("drops the elapsed cell, then the subject, as width runs out", () => {
    expect(activityMessage(phrase, 20, 12_000)).toBe("reading motion.ts");
    expect(activityMessage(phrase, 10, 12_000)).toBe("reading");
    expect(activityMessage(phrase, 0, 12_000)).toBe("");
  });

  it("truncates rather than overflowing when even the verb will not fit", () => {
    const line = activityMessage(phrase, 4, 12_000);
    expect(visibleWidth(line)).toBeLessThanOrEqual(4);
  });
});

describe("activityLine", () => {
  const activity = {
    id: "read",
    tool: "read",
    verb: "reading",
    subject: "motion.ts",
    startedAt: 0,
  };

  it("turns the mark while motion is allowed", () => {
    const painted = activityLine({ activity, fg, level: "full", now: 12_000 })(60);
    expect(painted).toHaveLength(1);
    const mark = SPINNER_FRAMES.some((frame) => painted[0]?.includes(frame));
    expect(mark).toBe(true);
    expect(painted[0]).toContain("reading motion.ts");
  });

  it("holds a still mark when motion is off, losing no information", () => {
    const painted = activityLine({ activity, fg, level: "none", now: 12_000 })(60);
    expect(painted[0]).toContain(ACTIVITY_STILL_MARK);
    expect(painted[0]).toContain("reading motion.ts");
    for (const frame of SPINNER_FRAMES) expect(painted[0]).not.toContain(frame);
  });

  it("stays inside its width at 20 columns and at one", () => {
    for (const width of [1, 2, 20]) {
      const painted = activityLine({ activity, fg, level: "full", now: 12_000 })(width);
      for (const line of painted) {
        expect(
          visibleWidth(line.replace(/«[a-zA-Z]+:|»/g, "")),
          `width ${width}`,
        ).toBeLessThanOrEqual(width);
      }
    }
  });

  it("shows the plain indicator when no tool has declared anything", () => {
    const painted = activityLine({ activity: undefined, fg, level: "full", now: 0 })(40);
    expect(painted[0]).toContain(PLAIN_ACTIVITY);
  });
});

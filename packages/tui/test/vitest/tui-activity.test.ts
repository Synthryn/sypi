/**
 * The live indicator says what a tool declared it is doing, never what a
 * renderer guessed, and never nothing-shaped-like-something.
 *
 * The product owner is ActivityService (core/tui/activity.ts): declare →
 * phrase → begin/update/end over an injected clock. The root-only
 * `activityLine` renderer is dead (the statusline owns that surface now), so
 * its spinner/still-mark tests are pruned here.
 */
import { describe, expect, it } from "vitest";
import {
  ACTIVITY_SUBJECT_MAX_COLUMNS,
  ActivityService,
  activityMessage,
  activitySubject,
  DEFAULT_ACTIVITY,
} from "../../../coding-agent/src/core/tui/activity.ts";
import { visibleWidth } from "../../../coding-agent/src/core/tui/width.ts";

function service(): ActivityService {
  const reg = new ActivityService(() => 0);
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
    expect(visibleWidth(cut)).toBeLessThanOrEqual(ACTIVITY_SUBJECT_MAX_COLUMNS);
  });

  it("has nothing to say about empty arguments", () => {
    expect(activitySubject("   ")).toBe("");
    expect(activitySubject("")).toBe("");
  });
});

describe("ActivityService declarations", () => {
  it("returns nothing for a tool that declared nothing", () => {
    expect(service().phrase("mystery", {})).toBeUndefined();
  });

  it("refuses a blank verb rather than declaring an empty phrase", () => {
    const reg = new ActivityService(() => 0);
    reg.declare("hollow", { verb: "  " });
    expect(reg.phrase("hollow", {})).toBeUndefined();
  });

  it("composes a phrase from the declaration and the call arguments", () => {
    expect(service().phrase("read", { path: "/x/manager.ts" })).toEqual({
      verb: "reading",
      subject: "manager.ts",
    });
    expect(service().phrase("think", {})).toEqual({ verb: "thinking", subject: "" });
  });

  it("clears declarations for a reload", () => {
    const reg = service();
    reg.reset();
    expect(reg.phrase("read", { path: "a.ts" })).toBeUndefined();
  });
});

describe("ActivityService tracker", () => {
  it("reports nothing for an undeclared tool", () => {
    const tracker = new ActivityService(() => 0);
    expect(tracker.begin("1", "mystery", {})).toBe(false);
    expect(tracker.current()).toBeUndefined();
  });

  it("follows the turn from one activity to the next", () => {
    const tracker = service();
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
    const tracker = service();
    tracker.begin("read", "read", {});
    expect(tracker.current()?.subject).toBe("");
    tracker.update("read", { path: "/x/late.ts" });
    expect(tracker.current()?.subject).toBe("late.ts");
    // A later fragment that resolves to nothing must not erase what is known.
    tracker.update("read", {});
    expect(tracker.current()?.subject).toBe("late.ts");
  });

  it("stamps the start from the injected clock and clears live wholesale", () => {
    let now = 1_000;
    const tracker = new ActivityService(() => now);
    tracker.declare("read", { verb: "reading" });
    tracker.begin("read", "read", {});
    now = 5_000;
    expect(tracker.current()?.startedAt).toBe(1_000);
    tracker.clearLive();
    expect(tracker.current()).toBeUndefined();
  });
});

describe("activityMessage", () => {
  const phrase = { verb: "reading", subject: "motion.ts" };

  it("names the activity instead of saying working", () => {
    expect(activityMessage(phrase, 60, 12_000)).toBe("reading motion.ts · 12s");
  });

  it("falls back to a plain indicator when nothing true is known", () => {
    expect(activityMessage(undefined, 60)).toBe(DEFAULT_ACTIVITY);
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

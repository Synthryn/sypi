import { expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import {
  batterySegment,
  clockSegment,
  costSegment,
  focusSegment,
  gitSegment,
  loadSegment,
  modelName,
  versionsSegment,
} from "../src/format.ts";
import { parseGit, parsePmset } from "../src/probes.ts";

it("git shows the branch and the dirty count, warning only when dirty", () => {
  expect(gitSegment({ branch: "main", dirty: 0 })).toEqual({
    text: "⎇ main",
    tone: "neutral",
  });
  expect(gitSegment({ branch: "dev", dirty: 3 })).toEqual({
    text: "⎇ dev ±3",
    tone: "warning",
  });
  expect(gitSegment(null).text).toBe("");
});

it("parses git status: branch with upstream, detached, no commits, dirty lines", () => {
  expect(parseGit("## main...origin/main [ahead 1]\n M a.ts\n?? b.ts\n")).toEqual({
    branch: "main",
    dirty: 2,
  });
  expect(parseGit("## HEAD (no branch)\n")).toEqual({
    branch: "detached",
    dirty: 0,
  });
  expect(parseGit("## No commits yet on trunk\n?? a\n")).toEqual({
    branch: "trunk",
    dirty: 1,
  });
  expect(parseGit("")).toBeNull();
});

it("the clock has minute resolution in 24-hour and 12-hour forms", () => {
  const at = new Date(2026, 10, 28, 14, 5, 59).getTime();
  expect(clockSegment(at, true).text).toBe("14:05");
  expect(clockSegment(at, false).text).toBe("2:05 PM");
  expect(clockSegment(new Date(2026, 10, 28, 0, 0).getTime(), false).text).toBe("12:00 AM");
});

it("the battery tones low charge and never warns while charging", () => {
  expect(batterySegment({ percent: 82, charging: false })).toEqual({
    text: "bat 82%",
    tone: "neutral",
  });
  expect(batterySegment({ percent: 30, charging: false }).tone).toBe("warning");
  expect(batterySegment({ percent: 10, charging: false }).tone).toBe("danger");
  expect(batterySegment({ percent: 10, charging: true })).toEqual({
    text: "⚡10%",
    tone: "neutral",
  });
  expect(parsePmset(" -InternalBattery-0 (id=1)\t82%; discharging; 4:21 remaining")).toEqual({
    percent: 82,
    charging: false,
  });
  expect(parsePmset("\t99%; charged; 0:00 remaining")?.charging).toBe(true);
  expect(parsePmset("Now drawing from 'AC Power'")).toBeNull();
});

it("cost shows dollars when reported and always tokens; empty before any call", () => {
  expect(costSegment(undefined).text).toBe("");
  expect(costSegment({ usd: 0.4234, tokens: 12_345 }).text).toBe("$0.42 · 12k tok");
  expect(costSegment({ usd: null, tokens: 950 }).text).toBe("950 tok");
});

it("model names are short", () => {
  expect(modelName("anthropic/claude-sonnet-5-5-20261101")).toBe("sonnet-5-5");
  expect(modelName("gpt-5.1-codex")).toBe("gpt-5.1-codex");
  expect(modelName("a-very-long-model-identifier-indeed")).toBe("a-very-long-model-i…");
  expect(modelName(undefined)).toBe("");
});

it("load, versions and focus format", () => {
  expect(loadSegment(0.5, 8)).toEqual({ text: "load 0.50", tone: "neutral" });
  expect(loadSegment(9, 8).tone).toBe("warning");
  expect(loadSegment(17, 8).tone).toBe("danger");
  expect(versionsSegment({ node: "22.1", python: "3.12" }).text).toBe("node 22.1 · py 3.12");
  expect(versionsSegment({}).text).toBe("");
  expect(focusSegment({ kind: "idle" }).text).toBe("");
  expect(focusSegment({ kind: "running", remainingMs: 61_000, end: 99 })).toEqual({
    text: "focus 2m",
    tone: "info",
    template: "focus {left:99}",
  });
  expect(focusSegment({ kind: "done" })).toEqual({
    text: "focus done",
    tone: "success",
  });
});

it("configuration validates", () => {
  expect(configuration(null).segments).toEqual(["git", "model", "cost"]);
  expect(configuration({ segments: ["clock", "clock", "battery"] }).segments).toEqual([
    "clock",
    "battery",
  ]);
  expect(() => configuration({ segments: ["nope"] })).toThrow("segments must be");
  expect(() => configuration({ refreshSeconds: 1 })).toThrow("refreshSeconds");
  expect(() => configuration({ extra: 1 })).toThrow("unknown extra");
});

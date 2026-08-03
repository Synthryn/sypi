import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  lowUsageNotepadPath,
  recallLowUsageNotepad,
  readLowUsageNotepadSettings,
  readLowUsageNotepad,
  shouldWriteLowUsageNotepad,
  writeLowUsageNotepad,
} from "../src/core/low-usage-notepad.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("low-usage notepad", () => {
  it("writes bounded session-local state and recalls it", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-notepad-"));
    roots.push(root);
    const path = lowUsageNotepadPath(root, "session-1");
    writeLowUsageNotepad(path, {
      currentGoal: "  finish the release  ",
      openItems: ["verify tests", "verify tests", "x".repeat(400)],
      keyPaths: ["packages/coding-agent/src/core/low-usage-notepad.ts"],
    });
    expect(existsSync(path)).toBe(true);
    expect(readLowUsageNotepad(path)).toEqual({
      currentGoal: "finish the release",
      openItems: ["verify tests", `${"x".repeat(239)}…`],
      keyPaths: ["packages/coding-agent/src/core/low-usage-notepad.ts"],
    });
    expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(1);
  });

  it("writes only at the configured low-usage boundary", () => {
    const enabled = { enabled: true, threshold: 0.1 };
    expect(shouldWriteLowUsageNotepad(10, 100, enabled)).toBe(true);
    expect(shouldWriteLowUsageNotepad(11, 100, enabled)).toBe(false);
    expect(shouldWriteLowUsageNotepad(0, 0, enabled)).toBe(false);
    expect(shouldWriteLowUsageNotepad(1, 100, { enabled: false, threshold: 1 })).toBe(false);
  });

  it("reads the opt-out and threshold from the trusted profile", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-notepad-profile-"));
    roots.push(root);
    const agentDir = join(root, "agent");
    mkdirSync(join(agentDir, "profiles"), { recursive: true });
    writeFileSync(
      join(agentDir, "profiles", "personal.json"),
      JSON.stringify({ notepad: { enabled: false, threshold: 0.2 } }),
    );
    expect(readLowUsageNotepadSettings({ cwd: root, agentDir, projectTrusted: false })).toEqual({
      enabled: false,
      threshold: 0.2,
    });
  });

  it("keeps recall inside a deterministic append budget", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-notepad-recall-"));
    roots.push(root);
    const path = lowUsageNotepadPath(root, "session-1");
    writeLowUsageNotepad(path, {
      currentGoal: "goal",
      openItems: ["one", "two"],
      keyPaths: ["a.ts"],
    });

    const recall = recallLowUsageNotepad(path, {
      sessionId: "session-1",
      appendBudgetTokens: 24,
      timestamp: 1,
    });
    if (recall?.content.role !== "user") throw new Error("expected user notepad append");

    expect(recall).toMatchObject({
      id: "notepad:session-1",
      source: "notepad",
      kind: "memory",
      required: false,
      worstCaseTokens: 24,
      content: { role: "user", content: "[sypi notepad]\ngoal: go…", timestamp: 1 },
    });
    expect(recall?.content.content.length).toBe(recall?.worstCaseTokens);
  });

  it("skips recall when no append budget remains", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-notepad-no-budget-"));
    roots.push(root);
    const path = lowUsageNotepadPath(root, "session-1");
    writeLowUsageNotepad(path, { currentGoal: "goal", openItems: [], keyPaths: [] });

    expect(
      recallLowUsageNotepad(path, { sessionId: "session-1", appendBudgetTokens: 0, timestamp: 1 }),
    ).toBeUndefined();
  });

  it("rejects unsafe session ids", () => {
    expect(() => lowUsageNotepadPath("/tmp", "../other")).toThrow("invalid session id");
  });
});

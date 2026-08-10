/**
 * Hermetic precedence tests for core/discovery: the priority table, dedupe
 * first-wins semantics, shadowing, deterministic tie-breaks, the enabled
 * source filter and resolveCapabilities.
 */
import { describe, expect, it } from "vitest";
import {
  SOURCE_ORDER,
  SYPI_NATIVE_PRIORITY,
  dedupeCapabilities,
  discoveryIssueCount,
  filterEnabledSources,
  priorityFor,
  resolveCapabilities,
  type DiscoveryScan,
  type HarnessSourceId,
  type SkillCapability,
} from "../src/core/discovery/index.ts";

function skill(
  name: string,
  source: SkillCapability["source"],
  scope: SkillCapability["scope"],
  priority: number,
): SkillCapability {
  return { kind: "skill", name, source, scope, priority, path: `/tmp/${source}-${scope}-${name}` };
}

function scanWith(skills: SkillCapability[]): DiscoveryScan {
  return {
    skills,
    mcp: [],
    commands: [],
    tools: [],
    hooks: [],
    extensions: [],
    issues: [
      { source: "claude", code: "skipped-file", message: "nope", path: "/tmp/x" },
      { source: "codex", code: "malformed-config", message: "nope", path: "/tmp/y" },
    ],
  };
}

describe("discovery precedence", () => {
  it("exposes the SyPi-native priority constant at 100", () => {
    expect(SYPI_NATIVE_PRIORITY).toBe(100);
  });

  it("maps project and user priorities per harness", () => {
    expect(priorityFor("claude", "project")).toBe(80);
    expect(priorityFor("claude", "user")).toBe(75);
    expect(priorityFor("codex", "project")).toBe(70);
    expect(priorityFor("codex", "user")).toBe(65);
    expect(priorityFor("gemini", "project")).toBe(60);
    expect(priorityFor("opencode", "project")).toBe(55);
    expect(priorityFor("cursor", "project")).toBe(50);
    expect(priorityFor("windsurf", "project")).toBe(50);
    expect(priorityFor("cline", "project")).toBe(40);
    expect(priorityFor("github", "project")).toBe(30);
    expect(priorityFor("vscode", "project")).toBe(20);
    expect(priorityFor("mcp-json", "project")).toBe(85);
    expect(priorityFor("mcp-json", "user")).toBe(85);
  });

  it("keeps user scope below project scope of the same harness", () => {
    const harnesses: Array<HarnessSourceId> = [
      "claude",
      "codex",
      "gemini",
      "opencode",
      "cursor",
      "windsurf",
      "cline",
      "github",
      "vscode",
    ];
    for (const source of harnesses) {
      expect(priorityFor(source, "user")).toBeLessThan(priorityFor(source, "project"));
    }
  });

  it("dedupes first-wins by priority and flags the rest shadowed", () => {
    const scan = scanWith([
      skill("a", "claude", "user", 75),
      skill("a", "codex", "project", 70),
      skill("a", "claude", "project", 80),
      skill("b", "codex", "project", 70),
    ]);

    const resolved = dedupeCapabilities(scan);
    expect(resolved.skills).toHaveLength(4);
    const winner = resolved.skills.find((item) => item.name === "a" && item.shadowed === undefined);
    expect(winner?.source).toBe("claude");
    expect(winner?.scope).toBe("project");
    expect(resolved.skills.filter((item) => item.name === "a" && item.shadowed)).toHaveLength(2);
    expect(resolved.skills.filter((item) => item.name === "b")).toHaveLength(1);
  });

  it("keeps the resolved scan ordered by priority desc", () => {
    const scan = scanWith([
      skill("low", "github", "project", 30),
      skill("mid", "codex", "project", 70),
      skill("high", "claude", "project", 80),
    ]);

    const resolved = dedupeCapabilities(scan);
    expect(resolved.skills.map((item) => item.name)).toEqual(["high", "mid", "low"]);
  });

  it("breaks equal-priority ties with the fixed source order", () => {
    const scan = scanWith([
      skill("x", "windsurf", "project", 50),
      skill("x", "cursor", "project", 50),
    ]);

    const resolved = dedupeCapabilities(scan);
    const winner = resolved.skills.find((item) => item.name === "x" && item.shadowed === undefined);
    expect(winner?.source).toBe("cursor");
    expect(SOURCE_ORDER.indexOf("cursor")).toBeLessThan(SOURCE_ORDER.indexOf("windsurf"));
  });

  it("resolveCapabilities equals dedupeCapabilities", () => {
    const scan = scanWith([
      skill("a", "codex", "project", 70),
      skill("a", "claude", "project", 80),
    ]);
    expect(resolveCapabilities(scan)).toEqual(dedupeCapabilities(scan));
  });

  it("dedupe does not mutate the input scan", () => {
    const scan = scanWith([
      skill("a", "codex", "project", 70),
      skill("a", "claude", "project", 80),
    ]);
    const before = JSON.stringify(scan);
    dedupeCapabilities(scan);
    expect(JSON.stringify(scan)).toBe(before);
  });

  it("filterEnabledSources keeps only enabled sources including issues", () => {
    const scan = scanWith([
      skill("a", "claude", "project", 80),
      skill("b", "codex", "project", 70),
      skill("c", "gemini", "project", 60),
    ]);

    const filtered = filterEnabledSources(scan, ["claude", "gemini"]);
    expect(filtered.skills.map((item) => item.name)).toEqual(["a", "c"]);
    expect(filtered.issues.map((issue) => issue.source)).toEqual(["claude"]);
  });

  it("discoveryIssueCount counts scan issues", () => {
    expect(discoveryIssueCount(scanWith([]))).toBe(2);
  });
});

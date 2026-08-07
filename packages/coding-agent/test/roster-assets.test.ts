import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { inspectAgentRoster, resolveBundledRosterDir } from "../src/core/roster-inspection.ts";

const moduleUrl = new URL("../src/core/roster-inspection.ts", import.meta.url).href;

describe("bundled subagent roster assets", () => {
  it("uses package assets when they are available", () => {
    const resolved = resolveBundledRosterDir(moduleUrl, "/release/sypi");
    expect(resolved).toBe(fileURLToPath(new URL("../src/core/agents/", import.meta.url)));
  });

  it("uses the compiled binary sidecar when embedded modules have no directory", () => {
    const release = mkdtempSync(join(tmpdir(), "sypi-roster-binary-"));
    try {
      mkdirSync(join(release, "agents"));
      const resolved = resolveBundledRosterDir(
        "file:///embedded/core/roster-inspection.js",
        join(release, "sypi"),
      );
      expect(resolved).toBe(join(release, "agents"));
    } finally {
      rmSync(release, { recursive: true, force: true });
    }
  });

  it("keeps a deterministic missing package path for release diagnostics", () => {
    const resolved = resolveBundledRosterDir(
      "file:///embedded/core/roster-inspection.js",
      "/missing/sypi",
    );
    expect(resolved).toBe("/embedded/core/agents/");
  });

  it("accepts canonical optional capability tools while still flagging real typos", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-roster-policy-"));
    try {
      const bundled = join(root, "bundled");
      const roster = join(root, "subagents", "roster");
      mkdirSync(bundled, { recursive: true });
      mkdirSync(roster, { recursive: true });
      writeFileSync(
        join(roster, "review.md"),
        "---\nname: review\ntools: read, web, codegraph, apply_patch, atlasian\n---\nreview",
      );
      const result = inspectAgentRoster({
        activeProfile: "personal",
        profileNames: ["personal"],
        toolNames: ["read"],
        agentDir: root,
        bundledRosterDir: bundled,
      });
      expect(result).toEqual({
        agents: 1,
        issues: ['roster: review.md — unknown tool "atlasian"'],
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  parseSubagentRosterTools,
  rewriteSubagentRosterFile,
  rewriteSubagentRosterTools,
} from "../src/core/subagent-roster-files.ts";

describe("subagent roster files", () => {
  it("preserves the roster body while isolating a profile override", () => {
    const source = "---\nname: planner\ntools: read, grep\n---\n\nPlan work.\n";
    const edited = rewriteSubagentRosterTools(source, "work", ["read", "bash"]);
    expect(edited).toContain("Plan work.");
    expect(parseSubagentRosterTools(edited ?? "")).toEqual({
      base: ["read", "grep"],
      work: ["read", "bash"],
    });
  });
});

describe("subagent roster file writes", () => {
  let agentDir: string;
  let rosterDir: string;
  let rolePath: string;

  beforeEach(() => {
    agentDir = mkdtempSync(join(tmpdir(), "sypi-roster-"));
    rosterDir = join(agentDir, "subagents", "roster");
    mkdirSync(rosterDir, { recursive: true });
    rolePath = join(rosterDir, "planner.md");
    writeFileSync(rolePath, "---\nname: planner\n---\n\nPlan work.\n", "utf8");
  });

  afterEach(() => {
    rmSync(agentDir, { recursive: true, force: true });
  });

  it("reports success when the roster file was written", () => {
    // A sidecar that is valid JSON but not an object is unusable, yet the
    // roster file itself is already saved by the time it is read.
    writeFileSync(join(rosterDir, ".seed-hashes.json"), "[]\n", "utf8");
    const saved = rewriteSubagentRosterFile(
      "planner.md",
      (current) => `${current}edited\n`,
      agentDir,
    );
    expect(readFileSync(rolePath, "utf8")).toContain("edited");
    expect(saved).toBe(true);
  });

  it("refuses to write while another holder has the roster lock", () => {
    mkdirSync(join(agentDir, "subagents", ".roster-seed.lock"));
    const saved = rewriteSubagentRosterFile(
      "planner.md",
      (current) => `${current}edited\n`,
      agentDir,
    );
    expect(saved).toBe(false);
    expect(readFileSync(rolePath, "utf8")).not.toContain("edited");
  });

  it("never loses an edit that was reported as saved", () => {
    let nested = false;
    let nestedSaved = false;
    const outerSaved = rewriteSubagentRosterFile(
      "planner.md",
      (current) => {
        if (!nested) {
          nested = true;
          nestedSaved = rewriteSubagentRosterFile(
            "planner.md",
            (inner) => `${inner}nested\n`,
            agentDir,
          );
        }
        return `${current}outer\n`;
      },
      agentDir,
    );
    const text = readFileSync(rolePath, "utf8");
    expect(outerSaved).toBe(true);
    expect(text).toContain("outer");
    // The concurrent edit either loses the race and says so, or it landed.
    expect(nestedSaved && !text.includes("nested")).toBe(false);
  });
});

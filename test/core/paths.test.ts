import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { SessionManager } from "@synthryn/sypi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import {
  agentDir,
  hostCommand,
  sypiHome,
  projectDir,
  projectOverrideDir,
  projectSlug,
  sessionSummaryCachePath,
  stateDir,
} from "../../core/paths.ts";
import { createHarness } from "../harness.ts";

describe("core/paths", () => {
  it("respects PI_CODING_AGENT_DIR and roots sypi home under it", () => {
    const h = createHarness();
    expect(agentDir()).toBe(h.home);
    expect(sypiHome()).toBe(join(h.home, "sypi"));
  });

  it("makes stable, distinct project slugs", () => {
    const a = projectSlug("/tmp/project-a");
    const b = projectSlug("/tmp/project-b");
    expect(a).toBe(projectSlug("/tmp/project-a"));
    expect(a).not.toBe(b);
    expect(a).toMatch(/^project-a-[0-9a-f]{8}$/);
  });

  it("creates state and project dirs on demand", () => {
    const h = createHarness();
    const logs = stateDir("logs");
    expect(existsSync(logs)).toBe(true);
    const proj = projectDir("checkpoints", "/tmp/some-repo");
    expect(existsSync(proj)).toBe(true);
    expect(proj.startsWith(join(h.home, "sypi", "checkpoints"))).toBe(true);
  });

  it("resolves the .pi/sypi override only when present", () => {
    const h = createHarness();
    expect(projectOverrideDir(h.cwd)).toBeUndefined();
    mkdirSync(join(h.cwd, ".pi", "sypi"), { recursive: true });
    expect(projectOverrideDir(h.cwd)).toBe(join(h.cwd, ".pi", "sypi"));
  });

  // The load path writes the session summary cache and cannot import this
  // module, so it mirrors the path. This is the mirror check.
  it("is where the session list actually writes its summary cache", async () => {
    const h = createHarness();
    const sessions = join(h.home, "session-store");
    mkdirSync(sessions, { recursive: true });
    const header = {
      type: "session",
      id: "alpha",
      version: 3,
      timestamp: "2026-01-01T00:00:00.000Z",
      cwd: h.cwd,
    };
    writeFileSync(join(sessions, "alpha.jsonl"), `${JSON.stringify(header)}\n`);

    await SessionManager.listAll(sessions);

    expect(existsSync(sessionSummaryCachePath())).toBe(true);
    expect(sessionSummaryCachePath()).toBe(join(h.home, "sypi", "cache", "sessions.json"));
  });
});

/** A PATH entry holding exactly the given executables, and nothing else. */
function pathWith(...names: readonly string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "sypi-path-"));
  for (const name of names) writeFileSync(join(dir, name), "", { mode: 0o755 });
  return dir;
}

describe("core/paths host command", () => {
  const originalPath = process.env["PATH"];

  afterEach(() => {
    process.env["PATH"] = originalPath;
  });

  it("prefers this project's own binary", () => {
    // The coexistence case: both installed, ours wins for our own children.
    process.env["PATH"] = pathWith("sypi", "pi");
    expect(hostCommand()).toBe("sypi");
  });

  it("falls back to the host it is installed into", () => {
    process.env["PATH"] = pathWith("pi");
    expect(hostCommand()).toBe("pi");
  });

  it("names the shipped binary when neither is installed", () => {
    // Nothing to probe: a spawn should fail naming the command we ship, not
    // the one we fall back to.
    process.env["PATH"] = [pathWith(), pathWith()].join(delimiter);
    expect(hostCommand()).toBe("sypi");
  });
});

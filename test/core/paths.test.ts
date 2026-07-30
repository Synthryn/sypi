import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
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
import { ENV_AGENT_DIR, getAgentDir } from "../../packages/coding-agent/src/config.ts";

function useTempProductHome(): string {
  const home = mkdtempSync(join(tmpdir(), "sypi-paths-"));
  process.env["SYPI_CODING_AGENT_DIR"] = home;
  return home;
}

describe("core/paths", () => {
  const originalProductHome = process.env["SYPI_CODING_AGENT_DIR"];
  const originalLegacyHome = process.env["PI_CODING_AGENT_DIR"];

  afterEach(() => {
    if (originalProductHome === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
    else process.env["SYPI_CODING_AGENT_DIR"] = originalProductHome;
    if (originalLegacyHome === undefined) delete process.env["PI_CODING_AGENT_DIR"];
    else process.env["PI_CODING_AGENT_DIR"] = originalLegacyHome;
  });

  it("shares the product-only state override with package config", () => {
    const home = useTempProductHome();
    const legacy = mkdtempSync(join(tmpdir(), "legacy-agent-"));
    process.env["PI_CODING_AGENT_DIR"] = legacy;

    expect(ENV_AGENT_DIR).toBe("SYPI_CODING_AGENT_DIR");
    expect(agentDir()).toBe(home);
    expect(getAgentDir()).toBe(home);
    expect(sypiHome()).toBe(home);
    expect(existsSync(legacy)).toBe(true);
  });

  it("defaults to the product state directory without reading a legacy override", () => {
    delete process.env["SYPI_CODING_AGENT_DIR"];
    process.env["PI_CODING_AGENT_DIR"] = mkdtempSync(join(tmpdir(), "legacy-agent-"));

    expect(agentDir()).toBe(join(homedir(), ".sypi"));
    expect(getAgentDir()).toBe(join(homedir(), ".sypi"));
  });

  it("makes stable, distinct project slugs", () => {
    const a = projectSlug("/tmp/project-a");
    const b = projectSlug("/tmp/project-b");
    expect(a).toBe(projectSlug("/tmp/project-a"));
    expect(a).not.toBe(b);
    expect(a).toMatch(/^project-a-[0-9a-f]{8}$/);
  });

  it("creates state and project dirs on demand", () => {
    const home = useTempProductHome();
    const logs = stateDir("logs");
    expect(existsSync(logs)).toBe(true);
    const proj = projectDir("checkpoints", "/tmp/some-repo");
    expect(existsSync(proj)).toBe(true);
    expect(proj.startsWith(join(home, "checkpoints"))).toBe(true);
  });

  it("resolves the .sypi override only when present", () => {
    const cwd = mkdtempSync(join(tmpdir(), "sypi-project-"));
    expect(projectOverrideDir(cwd)).toBeUndefined();
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    expect(projectOverrideDir(cwd)).toBe(join(cwd, ".sypi"));
  });

  it("does not treat a file as a project override directory", () => {
    const cwd = mkdtempSync(join(tmpdir(), "sypi-project-file-"));
    writeFileSync(join(cwd, ".sypi"), "not a directory");
    expect(projectOverrideDir(cwd)).toBeUndefined();
  });

  it("names the session summary cache under the product state root", () => {
    const home = useTempProductHome();
    expect(sessionSummaryCachePath()).toBe(join(home, "cache", "sessions.json"));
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

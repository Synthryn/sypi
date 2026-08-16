import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  agentDir,
  hostCommand,
  sypiHome,
  projectDir,
  projectOverrideDir,
  projectSlug,
  scratchDir,
  sessionSummaryCachePath,
  stateDir,
} from "../src/core/paths.ts";
import { ENV_AGENT_DIR, getAgentDir } from "../src/config.ts";

const temporaryDirectories: string[] = [];

function createTemporaryDirectory(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

function useTempProductHome(): string {
  const home = createTemporaryDirectory("sypi-paths-");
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
    while (temporaryDirectories.length > 0) {
      const directory = temporaryDirectories.pop();
      if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
    }
  });

  it("shares the product-only state override with package config", () => {
    const home = useTempProductHome();
    const legacy = createTemporaryDirectory("legacy-agent-");
    process.env["PI_CODING_AGENT_DIR"] = legacy;

    expect(ENV_AGENT_DIR).toBe("SYPI_CODING_AGENT_DIR");
    expect(agentDir()).toBe(home);
    expect(getAgentDir()).toBe(home);
    expect(sypiHome()).toBe(home);
    expect(existsSync(legacy)).toBe(true);
  });

  it("normalizes a leading-tilde product override identically to package config", () => {
    process.env["SYPI_CODING_AGENT_DIR"] = "~/.sypi-tilde-override";
    const expected = join(homedir(), ".sypi-tilde-override");
    expect(agentDir()).toBe(expected);
    expect(getAgentDir()).toBe(expected);
  });

  it("defaults to the product state directory without reading a legacy override", () => {
    delete process.env["SYPI_CODING_AGENT_DIR"];
    process.env["PI_CODING_AGENT_DIR"] = createTemporaryDirectory("legacy-agent-");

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

  it("creates nested state collections without allowing root escape", () => {
    const home = useTempProductHome();
    const segments = stateDir(join("compaction", "segments", "session-a"));

    expect(segments).toBe(join(home, "compaction", "segments", "session-a"));
    expect(statSync(segments).mode & 0o777).toBe(0o700);
    expect(() => stateDir(join("..", "outside"))).toThrow(
      "state directory must stay below product state root",
    );
  });

  it("creates and repairs per-session scratch directories", () => {
    const home = useTempProductHome();
    const existing = join(home, "scratch", "session-a");
    mkdirSync(existing, { recursive: true, mode: 0o755 });
    chmodSync(existing, 0o755);

    expect(scratchDir("session-a")).toBe(existing);
    expect(statSync(existing).mode & 0o777).toBe(0o700);
  });

  it("uses package-owned state paths and repairs directory permissions", () => {
    const home = useTempProductHome();
    const legacy = createTemporaryDirectory("legacy-agent-");
    const sentinel = join(legacy, "sentinel");
    process.env["PI_CODING_AGENT_DIR"] = legacy;
    writeFileSync(sentinel, "unchanged");
    mkdirSync(join(home, "logs"), { recursive: true, mode: 0o755 });
    chmodSync(join(home, "logs"), 0o755);

    expect(stateDir("logs")).toBe(join(home, "logs"));
    expect(statSync(join(home, "logs")).mode & 0o777).toBe(0o700);
    expect(projectDir("checkpoints", "/tmp/some-repo")).toBe(
      join(home, "checkpoints", projectSlug("/tmp/some-repo")),
    );
    expect(statSync(join(home, "checkpoints")).mode & 0o777).toBe(0o700);
    expect(statSync(projectDir("checkpoints", "/tmp/some-repo")).mode & 0o777).toBe(0o700);
    expect(readFileSync(sentinel, "utf8")).toBe("unchanged");
  });

  it("resolves the .sypi override only when present", () => {
    const cwd = createTemporaryDirectory("sypi-project-");
    expect(projectOverrideDir(cwd)).toBeUndefined();
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    expect(projectOverrideDir(cwd)).toBe(join(cwd, ".sypi"));
  });

  it("does not treat a file as a project override directory", () => {
    const cwd = createTemporaryDirectory("sypi-project-file-");
    writeFileSync(join(cwd, ".sypi"), "not a directory");
    expect(projectOverrideDir(cwd)).toBeUndefined();
  });

  it("names the session summary cache under the product state root", () => {
    const home = useTempProductHome();
    expect(sessionSummaryCachePath()).toBe(join(home, "cache", "sessions.json"));
  });
});

describe("core/paths host command", () => {
  const originalPath = process.env["PATH"];

  afterEach(() => {
    process.env["PATH"] = originalPath;
  });

  it("uses the shipped binary regardless of PATH", () => {
    process.env["PATH"] = "/untrusted/bin";
    expect(hostCommand()).toBe("sypi");
  });
});

/**
 * sypi installs beside the host it loads into, never over it. Every path sypi
 * owns resolves under `<agent>/sypi/`, so removing that one subtree is the
 * whole uninstall; the host-owned paths sypi reaches are enumerated below and
 * checked for completeness against the module's exports, so a new location
 * cannot appear without showing up in the diff as a classification.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as paths from "../core/paths.ts";

interface PathExport {
  readonly name: string;
  readonly resolve: (cwd: string) => string;
  /** Creates its directory as a side effect; only ever called under a temp home. */
  readonly creates?: true;
}

/** sypi's own state. All of it must live under {@link paths.sypiHome}. */
const SYPI_OWNED: readonly PathExport[] = [
  { name: "sypiHome", resolve: () => paths.sypiHome() },
  { name: "statePath", resolve: () => paths.statePath() },
  { name: "transpileCacheDir", resolve: () => paths.transpileCacheDir() },
  { name: "sessionSummaryCachePath", resolve: () => paths.sessionSummaryCachePath() },
  { name: "stateDir", resolve: () => paths.stateDir("logs"), creates: true },
  { name: "scratchRoot", resolve: () => paths.scratchRoot(), creates: true },
  { name: "scratchDir", resolve: () => paths.scratchDir("alpha"), creates: true },
  { name: "projectDir", resolve: (cwd) => paths.projectDir("checkpoints", cwd), creates: true },
];

/**
 * The host install's own files. sypi reads these and writes only the loader
 * files the host itself requires, so none of them is sypi state and an
 * uninstall must leave every one of them where it was.
 */
const HOST_OWNED: readonly PathExport[] = [
  { name: "agentDir", resolve: () => paths.agentDir() },
  { name: "extensionsDir", resolve: () => paths.extensionsDir() },
  { name: "settingsPath", resolve: () => paths.settingsPath() },
  { name: "authPath", resolve: () => paths.authPath() },
];

/** The one path in the user's own repository, read and never written. */
const REPO_SCOPED = ["projectOverrideDir"] as const;

/** Exports that answer a question or do work rather than name a location. */
const NOT_A_LOCATION = [
  "hostCommand",
  "projectSlug",
  "sweepScratch",
  "sweepTranspileCache",
] as const;

function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), "sypi-coexist-"));
  process.env["PI_CODING_AGENT_DIR"] = home;
  return home;
}

function tempRepo(): string {
  return mkdtempSync(join(tmpdir(), "sypi-coexist-repo-"));
}

describe("coexistence state layout", () => {
  const original = process.env["PI_CODING_AGENT_DIR"];

  afterEach(() => {
    if (original === undefined) delete process.env["PI_CODING_AGENT_DIR"];
    else process.env["PI_CODING_AGENT_DIR"] = original;
  });

  it("classifies every path core/paths exports", () => {
    const classified = [
      ...SYPI_OWNED.map((e) => e.name),
      ...HOST_OWNED.map((e) => e.name),
      ...REPO_SCOPED,
      ...NOT_A_LOCATION,
    ].toSorted();
    expect(
      Object.keys(paths).toSorted(),
      "a new core/paths export is a new location on disk - classify it as sypi-owned, host-owned, or repo-scoped",
    ).toEqual(classified);
  });

  it("adds no dotdir of its own to the user home", () => {
    // Reads the home location to assert composition only; writes nothing, so
    // only the exports without a mkdir side effect may be called here.
    delete process.env["PI_CODING_AGENT_DIR"];
    const hostDotdir = join(homedir(), ".pi");
    expect(paths.agentDir()).toBe(join(hostDotdir, "agent"));
    for (const entry of [...SYPI_OWNED, ...HOST_OWNED]) {
      if (entry.creates === true) continue;
      const resolved = entry.resolve(homedir());
      expect(
        resolved.startsWith(hostDotdir + sep),
        `${entry.name} resolves to ${resolved}, outside the host dotdir`,
      ).toBe(true);
    }
  });

  it("keeps every state path it owns inside its own root", () => {
    const home = tempHome();
    const root = paths.sypiHome();
    expect(root).toBe(join(home, "sypi"));
    for (const entry of SYPI_OWNED) {
      const resolved = entry.resolve(home);
      expect(
        resolved === root || resolved.startsWith(root + sep),
        `${entry.name} resolves to ${resolved}, outside ${root}`,
      ).toBe(true);
    }
  });

  it("reaches nothing of the host's from inside its own root", () => {
    const home = tempHome();
    const root = paths.sypiHome();
    for (const entry of HOST_OWNED) {
      const resolved = entry.resolve(home);
      expect(resolved.startsWith(root + sep), `${entry.name} resolves to ${resolved}`).toBe(false);
    }
    expect(paths.settingsPath()).toBe(join(home, "settings.json"));
    expect(paths.authPath()).toBe(join(home, "auth.json"));
    expect(paths.extensionsDir()).toBe(join(home, "extensions"));
  });

  it("leaves the host's files intact when its whole state root is removed", () => {
    const home = tempHome();
    const settings = JSON.stringify({ theme: "dark", packages: ["npm:something"] });
    const auth = JSON.stringify({ anthropic: { type: "oauth", access: "x" } });
    writeFileSync(paths.settingsPath(), settings);
    writeFileSync(paths.authPath(), auth);
    mkdirSync(paths.extensionsDir(), { recursive: true });
    paths.stateDir("logs");
    paths.projectDir("checkpoints", home);
    paths.scratchDir("alpha");
    writeFileSync(paths.statePath(), JSON.stringify({ profile: "work" }));
    expect(existsSync(paths.sypiHome())).toBe(true);

    rmSync(paths.sypiHome(), { recursive: true, force: true });

    expect(existsSync(paths.sypiHome())).toBe(false);
    expect(readFileSync(paths.settingsPath(), "utf8")).toBe(settings);
    expect(readFileSync(paths.authPath(), "utf8")).toBe(auth);
    expect(existsSync(paths.extensionsDir())).toBe(true);
    expect(readdirSync(home).toSorted()).toEqual(["auth.json", "extensions", "settings.json"]);
  });

  it("follows the host install it is loaded by, so two installs never share state", () => {
    const first = tempHome();
    const firstRoot = paths.sypiHome();
    paths.stateDir("logs");
    const second = tempHome();
    const secondRoot = paths.sypiHome();
    paths.stateDir("logs");

    expect(first).not.toBe(second);
    expect(firstRoot).not.toBe(secondRoot);
    expect(secondRoot.startsWith(firstRoot + sep)).toBe(false);
    expect(firstRoot.startsWith(secondRoot + sep)).toBe(false);
    expect(readdirSync(firstRoot)).toEqual(["logs"]);
  });

  it("writes no per-project state into the project itself", () => {
    tempHome();
    const repo = tempRepo();
    const project = paths.projectDir("checkpoints", repo);
    expect(project.startsWith(paths.sypiHome() + sep)).toBe(true);
    expect(project.startsWith(repo)).toBe(false);
    expect(readdirSync(repo)).toEqual([]);
  });

  it("never creates the project override directory it only reads", () => {
    tempHome();
    const repo = tempRepo();
    expect(paths.projectOverrideDir(repo)).toBeUndefined();
    expect(existsSync(join(repo, ".pi"))).toBe(false);
    expect(readdirSync(repo)).toEqual([]);
  });
});

/** A PATH entry holding exactly the given executables, and nothing else. */
function pathWith(...names: readonly string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "sypi-coexist-path-"));
  for (const name of names) writeFileSync(join(dir, name), "", { mode: 0o755 });
  return dir;
}

function stubPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
}

/**
 * The single platform branch in core/paths is the executable-suffix probe, so
 * these cover the three platforms sypi ships for. The state layout above has no
 * platform branch at all - it composes from `agentDir` through `join`, which
 * supplies the separator - so asserting it once covers every platform.
 */
describe("coexistence host binary probing", () => {
  const originalPlatform = process.platform;
  const originalPath = process.env["PATH"];
  const originalPathExt = process.env["PATHEXT"];

  beforeEach(() => {
    process.env["PATHEXT"] = ".EXE;.CMD;.BAT";
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform, configurable: true });
    if (originalPath === undefined) delete process.env["PATH"];
    else process.env["PATH"] = originalPath;
    if (originalPathExt === undefined) delete process.env["PATHEXT"];
    else process.env["PATHEXT"] = originalPathExt;
  });

  it("prefers our own binary over the host's on every platform", () => {
    const cases = [
      { platform: "darwin", names: ["sypi", "pi"] },
      { platform: "linux", names: ["sypi", "pi"] },
      { platform: "win32", names: ["sypi.EXE", "pi.EXE"] },
    ] as const;
    for (const { platform, names } of cases) {
      stubPlatform(platform);
      process.env["PATH"] = pathWith(...names);
      expect(paths.hostCommand(), platform).toBe("sypi");
    }
  });

  it("falls back to a host install present under any platform's suffix", () => {
    const cases = [
      { platform: "darwin", name: "pi" },
      { platform: "linux", name: "pi" },
      { platform: "win32", name: "pi.EXE" },
    ] as const;
    for (const { platform, name } of cases) {
      stubPlatform(platform);
      process.env["PATH"] = pathWith(name);
      expect(paths.hostCommand(), platform).toBe("pi");
    }
  });

  it("does not mistake a windows executable for a host install elsewhere", () => {
    for (const platform of ["darwin", "linux"] as const) {
      stubPlatform(platform);
      process.env["PATH"] = pathWith("pi.EXE");
      expect(paths.hostCommand(), platform).toBe("sypi");
    }
  });
});

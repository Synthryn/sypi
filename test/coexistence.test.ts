/**
 * Every product path resolves under its one state root. The classification
 * makes a newly exported path visible in review before it gains persistence.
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
import { afterEach, describe, expect, it } from "vitest";
import * as paths from "../packages/coding-agent/src/core/paths.ts";

interface PathExport {
  readonly name: string;
  readonly resolve: (cwd: string) => string;
  /** Creates its directory as a side effect; only ever called under a temp home. */
  readonly creates?: true;
}

/** sypi's own state. All of it must live under {@link paths.sypiHome}. */
const SYPI_OWNED: readonly PathExport[] = [
  { name: "sypiHome", resolve: () => paths.sypiHome() },
  { name: "agentDir", resolve: () => paths.agentDir() },
  { name: "extensionsDir", resolve: () => paths.extensionsDir() },
  { name: "settingsPath", resolve: () => paths.settingsPath() },
  { name: "authPath", resolve: () => paths.authPath() },
  { name: "statePath", resolve: () => paths.statePath() },
  { name: "benchmarkRunsDir", resolve: () => paths.benchmarkRunsDir(), creates: true },
  { name: "transpileCacheDir", resolve: () => paths.transpileCacheDir() },
  { name: "sessionSummaryCachePath", resolve: () => paths.sessionSummaryCachePath() },
  { name: "stateDir", resolve: () => paths.stateDir("logs"), creates: true },
  { name: "scratchRoot", resolve: () => paths.scratchRoot(), creates: true },
  { name: "scratchDir", resolve: () => paths.scratchDir("alpha"), creates: true },
  { name: "projectDir", resolve: (cwd) => paths.projectDir("checkpoints", cwd), creates: true },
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
  const home = join(mkdtempSync(join(tmpdir(), "sypi-coexist-")), ".sypi");
  process.env["SYPI_CODING_AGENT_DIR"] = home;
  return home;
}

function tempRepo(): string {
  return mkdtempSync(join(tmpdir(), "sypi-coexist-repo-"));
}

function snapshotTree(root: string, relative = ""): readonly string[] {
  const directory = join(root, relative);
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const child = join(relative, entry.name);
      if (entry.isDirectory()) return [`${child}/`, ...snapshotTree(root, child)];
      return [`${child}:${readFileSync(join(root, child)).toString("base64")}`];
    })
    .toSorted();
}

function seedIndependentState(root: string, marker: string): void {
  mkdirSync(join(root, "agent"), { recursive: true });
  mkdirSync(join(root, "sessions", "nested"), { recursive: true });
  writeFileSync(join(root, "agent", "settings.json"), `${marker} settings\n`);
  writeFileSync(join(root, "sessions", "nested", "history.jsonl"), `${marker} session\n`);
}

describe("coexistence state layout", () => {
  const originalProductHome = process.env["SYPI_CODING_AGENT_DIR"];
  const originalLegacyHome = process.env["PI_CODING_AGENT_DIR"];

  afterEach(() => {
    if (originalProductHome === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
    else process.env["SYPI_CODING_AGENT_DIR"] = originalProductHome;
    if (originalLegacyHome === undefined) delete process.env["PI_CODING_AGENT_DIR"];
    else process.env["PI_CODING_AGENT_DIR"] = originalLegacyHome;
  });

  it("classifies every path core/paths exports", () => {
    const classified = [
      ...SYPI_OWNED.map((e) => e.name),
      ...REPO_SCOPED,
      ...NOT_A_LOCATION,
    ].toSorted();
    expect(
      Object.keys(paths).toSorted(),
      "a new core/paths export is a new location on disk - classify it as product-owned or repo-scoped",
    ).toEqual(classified);
  });

  it("uses only the product dotdir when no override is set", () => {
    // Reads the home location to assert composition only; writes nothing, so
    // only the exports without a mkdir side effect may be called here.
    delete process.env["SYPI_CODING_AGENT_DIR"];
    process.env["PI_CODING_AGENT_DIR"] = mkdtempSync(join(tmpdir(), "legacy-agent-"));
    const productDotdir = join(homedir(), ".sypi");
    expect(paths.agentDir()).toBe(productDotdir);
    for (const entry of SYPI_OWNED) {
      if (entry.creates === true) continue;
      const resolved = entry.resolve(homedir());
      expect(
        resolved === productDotdir || resolved.startsWith(productDotdir + sep),
        `${entry.name} resolves to ${resolved}, outside the product dotdir`,
      ).toBe(true);
    }
  });

  it("keeps every state path it owns inside its own root", () => {
    const home = tempHome();
    const root = paths.sypiHome();
    expect(root).toBe(home);
    for (const entry of SYPI_OWNED) {
      const resolved = entry.resolve(home);
      expect(
        resolved === root || resolved.startsWith(root + sep),
        `${entry.name} resolves to ${resolved}, outside ${root}`,
      ).toBe(true);
    }
  });

  it("keeps every product path inside its own root", () => {
    const home = tempHome();
    const root = paths.sypiHome();
    for (const entry of SYPI_OWNED) {
      const resolved = entry.resolve(home);
      expect(
        resolved === root || resolved.startsWith(root + sep),
        `${entry.name} resolves to ${resolved}`,
      ).toBe(true);
    }
    expect(paths.settingsPath()).toBe(join(home, "settings.json"));
    expect(paths.authPath()).toBe(join(home, "auth.json"));
    expect(paths.extensionsDir()).toBe(join(home, "extensions"));
  });

  it("keeps all product data in the removable state root", () => {
    const home = tempHome();
    const settings = JSON.stringify({ theme: "dark", packages: ["npm:something"] });
    const auth = JSON.stringify({ anthropic: { type: "oauth", access: "x" } });
    mkdirSync(home, { recursive: true });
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
    expect(existsSync(paths.settingsPath())).toBe(false);
    expect(existsSync(paths.authPath())).toBe(false);
    expect(existsSync(paths.extensionsDir())).toBe(false);
  });

  it("leaves a populated legacy store untouched through product uninstall", () => {
    const legacy = mkdtempSync(join(tmpdir(), "pi-legacy-state-"));
    try {
      mkdirSync(join(legacy, "agent"), { recursive: true });
      mkdirSync(join(legacy, "sessions", "nested"), { recursive: true });
      writeFileSync(join(legacy, "agent", "settings.json"), '{"legacy":"keep"}\n');
      writeFileSync(join(legacy, "sessions", "nested", "history.jsonl"), "legacy session\n");
      const before = snapshotTree(legacy);
      process.env["PI_CODING_AGENT_DIR"] = legacy;
      const home = tempHome();
      expect(existsSync(home)).toBe(false);
      mkdirSync(home, { recursive: true });
      writeFileSync(paths.settingsPath(), '{"theme":"dark"}\n');
      paths.stateDir("logs");

      rmSync(paths.sypiHome(), { recursive: true, force: true });

      expect(snapshotTree(legacy)).toEqual(before);
      expect(existsSync(paths.sypiHome())).toBe(false);
    } finally {
      rmSync(legacy, { recursive: true, force: true });
    }
  });

  it("leaves pi and Jardopi fixture roots untouched through product uninstall", () => {
    const fixture = mkdtempSync(join(tmpdir(), "sypi-coexist-fixtures-"));
    try {
      const piState = join(fixture, "pi-state");
      const jardopiState = join(fixture, "jardopi-state");
      const productState = join(fixture, "sypi-state");
      seedIndependentState(piState, "pi");
      seedIndependentState(jardopiState, "jardopi");
      const piBefore = snapshotTree(piState);
      const jardopiBefore = snapshotTree(jardopiState);

      process.env["PI_CODING_AGENT_DIR"] = piState;
      process.env["SYPI_CODING_AGENT_DIR"] = productState;
      expect(existsSync(productState)).toBe(false);
      mkdirSync(productState, { recursive: true });
      writeFileSync(paths.settingsPath(), '{"theme":"dark"}\n', { encoding: "utf8", flag: "wx" });
      paths.stateDir("coexistence");
      paths.projectDir("checkpoints", join(fixture, "project"));

      rmSync(paths.sypiHome(), { recursive: true, force: true });

      expect(snapshotTree(piState)).toEqual(piBefore);
      expect(snapshotTree(jardopiState)).toEqual(jardopiBefore);
      expect(existsSync(productState)).toBe(false);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("keeps two product state roots separate", () => {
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
    expect(existsSync(join(repo, ".sypi"))).toBe(false);
    expect(readdirSync(repo)).toEqual([]);
  });
});

describe("coexistence host binary probing", () => {
  const originalPath = process.env["PATH"];

  afterEach(() => {
    if (originalPath === undefined) delete process.env["PATH"];
    else process.env["PATH"] = originalPath;
  });

  it("does not delegate child launch selection to PATH", () => {
    process.env["PATH"] = "/untrusted/bin";
    expect(paths.hostCommand()).toBe("sypi");
  });
});

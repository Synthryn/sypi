/**
 * Red and green paths for the extension runtime freshness gate: a build that
 * reproduces the committed `.js` passes and leaves its mtime untouched (the
 * build-packages cache reads mtimes), while a build whose output drifts from
 * the tracked bytes fails naming the stale file. The input-digest cache
 * skips rebuilds locally when nothing changed, and never in CI.
 *
 * The structural check covers packages WITHOUT a build script, where the
 * rebuild comparison cannot run: a shipped `.js` importing a deleted module
 * or a package.json `files` entry naming a missing file must fail the gate.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "scripts",
  "check-extensions-fresh.mjs",
);

const PINNED_MTIME = new Date("2020-01-02T03:04:05Z");

const dirs: string[] = [];

/**
 * A git-tracked package whose build writes `built` over the committed
 * index.js and logs every build invocation OUTSIDE the package tree, so the
 * log never feeds the input digest. Returns the surrounding fixture root;
 * the package lives in its `pkg/` child.
 */
function fixturePackage(committed: string, built: string): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-ext-fresh-"));
  dirs.push(root);
  const dir = join(root, "pkg");
  mkdirSync(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "fresh-fixture", private: true, scripts: { build: "node build.mjs" } }),
  );
  writeFileSync(
    join(dir, "build.mjs"),
    `import { appendFileSync, writeFileSync } from "node:fs";\n` +
      `appendFileSync("../builds.log", "build\\n");\n` +
      `writeFileSync("index.js", ${JSON.stringify(built)});\n`,
  );
  writeFileSync(join(dir, "index.js"), committed);
  utimesSync(join(dir, "index.js"), PINNED_MTIME, PINNED_MTIME);
  execFileSync("git", ["add", "package.json", "build.mjs", "index.js"], { cwd: dir });
  return root;
}

/**
 * A git-tracked package WITHOUT a build script: its committed runtime is
 * hand-maintained, so only the structural check covers it. `sources` maps
 * file names to contents; `files` is the manifest's shipped-file list.
 */
function structuralFixture(sources: Record<string, string>, files: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-ext-fresh-"));
  dirs.push(root);
  const dir = join(root, "pkg");
  mkdirSync(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "structural-fixture", private: true, files }),
  );
  for (const [name, content] of Object.entries(sources)) {
    writeFileSync(join(dir, name), content);
  }
  execFileSync("git", ["add", "--all"], { cwd: dir });
  return root;
}

function buildCount(root: string): number {
  const log = join(root, "builds.log");
  if (!existsSync(log)) return 0;
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line === "build").length;
}

/**
 * Every run pins the digest cache into the fixture and clears CI so the
 * repository cache stays untouched and a CI test runner exercises the same
 * local-trust path; a run opts back into CI behavior explicitly.
 */
function runChecker(
  root: string,
  env: Record<string, string> = {},
  write = false,
): { status: number; output: string } {
  try {
    const args = [SCRIPT, ...(write ? ["--write"] : []), join(root, "pkg")];
    const output = execFileSync(process.execPath, args, {
      encoding: "utf8",
      env: {
        ...process.env,
        SYPI_EXTENSIONS_FRESH_CACHE: join(root, "cache-digest"),
        CI: "",
        ...env,
      },
    });
    return { status: 0, output };
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string };
    return {
      status: failure.status ?? -1,
      output: `${failure.stdout ?? ""}${failure.stderr ?? ""}`,
    };
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("check-extensions-fresh", () => {
  it("passes a build that reproduces the committed runtime and restores mtimes", () => {
    const root = fixturePackage("export const answer = 42;\n", "export const answer = 42;\n");
    const result = runChecker(root);
    expect(result.output).toContain("1 package(s) rebuilt with no runtime drift");
    expect(result.status).toBe(0);
    // Restored to the pinned time: the rebuild must not invalidate the
    // build-packages mtime cache. utimes carries sub-millisecond loss.
    expect(statSync(join(root, "pkg", "index.js")).mtimeMs).toBeCloseTo(PINNED_MTIME.getTime(), 0);
  });

  it("fails a build whose output drifts from the tracked bytes, naming the file", () => {
    const root = fixturePackage("export const answer = 42;\n", "export const answer = 43;\n");
    const result = runChecker(root);
    expect(result.status).toBe(1);
    expect(result.output).toContain("stale committed runtime");
    expect(result.output).toContain("index.js");
  });

  it("accepts changed runtime output in local development mode", () => {
    const root = fixturePackage("export const answer = 42;\n", "export const answer = 43;\n");
    const result = runChecker(root, {}, true);
    expect(result.status).toBe(0);
    expect(result.output).toContain("updated runtime");
    expect(result.output).toContain("rebuilt for development");
    expect(readFileSync(join(root, "pkg", "index.js"), "utf8")).toBe("export const answer = 43;\n");

    const cached = runChecker(root);
    expect(cached.status).toBe(0);
    expect(cached.output).toContain("inputs unchanged since the last verified run");
    expect(buildCount(root)).toBe(1);
  });

  it("skips the rebuild locally while inputs are unchanged, but never in CI", () => {
    const root = fixturePackage("export const answer = 42;\n", "export const answer = 42;\n");

    const first = runChecker(root);
    expect(first.status).toBe(0);
    expect(first.output).toContain("rebuilt with no runtime drift in ");
    expect(buildCount(root)).toBe(1);

    const cached = runChecker(root);
    expect(cached.status).toBe(0);
    expect(cached.output).toContain("inputs unchanged since the last verified run");
    expect(buildCount(root)).toBe(1);

    const ci = runChecker(root, { CI: "true" });
    expect(ci.status).toBe(0);
    expect(ci.output).toContain("rebuilt with no runtime drift in ");
    expect(buildCount(root)).toBe(2);

    // Any package-tree edit invalidates the digest.
    writeFileSync(join(root, "pkg", "notes.txt"), "changed\n");
    const invalidated = runChecker(root);
    expect(invalidated.status).toBe(0);
    expect(invalidated.output).toContain("rebuilt with no runtime drift in ");
    expect(buildCount(root)).toBe(3);
  });

  it("never writes the cache on a failing run", () => {
    const root = fixturePackage("export const answer = 42;\n", "export const answer = 43;\n");
    expect(runChecker(root).status).toBe(1);
    expect(existsSync(join(root, "cache-digest"))).toBe(false);
  });

  it("fails a hand-maintained runtime whose relative import names a deleted module", () => {
    const root = structuralFixture(
      { "index.js": 'import { gone } from "./local-bash.js";\nexport const x = gone;\n' },
      ["index.js"],
    );
    const result = runChecker(root);
    expect(result.status).toBe(1);
    expect(result.output).toContain("dangling relative import");
    expect(result.output).toContain("./local-bash.js");
  });

  it("fails a package.json files entry that names a missing file", () => {
    const root = structuralFixture({ "index.js": "export const x = 1;\n" }, [
      "index.js",
      "local-bash.js",
    ]);
    const result = runChecker(root);
    expect(result.status).toBe(1);
    expect(result.output).toContain("files entry missing");
    expect(result.output).toContain("local-bash.js");
  });

  it("reports, rather than crashes on, a tracked runtime file deleted from disk", () => {
    // Mirrors an agent deleting a compiled `.js` without `git rm`: git still
    // tracks it (so the structural check's `git ls-files` lists it), but
    // reading it off disk throws ENOENT. That must become a failure line,
    // not an uncaught exception that kills the whole gate.
    const root = structuralFixture(
      { "index.js": "export const x = 1;\n", "rpc.js": "export const y = 2;\n" },
      ["index.js", "rpc.js"],
    );
    rmSync(join(root, "pkg", "rpc.js"));
    const result = runChecker(root);
    expect(result.status).toBe(1);
    expect(result.output).not.toContain("ENOENT");
    expect(result.output).not.toContain("at readFileSync");
    expect(result.output).toContain("rpc.js");
  });

  it("passes a build-script-less package whose shipped tree is structurally sound", () => {
    const root = structuralFixture(
      {
        "index.js": 'import { ok } from "./helper.js";\nexport const x = ok;\n',
        "helper.js": "export const ok = 1;\n",
      },
      ["index.js", "helper.js"],
    );
    const result = runChecker(root);
    expect(result.output).toContain("structurally sound");
    expect(result.status).toBe(0);
  });
});

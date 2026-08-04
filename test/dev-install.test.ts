/**
 * The dev loop, exercised: `npm run dev:install` has to hand the harness this
 * working tree, not a remote. A stand-in host records the argv it was called
 * with, so a script that started installing something else — or stopped naming
 * the checkout at all — fails here rather than on a contributor's machine.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSIONS_PACKAGE = join(ROOT, "extensions");

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Argv the stand-in host was invoked with, or undefined when it never ran. */
  readonly argv: string[] | undefined;
}

/** Run the script with a stand-in `sypi` on PATH that records its arguments. */
function runDevInstall(args: readonly string[], options: { host?: boolean } = {}): Run {
  const dir = mkdtempSync(join(tmpdir(), "sypi-dev-install-"));
  const record = join(dir, "argv.json");
  if (options.host !== false) {
    const host = join(dir, "sypi");
    // Absolute interpreter: PATH holds only this directory, so `env node` would
    // not resolve. Node 22+ runs extensionless shebang files as ESM, so the
    // record shim uses import syntax rather than require.
    writeFileSync(
      host,
      `#!${process.execPath}\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(record)}, JSON.stringify(process.argv.slice(2)));\n`,
    );
    chmodSync(host, 0o755);
  }
  // PATH holds the stand-in and nothing else, so a harness installed on the
  // machine running the suite can neither answer for it nor hide its absence.
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", join(ROOT, "scripts", "dev-install.ts"), ...args],
    { cwd: ROOT, encoding: "utf8", env: { ...process.env, PATH: dir } },
  );
  let argv: string[] | undefined;
  try {
    argv = JSON.parse(readFileSync(record, "utf8")) as string[];
  } catch {
    argv = undefined;
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, argv };
}

describe("dev:install", () => {
  it("installs this working tree's extensions package, by path", () => {
    const run = runDevInstall([]);
    expect(run.status, run.stderr).toBe(0);
    expect(run.argv?.[0]).toBe("install");
    expect(run.argv?.[1]).toBe(EXTENSIONS_PACKAGE);
    expect(run.stdout).toContain(EXTENSIONS_PACKAGE);
  });

  it("removes the same path on --remove", () => {
    const run = runDevInstall(["--remove"]);
    expect(run.status, run.stderr).toBe(0);
    expect(run.argv).toEqual(["remove", EXTENSIONS_PACKAGE]);
    expect(run.stdout).toContain(EXTENSIONS_PACKAGE);
  });

  it("names the remedy when no harness is installed", () => {
    const run = runDevInstall([], { host: false });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("install the harness first");
  });

  it("is the command the docs tell a contributor to run", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(manifest.scripts["dev:install"]).toContain("scripts/dev-install.ts");
  });
});

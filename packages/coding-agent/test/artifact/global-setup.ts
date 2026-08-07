/**
 * Shared packed-npm artifact for the real-artifact parity suites under
 * test/artifact/. Every one of them needs the same thing — this package
 * `npm pack`ed, extracted, with the repository node_modules linked beside
 * it — and packing per suite serializes ~3.5s of identical npm work onto
 * the gate's capped pool five times over. This global setup packs once and
 * hands the unpacked directory to the workers via SYPI_SHARED_NPM_ARTIFACT
 * (fork workers spawn after setup, so they inherit the mutation); suites
 * fall back to packing their own copy when the variable is absent.
 *
 * Runs with explicit test-file filters that name no artifact suite skip the
 * pack, so targeted unit-suite runs do not pay for it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const REPOSITORY_NODE_MODULES = join(PACKAGE_ROOT, "..", "..", "node_modules");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

function artifactSuiteMayRun(): boolean {
  const fileFilters = process.argv.slice(2).filter((argument) => argument.endsWith(".test.ts"));
  if (fileFilters.length === 0) return true;
  return fileFilters.some((argument) => argument.includes("artifact"));
}

function packSharedNpmArtifact(root: string): string {
  const packed = spawnSync(npm, ["pack", "--json", "--pack-destination", root], {
    cwd: PACKAGE_ROOT,
    encoding: "utf8",
    env: { ...process.env, npm_config_cache: join(root, "npm-cache") },
    timeout: 60_000,
  });
  if (packed.status !== 0) throw new Error(`npm pack failed: ${packed.stderr.trim()}`);
  const report: unknown = JSON.parse(packed.stdout);
  if (!Array.isArray(report) || report.length !== 1)
    throw new Error("npm pack did not report one artifact");
  const entry = report[0];
  if (
    typeof entry !== "object" ||
    entry === null ||
    !("filename" in entry) ||
    typeof entry.filename !== "string"
  ) {
    throw new Error("npm pack reported an invalid artifact");
  }
  const unpacked = join(root, "unpacked");
  mkdirSync(unpacked);
  const extracted = spawnSync("tar", ["-xzf", join(root, entry.filename), "-C", unpacked], {
    encoding: "utf8",
    timeout: 60_000,
  });
  if (extracted.status !== 0)
    throw new Error(`npm archive extraction failed: ${extracted.stderr.trim()}`);
  // Package-boundary marker: module resolution from the unpacked tree must
  // never escape into the temp directory's parents.
  writeFileSync(join(unpacked, "package.json"), '{"private":true}\n', "utf8");
  symlinkSync(
    REPOSITORY_NODE_MODULES,
    join(unpacked, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  if (!existsSync(join(unpacked, "package", "dist", "cli.js")))
    throw new Error("shared packed npm artifact is missing its CLI");
  return unpacked;
}

export default function setup(): (() => void) | undefined {
  if (!artifactSuiteMayRun()) return undefined;
  const root = mkdtempSync(join(tmpdir(), "sypi-shared-npm-artifact-"));
  try {
    process.env["SYPI_SHARED_NPM_ARTIFACT"] = packSharedNpmArtifact(root);
  } catch (error: unknown) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  return () => {
    delete process.env["SYPI_SHARED_NPM_ARTIFACT"];
    rmSync(root, { recursive: true, force: true });
  };
}

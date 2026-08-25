/**
 * Catalog freshness gate: every entry in the bundled catalog index pins an
 * exact npm version and the sha512 of a workspace package's decompressed
 * tarball. A drifted pin makes verified installs fail closed; a drifted
 * version ships silently. Version equality is gated on every run;
 * tarball-hash verification packs all 53 workspace packages, so it runs
 * only under the release smoke flag (SYPI_RELEASE_SMOKE=1), matching the
 * other release-only suites.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RELEASE_SMOKE = process.env["SYPI_RELEASE_SMOKE"] === "1";

interface CatalogPin {
  readonly entryName: string;
  readonly packageName: string;
  readonly version: string;
  readonly integrity: string | undefined;
}

interface WorkspacePackage {
  readonly dir: string;
  readonly version: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function readCatalogPins(): CatalogPin[] {
  const parsed: unknown = JSON.parse(
    readFileSync(
      join(ROOT, "packages", "coding-agent", "src", "core", "catalog", "index.json"),
      "utf8",
    ),
  );
  const catalog = asRecord(parsed);
  if (catalog === undefined || !Array.isArray(catalog["extensions"])) {
    throw new Error("bundled catalog index is invalid");
  }
  return catalog["extensions"].map((candidate: unknown): CatalogPin => {
    const entry = asRecord(candidate);
    const source = asRecord(entry?.["source"]);
    const entryName = typeof entry?.["name"] === "string" ? entry["name"] : "<unnamed>";
    if (source === undefined || source["kind"] !== "remote" || typeof source["spec"] !== "string") {
      throw new Error(`catalog entry ${entryName} has no remote npm source`);
    }
    const spec = source["spec"];
    const match = /^npm:(.+)@([^@]+)$/.exec(spec);
    if (match?.[1] === undefined || match[2] === undefined) {
      throw new Error(`catalog entry ${entryName} has a non-npm or unversioned spec: ${spec}`);
    }
    return {
      entryName,
      packageName: match[1],
      version: match[2],
      integrity: typeof source["integrity"] === "string" ? source["integrity"] : undefined,
    };
  });
}

function readPackageManifest(dir: string): { name: string; version: string } | undefined {
  let raw: string;
  try {
    raw = readFileSync(join(dir, "package.json"), "utf8");
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return undefined;
    }
    throw new Error(
      `catalog: could not read ${join(dir, "package.json")}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `catalog: could not parse ${join(dir, "package.json")}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const manifest = asRecord(parsed);
  const name = manifest?.["name"];
  const version = manifest?.["version"];
  return typeof name === "string" && typeof version === "string" ? { name, version } : undefined;
}

/** Every workspace package a catalog entry may pin: packages/* plus both extension tiers. */
function collectWorkspacePackages(): Map<string, WorkspacePackage> {
  const packageDirs: string[] = [];
  const packagesRoot = join(ROOT, "packages");
  for (const child of readdirSync(packagesRoot, { withFileTypes: true })) {
    if (child.isDirectory()) packageDirs.push(join(packagesRoot, child.name));
  }
  for (const tier of ["core", "optional"]) {
    const tierRoot = join(packagesRoot, "extensions", tier);
    for (const child of readdirSync(tierRoot, { withFileTypes: true })) {
      if (child.isDirectory()) packageDirs.push(join(tierRoot, child.name));
    }
  }
  const packages = new Map<string, WorkspacePackage>();
  for (const dir of packageDirs) {
    const manifest = readPackageManifest(dir);
    if (manifest !== undefined) packages.set(manifest.name, { dir, version: manifest.version });
  }
  return packages;
}

/**
 * The catalog pin for one packed workspace: the sha512 of the decompressed
 * tarball. The tar stream is byte-identical on every platform; the gzip
 * wrapper npm's own integrity hashes is not.
 */
function packTarSha512(packageDir: string, destination: string): string {
  const packed = spawnSync(
    "npm",
    ["pack", "--ignore-scripts", "--json", "--pack-destination", destination],
    {
      cwd: packageDir,
      encoding: "utf8",
      env: { ...process.env, npm_config_cache: join(destination, "npm-cache") },
      timeout: 120_000,
    },
  );
  if (packed.status !== 0) {
    throw new Error(`npm pack failed in ${packageDir}: ${packed.stderr.trim()}`);
  }
  const report: unknown = JSON.parse(packed.stdout);
  const artifact = asRecord(Array.isArray(report) ? report[0] : undefined);
  if (Array.isArray(report) && report.length === 1 && typeof artifact?.["filename"] === "string") {
    const archive = readFileSync(join(destination, artifact["filename"]));
    return `sha512-${createHash("sha512").update(gunzipSync(archive)).digest("base64")}`;
  }
  throw new Error(`npm pack did not report one artifact for ${packageDir}`);
}

describe("catalog pin freshness", () => {
  const pins = readCatalogPins();
  const workspace = collectWorkspacePackages();

  it("pins every catalog entry to the exact workspace package version", () => {
    expect(pins.length).toBeGreaterThan(0);
    for (const pin of pins) {
      const pkg = workspace.get(pin.packageName);
      expect(pkg, `${pin.entryName}: no workspace package named ${pin.packageName}`).toBeDefined();
      if (pkg === undefined) continue;
      expect
        .soft(
          pin.version,
          `${pin.entryName}: catalog pins ${pin.packageName}@${pin.version} but ${pkg.dir} is at ${pkg.version}`,
        )
        .toBe(pkg.version);
    }
  });

  describe.runIf(RELEASE_SMOKE)("release smoke", () => {
    // The describe body runs at collection even when the suite is skipped,
    // and afterAll of a skipped suite never fires — a collection-time
    // mkdtemp leaks one orphan directory per ordinary run.
    let destination = "";

    beforeAll(() => {
      destination = mkdtempSync(join(tmpdir(), "sypi-catalog-freshness-"));
    });

    afterAll(() => {
      rmSync(destination, { recursive: true, force: true });
    });

    it("pins every catalog entry's sha512 to a fresh npm pack", { timeout: 600_000 }, () => {
      for (const pin of pins) {
        const pkg = workspace.get(pin.packageName);
        if (pkg === undefined) continue; // already failed the version gate
        expect(pin.integrity, `${pin.entryName}: catalog entry has no sha512 integrity`).toMatch(
          /^sha512-/,
        );
        expect
          .soft(pin.integrity, `${pin.entryName}: stale sha512 pin for ${pin.packageName}`)
          .toBe(packTarSha512(pkg.dir, destination));
      }
    });
  });
});

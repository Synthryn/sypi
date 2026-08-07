/**
 * Published packages must never carry original source. The publishable
 * surface is guarded at the pack boundary: compiled packages' `files` lists
 * exclude every `.map` entry, so the full source that `inlineSources` embeds
 * into local build maps never rides a tarball. The guard is verified with a
 * real `npm pack`: the tarball is listed, extracted, and scanned for
 * source-carrying artifacts, so a config regression (maps back in `files`)
 * fails here rather than at publish time. The source guard only covers compiled
 * packages (main entry under `dist/`), whose `files` lists ship compiled
 * `.js`/`.d.ts` and no `.ts` sources; extensions are exempt by construction —
 * their main entry lives outside `dist/`, so they only carry the universal
 * no-maps invariant.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { PUBLISHED_PACKAGES } from "../tooling/release/published-packages.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Pack file lists for every workspace in one npm process, keyed by package name. */
function packedWorkspaces(cache: string): ReadonlyMap<string, readonly string[]> {
  const output = execFileSync(
    "npm",
    [
      "pack",
      "--dry-run",
      "--json",
      "--ignore-scripts",
      "--offline",
      "--cache",
      cache,
      "--workspaces",
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  const result: unknown = JSON.parse(output);
  if (!Array.isArray(result)) throw new Error("pack: expected a workspace result array");
  const byName = new Map<string, readonly string[]>();
  for (const entry of result) {
    if (entry === null || typeof entry !== "object") continue;
    const name = "name" in entry ? entry.name : undefined;
    const files = "files" in entry ? entry.files : undefined;
    if (typeof name !== "string" || !Array.isArray(files)) continue;
    byName.set(
      name,
      files.flatMap((file) => {
        if (file === null || typeof file !== "object" || !("path" in file)) return [];
        return typeof file.path === "string" ? [file.path] : [];
      }),
    );
  }
  return byName;
}

function realPack(path: string, cache: string, destination: string): string {
  const output = execFileSync(
    "npm",
    [
      "pack",
      "--json",
      "--ignore-scripts",
      "--offline",
      "--cache",
      cache,
      "--pack-destination",
      destination,
    ],
    { cwd: join(ROOT, path), encoding: "utf8" },
  );
  const result: unknown = JSON.parse(output);
  if (!Array.isArray(result) || result.length !== 1 || result[0] === null) {
    throw new Error(`pack: expected one tarball for ${path}`);
  }
  const entry = result[0];
  if (typeof entry !== "object" || !("filename" in entry)) {
    throw new Error(`pack: missing filename for ${path}`);
  }
  const filename = entry.filename;
  if (typeof filename !== "string") throw new Error(`pack: invalid filename for ${path}`);
  return join(destination, filename);
}

/** Tarball entries, normalized to package-relative paths. */
function tarEntries(tarball: string): readonly string[] {
  const output = execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" });
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => (line.startsWith("package/") ? line.slice("package/".length) : line));
}

function mainEntry(packagePath: string): string {
  const manifest: unknown = JSON.parse(
    readFileSync(join(ROOT, packagePath, "package.json"), "utf8"),
  );
  if (manifest === null || typeof manifest !== "object" || !("main" in manifest)) {
    throw new Error(`pack: ${packagePath} has no main entry`);
  }
  const main = manifest.main;
  if (typeof main !== "string") throw new Error(`pack: ${packagePath} main is not a string`);
  return main.startsWith("./") ? main.slice(2) : main;
}

/** A package whose main entry is compiled into dist ships compiled output. */
function isCompiledPackage(packagePath: string): boolean {
  return mainEntry(packagePath).startsWith("dist/");
}

function walkFiles(dir: string): readonly string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...walkFiles(full));
    } else {
      found.push(full);
    }
  }
  return found;
}

describe("published tarballs carry no original source", () => {
  const tmp = mkdtempSync(join(tmpdir(), "sypi-published-tarball-"));
  mkdirSync(join(tmp, "cache"), { recursive: true });
  mkdirSync(join(tmp, "pack"), { recursive: true });
  const cache = join(tmp, "cache");
  const packDir = join(tmp, "pack");

  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it(
    "compiled packages ship no maps, no sources, and no inlined source maps",
    { timeout: 300_000 },
    () => {
      for (const { path: packagePath } of PUBLISHED_PACKAGES) {
        if (!isCompiledPackage(packagePath)) continue;
        const tarball = realPack(packagePath, cache, packDir);
        const entries = tarEntries(tarball);

        expect(
          entries.filter((entry) => entry.endsWith(".map")),
          `${packagePath} ships source maps`,
        ).toEqual([]);
        expect(
          entries.filter((entry) => entry.endsWith(".ts") && !entry.endsWith(".d.ts")),
          `${packagePath} ships non-declaration TypeScript`,
        ).toEqual([]);
        expect(
          entries.filter((entry) => entry.startsWith("src/")),
          `${packagePath} ships its src tree`,
        ).toEqual([]);
        // The pack must be the real package: its declared main rides inside.
        expect(entries, `${packagePath} tarball`).toContain(mainEntry(packagePath));

        const extract = join(tmp, "extract");
        mkdirSync(extract, { recursive: true });
        execFileSync("tar", ["-xzf", tarball, "-C", extract]);
        for (const file of walkFiles(extract)) {
          if (statSync(file).size > 4 * 1024 * 1024) continue;
          const name = file.slice(extract.length + 1);
          if (!/\.(?:js|cjs|mjs)$/u.test(name)) continue;
          const contents = readFileSync(file, "utf8");
          expect(
            contents.includes("sourceMappingURL=data:"),
            `${packagePath} embeds an inlined source map in ${name}`,
          ).toBe(false);
        }
      }
    },
  );

  it("every publishable package ships no .map files at all", { timeout: 300_000 }, () => {
    const packedByName = packedWorkspaces(cache);
    for (const { path: packagePath, name } of PUBLISHED_PACKAGES) {
      const files = packedByName.get(name);
      expect(files, `${packagePath} was not in the workspace pack`).toBeDefined();
      expect(
        (files ?? []).filter((file) => file.endsWith(".map")),
        `${packagePath} ships source maps`,
      ).toEqual([]);
    }
  });
});

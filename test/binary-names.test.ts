/**
 * Every binary this repository publishes carries this project's name, and the
 * published-packages spec says the same ones.
 *
 * The naming gate cannot carry this alone: it fails on a withheld name, and the
 * two ways a binary goes wrong are not withheld names. A bare word like
 * `server` collides with whatever else claims it, and the spec table sits under
 * a blanket carve-out that would swallow the fork source's own name. So this
 * asserts the positive - the names are ours - rather than the absence of theirs.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SPEC = "spec/packages.md";

/** This project's name, and the prefix every secondary binary namespaces under. */
const PRODUCT = "sypi";

function trackedManifests(): string[] {
  return execFileSync("git", ["ls-files", "-z", "*package.json"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 1 << 24,
  })
    .split("\0")
    .filter((f) => f.length > 0);
}

interface Declared {
  readonly file: string;
  readonly pkg: string;
  readonly binaries: readonly string[];
}

function declaredBinaries(): Declared[] {
  const out: Declared[] = [];
  for (const file of trackedManifests()) {
    if (!existsSync(join(ROOT, file))) continue;
    const parsed: unknown = JSON.parse(readFileSync(join(ROOT, file), "utf8"));
    if (typeof parsed !== "object" || parsed === null) continue;
    const record = parsed as Record<string, unknown>;
    const bin = record["bin"];
    if (typeof bin !== "object" || bin === null) continue;
    out.push({
      file,
      pkg: typeof record["name"] === "string" ? record["name"] : file,
      binaries: Object.keys(bin).toSorted(),
    });
  }
  return out.toSorted((a, b) => a.file.localeCompare(b.file));
}

/** `package -> binary` from the spec's published-set table; `-` means none. */
function specBinaries(): Map<string, string> {
  const rows = new Map<string, string>();
  for (const line of readFileSync(join(ROOT, SPEC), "utf8").split("\n")) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").map((c) => c.trim());
    const pkg = /^`(.+)`$/u.exec(cells[1] ?? "")?.[1];
    const binary = /^`(.+)`$/u.exec(cells.at(-2) ?? "")?.[1];
    if (pkg === undefined) continue;
    if (binary !== undefined) rows.set(pkg, binary);
  }
  return rows;
}

describe("published binary names", () => {
  it("names every binary after this product", () => {
    for (const { file, binaries } of declaredBinaries()) {
      for (const binary of binaries) {
        expect(
          binary === PRODUCT || binary.startsWith(`${PRODUCT}-`),
          `${file} declares "${binary}" - a binary is either "${PRODUCT}" or "${PRODUCT}-<something>", never a bare word another project could claim`,
        ).toBe(true);
      }
    }
  });

  it("finds a binary to check", () => {
    // A manifest edit that dropped every bin entry would pass the rule above
    // by having nothing to test.
    expect(declaredBinaries().flatMap((d) => d.binaries)).toContain(PRODUCT);
  });

  it("agrees with the published-packages spec", () => {
    const spec = specBinaries();
    for (const { pkg, binaries } of declaredBinaries()) {
      const recorded = spec.get(pkg);
      if (recorded === undefined) continue;
      expect(binaries, `${SPEC} records "${recorded}" for ${pkg}`).toEqual([recorded]);
    }
  });

  it("records a binary in the spec for every package that declares one", () => {
    const spec = specBinaries();
    const published = declaredBinaries().filter(({ pkg }) => pkg.startsWith("@"));
    for (const { pkg, file } of published) {
      expect(spec.has(pkg), `${file} declares a binary that ${SPEC} does not record`).toBe(true);
    }
  });
});

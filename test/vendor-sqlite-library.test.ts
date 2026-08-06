import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { readSqliteSource, verifySqliteArchive } from "../scripts/vendor-sqlite-library.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const directories: string[] = [];

function fixture(overrides: Record<string, unknown> = {}): { archive: string; manifest: string } {
  const directory = mkdtempSync(join(tmpdir(), "sypi-sqlite-vendor-"));
  directories.push(directory);
  const archive = join(directory, "sqlite-amalgamation-3510000.zip");
  const bytes = Buffer.from("local sqlite amalgamation fixture");
  writeFileSync(archive, bytes);
  const sqlite = {
    version: "3.51.0",
    url: "https://sqlite.org/2025/sqlite-amalgamation-3510000.zip",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    targets: { "darwin-arm64": "arm64", "darwin-x64": "x86_64" },
    ...overrides,
  };
  const manifest = join(directory, "manifest.json");
  writeFileSync(manifest, JSON.stringify({ libraries: { sqlite } }));
  return { archive, manifest };
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("SQLite vendor manifest", () => {
  it("verifies a fully local pinned archive fixture", () => {
    const local = fixture();
    expect(() =>
      verifySqliteArchive(readSqliteSource(local.manifest), local.archive),
    ).not.toThrow();
  });

  it("refuses changed archive bytes before compilation", () => {
    const local = fixture();
    writeFileSync(local.archive, "changed fixture");
    expect(() => verifySqliteArchive(readSqliteSource(local.manifest), local.archive)).toThrow(
      /does not match the pinned/u,
    );
  });

  // The archive path is a bare argument, so it is indistinguishable from a
  // build target until `--verify` has claimed it.
  it("reads --verify's archive path instead of treating it as a build target", () => {
    const directory = mkdtempSync(join(tmpdir(), "sypi-sqlite-verify-"));
    directories.push(directory);
    const archive = join(directory, "sqlite-amalgamation-3510000.zip");
    writeFileSync(archive, "not the pinned amalgamation");
    const result = spawnSync(
      process.execPath,
      [
        join(ROOT, "node_modules/.bin/tsx"),
        "scripts/vendor-sqlite-library.ts",
        "--verify",
        archive,
      ],
      { cwd: ROOT, encoding: "utf8" },
    );
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).not.toContain("unknown target");
    expect(`${result.stdout}${result.stderr}`).toContain("does not match the pinned");
  });

  it("refuses an unpinned or incompatible manifest fixture", () => {
    expect(() => readSqliteSource(fixture({ sha256: "" }).manifest)).toThrow(/64 lowercase hex/u);
    expect(() =>
      readSqliteSource(fixture({ targets: { "darwin-arm64": "arm64" } }).manifest),
    ).toThrow(/two supported macOS targets/u);
    expect(() => readSqliteSource(fixture({ version: "3.50.0" }).manifest)).toThrow(
      /version and HTTPS amalgamation URL do not agree/u,
    );
  });
});

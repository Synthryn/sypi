/**
 * Deterministic conformance record for the five standalone release binaries.
 * It contains only bytes-derived facts, so identical artifacts yield identical
 * manifest bytes on every builder.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const COMPILED_BINARY_TARGETS = [
  { name: "darwin-arm64", triple: "bun-darwin-arm64", format: "mach-o" },
  { name: "darwin-x64", triple: "bun-darwin-x64", format: "mach-o" },
  { name: "linux-x64", triple: "bun-linux-x64", format: "elf" },
  { name: "linux-arm64", triple: "bun-linux-arm64", format: "elf" },
  { name: "win32-x64", triple: "bun-windows-x64", format: "pe", extension: ".exe" },
] as const;

type CompiledBinaryTarget = (typeof COMPILED_BINARY_TARGETS)[number];

interface ManifestArtifact {
  readonly file: string;
  readonly target: CompiledBinaryTarget["name"];
  readonly triple: CompiledBinaryTarget["triple"];
  readonly format: CompiledBinaryTarget["format"];
  readonly bytes: number;
  readonly sha256: string;
}

export interface CompiledBinaryManifest {
  readonly schema: 1;
  readonly version: string;
  readonly artifacts: readonly ManifestArtifact[];
}

export const COMPILED_BINARY_MANIFEST_FILE = "compiled-binaries.manifest.json";

function artifactFile(target: CompiledBinaryTarget): string {
  return `sypi-${target.name}${"extension" in target ? target.extension : ""}`;
}

function formatOf(bytes: Buffer): CompiledBinaryTarget["format"] | undefined {
  if (bytes.subarray(0, 4).equals(Buffer.from([0xcf, 0xfa, 0xed, 0xfe]))) return "mach-o";
  if (bytes.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) return "elf";
  if (bytes.subarray(0, 2).equals(Buffer.from([0x4d, 0x5a]))) return "pe";
  return undefined;
}

function expectedFiles(): readonly string[] {
  return COMPILED_BINARY_TARGETS.map(artifactFile);
}

function releaseBinaryFiles(dist: string): readonly string[] {
  return readdirSync(dist)
    .filter((file) => {
      if (!/^sypi-(darwin|linux|win32)-/u.test(file)) return false;
      return statSync(join(dist, file)).isFile();
    })
    .toSorted();
}

export function createCompiledBinaryManifest(
  dist: string,
  version: string,
): CompiledBinaryManifest {
  const expected = expectedFiles();
  const actual = releaseBinaryFiles(dist);
  if (actual.join("\n") !== expected.toSorted().join("\n")) {
    throw new Error(
      `compiled binary set must be exactly ${expected.join(", ")}; found ${actual.join(", ") || "none"}`,
    );
  }

  return {
    schema: 1,
    version,
    artifacts: COMPILED_BINARY_TARGETS.map((target) => {
      const file = artifactFile(target);
      const path = join(dist, file);
      if (!existsSync(path)) throw new Error(`compiled binary missing: ${file}`);
      const bytes = readFileSync(path);
      const actualFormat = formatOf(bytes);
      if (actualFormat !== target.format) {
        throw new Error(`${file} must be ${target.format}, found ${actualFormat ?? "unknown"}`);
      }
      return {
        file,
        target: target.name,
        triple: target.triple,
        format: target.format,
        bytes: statSync(path).size,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
    }),
  };
}

export function renderCompiledBinaryManifest(manifest: CompiledBinaryManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function writeCompiledBinaryManifest(dist: string, version: string): string {
  const rendered = renderCompiledBinaryManifest(createCompiledBinaryManifest(dist, version));
  writeFileSync(join(dist, COMPILED_BINARY_MANIFEST_FILE), rendered);
  return rendered;
}

export function assertCompiledBinaryManifest(dist: string, version: string): void {
  const manifestPath = join(dist, COMPILED_BINARY_MANIFEST_FILE);
  if (!existsSync(manifestPath))
    throw new Error(`compiled binary manifest missing: ${manifestPath}`);
  const expected = renderCompiledBinaryManifest(createCompiledBinaryManifest(dist, version));
  const actual = readFileSync(manifestPath, "utf8");
  if (actual !== expected)
    throw new Error(`compiled binary manifest does not match artifacts: ${manifestPath}`);
}

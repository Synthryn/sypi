import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertCompiledBinaryManifest,
  COMPILED_BINARY_MANIFEST_FILE,
  COMPILED_BINARY_TARGETS,
  createCompiledBinaryManifest,
  renderCompiledBinaryManifest,
  writeCompiledBinaryManifest,
} from "../tooling/release/compiled-binary-manifest.ts";

const paths: string[] = [];

function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "sypi-compiled-manifest-"));
  paths.push(dir);
  for (const [index, target] of COMPILED_BINARY_TARGETS.entries()) {
    const prefix =
      target.format === "mach-o"
        ? [0xcf, 0xfa, 0xed, 0xfe]
        : target.format === "elf"
          ? [0x7f, 0x45, 0x4c, 0x46]
          : [0x4d, 0x5a];
    const suffix = target.name === "win32-x64" ? ".exe" : "";
    writeFileSync(join(dir, `sypi-${target.name}${suffix}`), Buffer.from([...prefix, index]));
  }
  return dir;
}

afterEach(() => {
  for (const path of paths.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("compiled binary manifest", () => {
  it("records exact five-target local fixture in stable order", () => {
    const dist = fixture();
    const manifest = createCompiledBinaryManifest(dist, "0.2.0");
    expect(manifest.artifacts.map((artifact) => artifact.file)).toEqual([
      "sypi-darwin-arm64",
      "sypi-darwin-x64",
      "sypi-linux-x64",
      "sypi-linux-arm64",
      "sypi-win32-x64.exe",
    ]);
    expect(manifest.artifacts[0]?.sha256).toBe(
      createHash("sha256")
        .update(Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0]))
        .digest("hex"),
    );
    expect(renderCompiledBinaryManifest(manifest)).toBe(renderCompiledBinaryManifest(manifest));
  });

  it("writes and verifies byte-derived manifest", () => {
    const dist = fixture();
    writeCompiledBinaryManifest(dist, "0.2.0");
    assertCompiledBinaryManifest(dist, "0.2.0");
    writeFileSync(join(dist, "sypi-linux-x64"), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 9]));
    expect(() => assertCompiledBinaryManifest(dist, "0.2.0")).toThrow(/does not match artifacts/u);
  });

  it("refuses incomplete, extra, or wrong-format fixture artifacts", () => {
    const dist = fixture();
    rmSync(join(dist, "sypi-linux-arm64"));
    expect(() => createCompiledBinaryManifest(dist, "0.2.0")).toThrow(/must be exactly/u);

    const complete = fixture();
    writeFileSync(join(complete, "sypi-linux-riscv64"), "extra");
    expect(() => createCompiledBinaryManifest(complete, "0.2.0")).toThrow(/must be exactly/u);

    const malformed = fixture();
    writeFileSync(join(malformed, "sypi-darwin-arm64"), Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
    expect(() => createCompiledBinaryManifest(malformed, "0.2.0")).toThrow(/must be mach-o/u);
  });

  it("does not mistake a release-shaped directory for an artifact", () => {
    const dist = fixture();
    rmSync(join(dist, "sypi-linux-arm64"));
    mkdirSync(join(dist, "sypi-linux-arm64"));

    expect(() => createCompiledBinaryManifest(dist, "0.2.0")).toThrow(
      /compiled binary set must be exactly/u,
    );
  });

  it("requires generated manifest during conformance check", () => {
    const dist = fixture();
    expect(() => assertCompiledBinaryManifest(dist, "0.2.0")).toThrow(
      COMPILED_BINARY_MANIFEST_FILE,
    );
  });
});

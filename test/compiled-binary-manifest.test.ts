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

function fixtureBytes(target: (typeof COMPILED_BINARY_TARGETS)[number], index: number): Buffer {
  if (target.format === "mach-o") {
    const bytes = Buffer.alloc(9);
    Buffer.from([0xcf, 0xfa, 0xed, 0xfe]).copy(bytes);
    bytes.writeUInt32LE(target.architecture === "arm64" ? 0x0100000c : 0x01000007, 4);
    bytes[8] = index;
    return bytes;
  }
  if (target.format === "elf") {
    const bytes = Buffer.alloc(21);
    Buffer.from([0x7f, 0x45, 0x4c, 0x46]).copy(bytes);
    bytes[4] = 2;
    bytes[5] = 1;
    bytes.writeUInt16LE(target.architecture === "arm64" ? 183 : 62, 18);
    bytes[20] = index;
    return bytes;
  }
  const bytes = Buffer.alloc(0x87);
  Buffer.from([0x4d, 0x5a]).copy(bytes);
  bytes.writeUInt32LE(0x80, 0x3c);
  Buffer.from("PE\0\0").copy(bytes, 0x80);
  bytes.writeUInt16LE(0x8664, 0x84);
  bytes[0x86] = index;
  return bytes;
}

function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "sypi-compiled-manifest-"));
  paths.push(dir);
  for (const [index, target] of COMPILED_BINARY_TARGETS.entries()) {
    const suffix = target.name === "win32-x64" ? ".exe" : "";
    writeFileSync(join(dir, `sypi-${target.name}${suffix}`), fixtureBytes(target, index));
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
      createHash("sha256").update(fixtureBytes(COMPILED_BINARY_TARGETS[0], 0)).digest("hex"),
    );
    const rendered = renderCompiledBinaryManifest(manifest);
    expect(JSON.parse(rendered)).toEqual(manifest); // render is lossless JSON
    expect(rendered.endsWith("\n")).toBe(true);
  });

  it("writes and verifies byte-derived manifest", () => {
    const dist = fixture();
    writeCompiledBinaryManifest(dist, "0.2.0");
    assertCompiledBinaryManifest(dist, "0.2.0");
    writeFileSync(join(dist, "sypi-linux-x64"), fixtureBytes(COMPILED_BINARY_TARGETS[2], 9));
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

  it("rejects an artifact whose executable architecture contradicts its target", () => {
    const dist = fixture();
    const arm64 = fixtureBytes(COMPILED_BINARY_TARGETS[3], 9);
    writeFileSync(join(dist, "sypi-linux-x64"), arm64);

    expect(() => createCompiledBinaryManifest(dist, "0.2.0")).toThrow(/must target x64/u);
  });

  it("requires generated manifest during conformance check", () => {
    const dist = fixture();
    expect(() => assertCompiledBinaryManifest(dist, "0.2.0")).toThrow(
      COMPILED_BINARY_MANIFEST_FILE,
    );
  });
});

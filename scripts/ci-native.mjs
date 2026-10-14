#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function verifyElf(bytes) {
  if (
    bytes.length < 64 ||
    bytes.subarray(0, 4).toString("hex") !== "7f454c46" ||
    bytes[4] !== 2 ||
    bytes[5] !== 1 ||
    bytes.readUInt16LE(18) !== 62 ||
    bytes.readUInt16LE(16) !== 3
  ) {
    throw new Error("SDK native artifact must be ELF64 little-endian x86_64 shared object");
  }
}

export async function qualifyNative() {
  if (
    process.platform !== "linux" ||
    process.arch !== "x64" ||
    !process.report.getReport().header.glibcVersionRuntime
  ) {
    throw new Error("Linux x86_64/glibc required");
  }
  const { resolveNativeArtifactPath, loadNativeBinding } = await import("@sytui/host-node");
  verifyElf(readFileSync(resolveNativeArtifactPath()));
  // Public loader validates the package manifest, provenance attestation and runtime ABI.
  loadNativeBinding();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await qualifyNative();
}

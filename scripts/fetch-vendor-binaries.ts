/**
 * Fetch the pinned search binaries into the vendor tree, once, at build time.
 *
 * The shipped product never downloads a binary: the compiled release carries
 * them, a checkout carries whatever this script placed, and anything else
 * falls back to the in-process search. That property only holds if acquisition
 * happens here, against the versions and digests recorded in the manifest — a
 * mismatch is a hard failure, not a warning.
 *
 * The manifest pins the digest of the published archive, which says nothing
 * about a binary already sitting in the vendor tree, so each fetch leaves a
 * receipt naming the pin it satisfied and the digest of the file it wrote.
 * A present binary is kept only when that receipt still matches the pin and
 * the bytes on disk; anything else — a corrupt file, a hand-placed one, or one
 * left behind by an earlier pinned version — is re-fetched and re-verified.
 *
 * `--all` fetches every target a release needs; the default is this host.
 *
 * External tools: `tar` (`.tar.gz`) and `unzip` (`.zip`) unpack the archives;
 * both ship with macOS and are standard on Linux. The manifest sha256 pin is
 * fail-closed and load-bearing: a digest mismatch aborts the fetch, because an
 * unverified binary must never ride into the product.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { arch, platform, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VENDOR = join(ROOT, "packages", "coding-agent", "vendor");
const MANIFEST = join(VENDOR, "manifest.json");
const DOWNLOAD_TIMEOUT_MS = 180_000;

interface ToolSource {
  readonly repo: string;
  readonly binary: string;
  readonly tagPrefix: string;
}

export interface PinnedAsset {
  readonly version: string;
  readonly asset: string;
  readonly sha256: string;
}

interface Manifest {
  readonly tools: Record<string, ToolSource>;
  readonly targets: Record<string, Record<string, PinnedAsset>>;
}

function readManifest(): Manifest {
  const parsed = JSON.parse(readFileSync(MANIFEST, "utf-8")) as Manifest;
  if (!parsed.tools || !parsed.targets) throw new Error(`${MANIFEST} is missing tools or targets`);
  return parsed;
}

function hostTarget(): string {
  return `${platform()}-${arch()}`;
}

function binaryFileName(binary: string, target: string): string {
  return target.startsWith("win32-") ? `${binary}.exe` : binary;
}

async function download(url: string, destination: string): Promise<void> {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url} responded ${response.status}`);
  writeFileSync(destination, Buffer.from(await response.arrayBuffer()));
}

function digestOf(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Written beside the binaries; the vendor bin tree is a build artifact, not source. */
const RECEIPT_FILE = ".fetch-receipt.json";

export interface VendorReceipt {
  readonly version: string;
  readonly asset: string;
  readonly assetSha256: string;
  readonly binarySha256: string;
}

function isReceipt(value: unknown): value is VendorReceipt {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record["version"] === "string" &&
    typeof record["asset"] === "string" &&
    typeof record["assetSha256"] === "string" &&
    typeof record["binarySha256"] === "string"
  );
}

function readReceipts(directory: string): Record<string, VendorReceipt> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(directory, RECEIPT_FILE), "utf-8"));
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  const out: Record<string, VendorReceipt> = {};
  for (const [name, entry] of Object.entries(parsed as Record<string, unknown>)) {
    if (isReceipt(entry)) out[name] = entry;
  }
  return out;
}

function writeReceipt(directory: string, fileName: string, entry: VendorReceipt): void {
  const receipts = { ...readReceipts(directory), [fileName]: entry };
  const ordered: Record<string, VendorReceipt> = {};
  for (const name of Object.keys(receipts).toSorted()) {
    const value = receipts[name];
    if (value !== undefined) ordered[name] = value;
  }
  writeFileSync(join(directory, RECEIPT_FILE), `${JSON.stringify(ordered, null, 2)}\n`);
}

/**
 * Whether the file already on disk is the one this pin describes. Absent,
 * unrecorded, superseded, and tampered all answer false — the caller then
 * fetches, so an unverifiable binary is replaced rather than trusted.
 */
export function satisfiesPin(
  receipt: VendorReceipt | undefined,
  pinned: PinnedAsset,
  binaryDigest: string | undefined,
): boolean {
  if (receipt === undefined || binaryDigest === undefined) return false;
  return (
    receipt.version === pinned.version &&
    receipt.asset === pinned.asset &&
    receipt.assetSha256 === pinned.sha256 &&
    receipt.binarySha256 === binaryDigest
  );
}

/**
 * Unpack into `into`. bsdtar reads both formats and ships on macOS and Windows;
 * GNU tar does not read zip, so unzip covers the Linux case.
 */
function unpack(archive: string, into: string): void {
  if (archive.endsWith(".tar.gz")) {
    execFileSync("tar", ["xzf", archive, "-C", into], { stdio: "pipe" });
    return;
  }
  try {
    execFileSync("tar", ["xf", archive, "-C", into], { stdio: "pipe" });
  } catch {
    execFileSync("unzip", ["-q", archive, "-d", into], { stdio: "pipe" });
  }
}

/** Depth-first search for the extracted binary; layouts differ between releases. */
function locate(directory: string, fileName: string): string | undefined {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const candidate = join(directory, entry.name);
    if (entry.isDirectory()) {
      const found = locate(candidate, fileName);
      if (found !== undefined) return found;
    } else if (entry.name === fileName) {
      return candidate;
    }
  }
  return undefined;
}

async function fetchOne(
  target: string,
  toolName: string,
  source: ToolSource,
  pinned: PinnedAsset,
  force: boolean,
): Promise<void> {
  const outputDir = join(VENDOR, "bin", target);
  const fileName = binaryFileName(source.binary, target);
  const output = join(outputDir, fileName);
  const present = existsSync(output);
  if (
    present &&
    !force &&
    satisfiesPin(readReceipts(outputDir)[fileName], pinned, digestOf(output))
  ) {
    console.log(`vendor: ${target}/${fileName} present at the pinned ${pinned.version}`);
    return;
  }
  if (present && !force) {
    console.log(`vendor: ${target}/${fileName} does not match the pinned ${pinned.version}`);
  }

  const url = `https://github.com/${source.repo}/releases/download/${source.tagPrefix}${pinned.version}/${pinned.asset}`;
  const work = mkdtempSync(join(tmpdir(), `vendor-${toolName}-`));
  try {
    const archive = join(work, pinned.asset);
    console.log(`vendor: downloading ${target}/${fileName} ${pinned.version}`);
    await download(url, archive);

    const digest = digestOf(archive);
    if (digest !== pinned.sha256) {
      throw new Error(
        `${pinned.asset} digest ${digest} does not match the pinned ${pinned.sha256}`,
      );
    }

    unpack(archive, work);
    const extracted = locate(work, fileName);
    if (extracted === undefined) throw new Error(`${pinned.asset} contains no ${fileName}`);

    mkdirSync(outputDir, { recursive: true });
    // Rename within the work directory first, so a partially written file is
    // never visible under the vendor path a build reads.
    const staged = join(work, `staged-${fileName}`);
    renameSync(extracted, staged);
    if (!target.startsWith("win32-")) chmodSync(staged, 0o755);
    renameSync(staged, output);
    writeReceipt(outputDir, fileName, {
      version: pinned.version,
      asset: pinned.asset,
      assetSha256: pinned.sha256,
      binarySha256: digestOf(output),
    });
    console.log(`vendor: wrote ${target}/${fileName}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const force = argv.includes("--force");
  const all = argv.includes("--all");
  const named = argv.filter((value) => !value.startsWith("--"));

  const manifest = readManifest();
  const known = Object.keys(manifest.targets);
  const targets = all ? known : named.length > 0 ? named : [hostTarget()];

  const unknown = targets.filter((target) => !known.includes(target));
  if (unknown.length > 0) {
    throw new Error(
      `unknown target(s) ${unknown.join(", ")} - known targets are ${known.join(", ")}`,
    );
  }

  for (const target of targets) {
    const pinnedTools = manifest.targets[target];
    if (pinnedTools === undefined) continue;
    for (const [toolName, pinned] of Object.entries(pinnedTools)) {
      const source = manifest.tools[toolName];
      if (source === undefined)
        throw new Error(`${MANIFEST}: target ${target} names unknown tool ${toolName}`);
      await fetchOne(target, toolName, source, pinned, force);
    }
  }
}

// Import-safe for the test that asserts the pin check; the build still runs
// this file directly.
if (import.meta.main) await main();

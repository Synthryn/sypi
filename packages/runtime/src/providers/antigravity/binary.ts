import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { isRecord } from "../../../../protocol/src/value-guards.ts";

const run = promisify(execFile);

export const REGISTRY_URL = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const AGENT_ID = "antigravity-acp";
/** The registry names Google's download host; any other archive address is refused. */
const ARCHIVE_HOST = "dl.google.com";
const MAX_ARCHIVE_BYTES = 2 * 1024 ** 3;
/** Releases run to hundreds of MB, so only silence aborts a download; a total deadline would exclude slow links. */
const STALL_MS = 60_000;
const RECORD = "install.json";

/** Everything a person is told before the binary is downloaded; the approval binds to `version` and `sha256`. */
export interface BinaryDisclosure {
  readonly version: string;
  readonly platform: string;
  readonly sourceUrl: string;
  readonly registryUrl: string;
  readonly sizeBytes: number | null;
  readonly sha256: string;
  readonly verification: string;
  readonly location: string;
  readonly license: string;
  readonly runs: string;
  readonly executes: string;
}

export type BinaryStatus =
  | { readonly state: "missing" }
  | { readonly state: "installed"; readonly version: string; readonly path: string };

export interface BinaryApproval {
  readonly version: string;
  readonly sha256: string;
}

/** The official binary is not installed, or the platform has no release. */
export class BinaryMissingError extends Error {
  constructor(
    message = "Antigravity's official agent is not installed. Approve its install from the Antigravity sign-in to continue.",
  ) {
    super(message);
    this.name = "BinaryMissingError";
  }
}

/** An install was asked for without the person's approval of the exact release shown to them. */
export class BinaryApprovalError extends Error {
  readonly disclosure: BinaryDisclosure;
  constructor(message: string, disclosure: BinaryDisclosure) {
    super(message);
    this.name = "BinaryApprovalError";
    this.disclosure = disclosure;
  }
}

interface Release {
  readonly version: string;
  readonly platform: string;
  readonly archive: string;
  readonly cmd: string;
  readonly args: readonly string[];
  readonly sha256: string;
  readonly license: string;
}

interface InstallRecord {
  readonly version: string;
  readonly cmd: string;
  readonly args: readonly string[];
  readonly sha256: string;
  readonly sourceUrl: string;
}

export interface BinaryDeps {
  readonly fetcher: typeof fetch;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  /** Unpacks a zip archive; the default uses the operating system's own tool. */
  readonly extract?: (archive: string, into: string) => Promise<void>;
}

/** The registry's platform key. */
export function platformKey(platform: NodeJS.Platform, arch: string): string {
  const os = platform === "win32" ? "windows" : platform;
  return `${os}-${arch === "arm64" ? "aarch64" : arch === "x64" ? "x86_64" : arch}`;
}

/** A registry version names a folder, so it must be a plain name: no `.`, `..` or separators. */
function isSafeVersion(version: string): boolean {
  return /^[0-9A-Za-z][\w.-]{0,63}$/u.test(version) && !version.includes("..");
}

/** The folder of one release; refuses a version that would resolve outside `directory`. */
function releaseDir(directory: string, version: string): string {
  const base = resolve(directory);
  const target = resolve(base, version);
  if (!isSafeVersion(version) || !target.startsWith(base + sep))
    throw new Error("the release version does not name a folder inside the install directory");
  return target;
}

async function release(deps: BinaryDeps): Promise<Release> {
  const platform = platformKey(deps.platform ?? process.platform, deps.arch ?? process.arch);
  const response = await deps.fetcher(REGISTRY_URL, { redirect: "error" });
  if (!response.ok) throw new Error(`the ACP Registry answered ${response.status}`);
  const registry: unknown = await response.json();
  const agents = isRecord(registry) && Array.isArray(registry["agents"]) ? registry["agents"] : [];
  const agent = agents.find((item) => isRecord(item) && item["id"] === AGENT_ID);
  if (!isRecord(agent)) throw new Error("the ACP Registry does not list Antigravity");
  const distribution = isRecord(agent["distribution"]) ? agent["distribution"] : {};
  const binaries = isRecord(distribution["binary"]) ? distribution["binary"] : {};
  const entry = binaries[platform];
  if (!isRecord(entry))
    throw new BinaryMissingError(`Google publishes no Antigravity agent for ${platform}`);
  const { archive, cmd, sha256 } = entry;
  const args = Array.isArray(entry["args"]) ? entry["args"] : [];
  if (
    typeof agent["version"] !== "string" ||
    typeof archive !== "string" ||
    typeof cmd !== "string" ||
    typeof sha256 !== "string" ||
    !/^[0-9a-f]{64}$/u.test(sha256) ||
    !isSafeVersion(agent["version"]) ||
    !args.every((arg) => typeof arg === "string") ||
    new URL(archive).protocol !== "https:" ||
    new URL(archive).hostname !== ARCHIVE_HOST
  )
    throw new Error("the ACP Registry entry for Antigravity is not usable");
  return {
    version: agent["version"],
    platform,
    archive,
    cmd,
    args,
    sha256,
    license:
      typeof agent["license_url"] === "string"
        ? `proprietary, ${agent["license_url"]}`
        : "proprietary",
  };
}

/** What would be downloaded and run, read from the registry; nothing is downloaded. */
export async function disclose(directory: string, deps: BinaryDeps): Promise<BinaryDisclosure> {
  const found = await release(deps);
  let sizeBytes: number | null = null;
  try {
    const head = await deps.fetcher(found.archive, { method: "HEAD", redirect: "error" });
    const length = Number(head.headers.get("content-length"));
    if (head.ok && Number.isSafeInteger(length) && length > 0) sizeBytes = length;
  } catch {
    // The size is a courtesy; an unreachable host shows up when the download itself starts.
  }
  return {
    version: found.version,
    platform: found.platform,
    sourceUrl: found.archive,
    registryUrl: REGISTRY_URL,
    sizeBytes,
    sha256: found.sha256,
    verification:
      "SHA-256 of the archive as published in the ACP Registry, checked before anything is unpacked; the archive carries no signature SyPi can check",
    location: releaseDir(directory, found.version),
    license: found.license,
    runs: `${found.cmd} ${found.args.join(" ")}`.trim(),
    executes:
      "The binary is Google's own agent. It edits files and runs commands itself in your working directory. SyPi decides only what the agent asks it; actions the agent does not ask about are shown after the fact. It signs you in to Google by itself; SyPi never sees the Google credentials.",
  };
}

async function readRecord(directory: string): Promise<InstallRecord | undefined> {
  try {
    const value: unknown = JSON.parse(await readFile(join(directory, RECORD), "utf8"));
    return isRecord(value) &&
      typeof value["version"] === "string" &&
      typeof value["cmd"] === "string" &&
      typeof value["sha256"] === "string" &&
      typeof value["sourceUrl"] === "string" &&
      Array.isArray(value["args"]) &&
      value["args"].every((arg) => typeof arg === "string")
      ? (value as unknown as InstallRecord)
      : undefined;
  } catch {
    return undefined;
  }
}

function binaryPath(directory: string, record: InstallRecord): string {
  const root = releaseDir(directory, record.version);
  const path = resolve(root, record.cmd);
  if (!path.startsWith(root + sep)) throw new Error("the installed agent path escapes its folder");
  return path;
}

export async function status(directory: string): Promise<BinaryStatus> {
  const record = await readRecord(directory);
  if (!record) return { state: "missing" };
  const path = binaryPath(directory, record);
  try {
    await stat(path);
  } catch {
    return { state: "missing" };
  }
  return { state: "installed", version: record.version, path };
}

/** The command that starts the installed agent; refuses with an install offer when there is none. */
export async function launchOf(
  directory: string,
): Promise<{ command: string; args: readonly string[] }> {
  const record = await readRecord(directory);
  const found = await status(directory);
  if (!record || found.state !== "installed") throw new BinaryMissingError();
  return { command: found.path, args: record.args };
}

async function download(
  url: string,
  sha256: string,
  to: string,
  fetcher: typeof fetch,
): Promise<void> {
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), STALL_MS);
  const hash = createHash("sha256");
  const file = createWriteStream(to, { mode: 0o600 });
  try {
    const response = await fetcher(url, { redirect: "manual", signal: controller.signal });
    if (!response.ok || !response.body) throw new Error(`the download answered ${response.status}`);
    let total = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), STALL_MS);
      total += chunk.byteLength;
      if (total > MAX_ARCHIVE_BYTES) throw new Error("the archive is larger than any release");
      hash.update(chunk);
      if (!file.write(chunk)) await new Promise((done) => file.once("drain", done));
    }
    await new Promise<void>((done, fail) => {
      file.end((error?: Error | null) => {
        if (error) fail(error);
        else done();
      });
    });
    if (hash.digest("hex") !== sha256)
      throw new Error(
        "the downloaded archive does not match its published SHA-256; nothing was installed",
      );
  } finally {
    clearTimeout(timer);
    file.destroy();
  }
}

async function unzip(archive: string, into: string): Promise<void> {
  if (process.platform === "win32") await run("tar", ["-xf", archive, "-C", into]);
  else await run("unzip", ["-q", "-o", archive, "-d", into]);
}

/**
 * Installs the release the person approved. The approval names a version and checksum; if the registry
 * lists something else by now, nothing is downloaded and the new disclosure is returned for approval.
 */
export async function install(
  directory: string,
  approval: BinaryApproval | undefined,
  deps: BinaryDeps,
): Promise<BinaryStatus> {
  const found = await release(deps);
  if (
    approval === undefined ||
    approval.version !== found.version ||
    approval.sha256 !== found.sha256
  )
    throw new BinaryApprovalError(
      approval === undefined
        ? "Installing Antigravity's agent needs your approval"
        : "The published release changed since you were shown it; review it again",
      await disclose(directory, deps),
    );
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const work = join(directory, `.partial-${process.pid}-${Date.now()}`);
  await mkdir(work, { mode: 0o700 });
  try {
    const archive = join(work, "release.zip");
    await download(found.archive, found.sha256, archive, deps.fetcher);
    const unpacked = join(work, "files");
    await mkdir(unpacked, { mode: 0o700 });
    await (deps.extract ?? unzip)(archive, unpacked);
    const record: InstallRecord = {
      version: found.version,
      cmd: found.cmd,
      args: found.args,
      sha256: found.sha256,
      sourceUrl: found.archive,
    };
    const entry = resolve(unpacked, found.cmd);
    if (!entry.startsWith(unpacked + sep))
      throw new Error("the archive names a file outside itself");
    await stat(entry);
    await chmod(entry, 0o755);
    const target = releaseDir(directory, found.version);
    await rm(target, { recursive: true, force: true });
    await rename(unpacked, target);
    await writeFile(join(directory, RECORD), JSON.stringify(record), { mode: 0o600 });
    // Older releases go only once the new one is in place.
    for (const name of await readdir(directory))
      if (name !== found.version && name !== RECORD && !name.startsWith(".partial-"))
        await rm(join(directory, name), { recursive: true, force: true }).catch(() => undefined);
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
  return status(directory);
}

/** Deletes the managed binary and its install record; the account stays until it is signed out. */
export async function remove(directory: string): Promise<void> {
  await rm(directory, { recursive: true, force: true });
}

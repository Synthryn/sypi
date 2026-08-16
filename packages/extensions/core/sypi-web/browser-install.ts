import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, open, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { getAgentDir } from "@synthryn/sypi-coding-agent/extension-api";

import {
  artifactFor,
  browserRuntimeDefinition,
  detectSystemRuntime,
  runtimePlatform,
  type BrowserArtifact,
  type BrowserRuntimeDefinition,
  type BrowserRuntimeId,
  type RuntimePlatform,
} from "./browser-catalog.ts";

const READY_REVISION = 1;
const REDIRECT_LIMIT = 5;
const EXTRACT_OUTPUT_LIMIT = 1024 * 1024;
const EXTRACT_KILL_GRACE_MS = 2_000;
const DOWNLOAD_PROGRESS_STEP = 1024 * 1024;

export type RuntimeState =
  | "ready"
  | "not-installed"
  | "not-found"
  | "external-missing"
  | "unsupported"
  | "blocked";

export interface BrowserRuntimeStatus {
  readonly definition: BrowserRuntimeDefinition;
  readonly state: RuntimeState;
  readonly executable?: string;
  readonly artifact?: BrowserArtifact;
  readonly detail?: string;
}

export type BrowserInstallStage = "download" | "verify" | "extract" | "ready";

export interface BrowserInstallProgress {
  readonly stage: BrowserInstallStage;
  readonly receivedBytes: number;
  readonly totalBytes: number;
}

export interface BrowserInstallResult {
  readonly id: BrowserRuntimeId;
  readonly version: string;
  readonly executable: string;
}

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;
type DownloadPinned = (
  artifact: BrowserArtifact,
  destination: string,
  options: DownloadOptions,
) => Promise<void>;
type ExtractPinned = (
  artifact: BrowserArtifact,
  archivePath: string,
  destination: string,
  platform: RuntimePlatform,
  signal: AbortSignal | undefined,
) => Promise<void>;

interface ReadyRecord {
  readonly revision: number;
  readonly id: string;
  readonly version: string;
  readonly platform: string;
  readonly sha256: string;
  readonly executable: string;
}

export interface DownloadOptions {
  readonly fetch?: FetchLike;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: BrowserInstallProgress) => void;
}

export interface BrowserRuntimeManagerOptions {
  readonly root?: string;
  readonly platform?: RuntimePlatform;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly download?: DownloadPinned;
  readonly extract?: ExtractPinned;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function abortError(signal: AbortSignal | undefined): Error {
  return signal?.reason instanceof Error ? signal.reason : new Error("browser install cancelled");
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw abortError(signal);
}

function allowedDownloadUrl(initial: URL, candidate: URL): boolean {
  if (
    candidate.protocol !== "https:" ||
    candidate.username !== "" ||
    candidate.password !== "" ||
    (candidate.port !== "" && candidate.port !== "443")
  ) {
    return false;
  }
  if (initial.hostname === "storage.googleapis.com") {
    return candidate.hostname === "storage.googleapis.com";
  }
  if (initial.hostname !== "github.com") return candidate.hostname === initial.hostname;
  return (
    candidate.hostname === "github.com" ||
    candidate.hostname === "release-assets.githubusercontent.com" ||
    candidate.hostname.endsWith(".githubusercontent.com")
  );
}

async function pinnedResponse(
  artifact: BrowserArtifact,
  fetchImpl: FetchLike,
  signal: AbortSignal | undefined,
): Promise<Response> {
  const initial = new URL(artifact.url);
  if (
    initial.protocol !== "https:" ||
    initial.username !== "" ||
    initial.password !== "" ||
    (initial.port !== "" && initial.port !== "443")
  ) {
    throw new Error("browser download source must be credential-free HTTPS");
  }
  let current = initial;
  for (let redirects = 0; redirects <= REDIRECT_LIMIT; redirects += 1) {
    throwIfAborted(signal);
    const response = await fetchImpl(current, {
      redirect: "manual",
      ...(signal === undefined ? {} : { signal }),
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) {
      if (response.status !== 200) {
        throw new Error(`browser download failed with HTTP ${response.status}`);
      }
      return response;
    }
    const location = response.headers.get("location");
    if (location === null) throw new Error("browser download redirect has no location");
    const next = new URL(location, current);
    if (response.body !== null) await response.body.cancel();
    if (!allowedDownloadUrl(initial, next)) {
      throw new Error(`browser download refused redirect to ${next.hostname}`);
    }
    current = next;
  }
  throw new Error(`browser download exceeded ${REDIRECT_LIMIT} redirects`);
}

/** Stream a fixed artifact to disk while enforcing its declared size and SHA-256. */
export async function downloadPinnedArtifact(
  artifact: BrowserArtifact,
  destination: string,
  options: DownloadOptions = {},
): Promise<void> {
  const fetchImpl = options.fetch ?? fetch;
  const response = await pinnedResponse(artifact, fetchImpl, options.signal);
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null && Number(declaredLength) !== artifact.downloadBytes) {
    throw new Error(
      `browser download size changed: expected ${artifact.downloadBytes}, got ${declaredLength}`,
    );
  }
  if (response.body === null) throw new Error("browser download returned no body");

  const file = await open(destination, "wx", 0o600);
  const hash = createHash("sha256");
  const reader = response.body.getReader();
  let received = 0;
  let lastReported = 0;
  let completed = false;
  try {
    while (true) {
      throwIfAborted(options.signal);
      const chunk = await reader.read();
      if (chunk.done) break;
      received += chunk.value.byteLength;
      if (received > artifact.downloadBytes) {
        throw new Error(`browser download exceeded ${artifact.downloadBytes} bytes`);
      }
      hash.update(chunk.value);
      let offset = 0;
      while (offset < chunk.value.byteLength) {
        const { bytesWritten } = await file.write(
          chunk.value,
          offset,
          chunk.value.byteLength - offset,
        );
        if (bytesWritten < 1) throw new Error("browser download could not write the artifact");
        offset += bytesWritten;
      }
      if (
        received === artifact.downloadBytes ||
        received - lastReported >= DOWNLOAD_PROGRESS_STEP
      ) {
        lastReported = received;
        options.onProgress?.({
          stage: "download",
          receivedBytes: received,
          totalBytes: artifact.downloadBytes,
        });
      }
    }
    options.onProgress?.({
      stage: "verify",
      receivedBytes: received,
      totalBytes: artifact.downloadBytes,
    });
    if (received !== artifact.downloadBytes) {
      throw new Error(`browser download was ${received} bytes; expected ${artifact.downloadBytes}`);
    }
    const digest = hash.digest("hex");
    if (digest !== artifact.sha256) {
      throw new Error(
        `browser download SHA-256 mismatch: expected ${artifact.sha256}, got ${digest}`,
      );
    }
    completed = true;
  } catch (error) {
    try {
      await reader.cancel(error);
    } catch (cancelError) {
      throw new Error(
        `browser download failed: ${errorText(error)}; cancellation also failed: ${errorText(cancelError)}`,
        { cause: cancelError },
      );
    }
    throw error;
  } finally {
    await file.close();
    reader.releaseLock();
    if (!completed) await rm(destination, { force: true });
  }
}

function runCommand(
  command: string,
  args: readonly string[],
  signal: AbortSignal | undefined,
): Promise<void> {
  return new Promise((resolve, reject) => {
    throwIfAborted(signal);
    const child = spawn(command, [...args], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let settled = false;
    let requestedFailure: Error | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      if (killTimer !== undefined) clearTimeout(killTimer);
      signal?.removeEventListener("abort", onAbort);
      if (error === undefined) resolve();
      else reject(error);
    };
    const append = (chunk: Buffer): void => {
      if (output.length >= EXTRACT_OUTPUT_LIMIT) return;
      output += chunk.toString("utf8", 0, EXTRACT_OUTPUT_LIMIT - output.length);
    };
    const onAbort = (): void => {
      if (requestedFailure !== undefined || settled) return;
      requestedFailure = abortError(signal);
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), EXTRACT_KILL_GRACE_MS);
      killTimer.unref?.();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.once("error", (error) => {
      finish(
        requestedFailure ??
          new Error(
            `browser extractor ${command} could not start: ${error.message}; install the system archive extractor and retry`,
          ),
      );
    });
    child.once("close", (code) => {
      if (settled) return;
      if (requestedFailure !== undefined) {
        finish(requestedFailure);
        return;
      }
      if (code === 0) finish();
      else {
        finish(
          new Error(
            `browser extractor ${command} exited ${code ?? "without a status"}${output.trim() === "" ? "" : `: ${output.trim()}`}`,
          ),
        );
      }
    });
  });
}

async function extractPinnedArtifact(
  artifact: BrowserArtifact,
  archivePath: string,
  destination: string,
  platform: RuntimePlatform,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (artifact.archive === "raw") return;
  if (artifact.archive === "zip") {
    if (platform === "win32-x64") {
      await runCommand("tar.exe", ["-xf", archivePath, "-C", destination], signal);
    } else {
      await runCommand("unzip", ["-q", archivePath, "-d", destination], signal);
    }
    return;
  }
  await runCommand("tar", ["-xzf", archivePath, "-C", destination], signal);
}

function readyRecord(value: unknown): ReadyRecord | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (
    record["revision"] !== READY_REVISION ||
    typeof record["id"] !== "string" ||
    typeof record["version"] !== "string" ||
    typeof record["platform"] !== "string" ||
    typeof record["sha256"] !== "string" ||
    typeof record["executable"] !== "string"
  ) {
    return undefined;
  }
  return {
    revision: READY_REVISION,
    id: record["id"],
    version: record["version"],
    platform: record["platform"],
    sha256: record["sha256"],
    executable: record["executable"],
  };
}

function archiveName(artifact: BrowserArtifact): string {
  if (artifact.archive === "raw") return "download.bin";
  return artifact.archive === "zip" ? "download.zip" : "download.tar.gz";
}

export class BrowserRuntimeManager {
  readonly root: string;
  readonly platform: RuntimePlatform | undefined;
  private readonly environment: Readonly<Record<string, string | undefined>>;
  private readonly download: DownloadPinned;
  private readonly extract: ExtractPinned;

  constructor(options: BrowserRuntimeManagerOptions = {}) {
    // Settings must disclose the destination before consent; getAgentDir
    // derives it without creating state, unlike extensionStateDir.
    this.root = options.root ?? join(getAgentDir(), "web", "browsers");
    this.platform = options.platform ?? runtimePlatform();
    this.environment = options.environment ?? process.env;
    this.download = options.download ?? downloadPinnedArtifact;
    this.extract = options.extract ?? extractPinnedArtifact;
  }

  private installDirectory(definition: BrowserRuntimeDefinition): string | undefined {
    return definition.version === undefined
      ? undefined
      : join(this.root, definition.id, definition.version);
  }

  private managedExecutable(
    definition: BrowserRuntimeDefinition,
    artifact: BrowserArtifact,
  ): string | undefined {
    const directory = this.installDirectory(definition);
    if (directory === undefined || this.platform === undefined) return undefined;
    const readyPath = join(directory, "ready.json");
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(readyPath, "utf8"));
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return undefined;
      }
      throw error;
    }
    const ready = readyRecord(parsed);
    if (
      ready === undefined ||
      ready.id !== definition.id ||
      ready.version !== definition.version ||
      ready.platform !== this.platform ||
      ready.sha256 !== artifact.sha256 ||
      ready.executable !== artifact.executable
    ) {
      return undefined;
    }
    const executable = join(directory, artifact.executable);
    return existsSync(executable) ? executable : undefined;
  }

  status(id: BrowserRuntimeId, crawl4aiInstalled = false): BrowserRuntimeStatus {
    const definition = browserRuntimeDefinition(id);
    if (definition.blockedReason !== undefined) {
      return { definition, state: "blocked", detail: definition.blockedReason };
    }
    if (definition.kind === "system") {
      const nodePlatform =
        this.platform === undefined
          ? process.platform
          : this.platform === "win32-x64"
            ? "win32"
            : this.platform.startsWith("darwin-")
              ? "darwin"
              : "linux";
      const executable = detectSystemRuntime(id, {
        platform: nodePlatform,
        env: this.environment,
      });
      return executable === undefined
        ? { definition, state: "not-found" }
        : { definition, state: "ready", executable };
    }
    if (definition.kind === "external") {
      return crawl4aiInstalled
        ? { definition, state: "ready" }
        : {
            definition,
            state: "external-missing",
            detail: "install and manage this runtime outside SyPi",
          };
    }
    const artifact = artifactFor(definition, this.platform);
    if (artifact === undefined) {
      return { definition, state: "unsupported", detail: "no pinned artifact for this platform" };
    }
    let executable: string | undefined;
    try {
      executable = this.managedExecutable(definition, artifact);
    } catch (error) {
      return {
        definition,
        state: "not-installed",
        artifact,
        detail: `invalid install marker: ${errorText(error)}`,
      };
    }
    return executable === undefined
      ? { definition, state: "not-installed", artifact }
      : { definition, state: "ready", artifact, executable };
  }

  executable(id: BrowserRuntimeId): string | undefined {
    return this.status(id).executable;
  }

  canRemove(id: BrowserRuntimeId): boolean {
    const definition = browserRuntimeDefinition(id);
    const directory = this.installDirectory(definition);
    return definition.kind === "managed" && directory !== undefined && existsSync(directory);
  }

  async install(
    id: BrowserRuntimeId,
    signal?: AbortSignal,
    onProgress?: (progress: BrowserInstallProgress) => void,
  ): Promise<BrowserInstallResult> {
    const status = this.status(id);
    const { definition } = status;
    if (status.state === "ready" && status.executable !== undefined) {
      return {
        id,
        version: definition.version ?? "system",
        executable: status.executable,
      };
    }
    if (status.state !== "not-installed" || status.artifact === undefined) {
      throw new Error(
        `web: browser runtime ${id} cannot be installed: ${status.detail ?? status.state}`,
      );
    }
    const version = definition.version;
    const platform = this.platform;
    if (version === undefined || platform === undefined) {
      throw new Error(`browser runtime ${id} has no versioned artifact for this platform`);
    }
    const finalDirectory = this.installDirectory(definition);
    if (finalDirectory === undefined) throw new Error(`browser runtime ${id} has no install path`);
    if (existsSync(finalDirectory)) {
      throw new Error(
        `browser runtime ${id} has an incomplete install at ${finalDirectory}; remove it in Settings, then retry`,
      );
    }

    const parent = dirname(finalDirectory);
    await mkdir(parent, { recursive: true, mode: 0o700 });
    await chmod(this.root, 0o700);
    await chmod(parent, 0o700);
    const temporary = await mkdtemp(join(parent, ".install-"));
    let committed = false;
    try {
      throwIfAborted(signal);
      const archivePath = join(temporary, archiveName(status.artifact));
      await this.download(status.artifact, archivePath, {
        ...(signal === undefined ? {} : { signal }),
        ...(onProgress === undefined ? {} : { onProgress }),
      });
      throwIfAborted(signal);
      onProgress?.({
        stage: "extract",
        receivedBytes: status.artifact.downloadBytes,
        totalBytes: status.artifact.downloadBytes,
      });
      if (status.artifact.archive === "raw") {
        const executablePath = join(temporary, status.artifact.executable);
        await mkdir(dirname(executablePath), { recursive: true, mode: 0o700 });
        await rename(archivePath, executablePath);
      } else {
        await this.extract(status.artifact, archivePath, temporary, platform, signal);
        await unlink(archivePath);
      }
      const executablePath = join(temporary, status.artifact.executable);
      const executableStat = await stat(executablePath);
      if (!executableStat.isFile()) {
        throw new Error(`browser archive has no executable at ${status.artifact.executable}`);
      }
      if (platform !== "win32-x64") await chmod(executablePath, 0o755);
      const record: ReadyRecord = {
        revision: READY_REVISION,
        id,
        version,
        platform,
        sha256: status.artifact.sha256,
        executable: status.artifact.executable,
      };
      await writeFile(join(temporary, "ready.json"), `${JSON.stringify(record, null, 2)}\n`, {
        mode: 0o600,
        flag: "wx",
      });
      throwIfAborted(signal);
      await rename(temporary, finalDirectory);
      committed = true;
      const executable = join(finalDirectory, status.artifact.executable);
      onProgress?.({
        stage: "ready",
        receivedBytes: status.artifact.downloadBytes,
        totalBytes: status.artifact.downloadBytes,
      });
      return { id, version, executable };
    } catch (error) {
      throw new Error(`web: browser install failed for ${definition.label}: ${errorText(error)}`, {
        cause: error,
      });
    } finally {
      if (!committed) await rm(temporary, { recursive: true, force: true });
    }
  }

  async remove(id: BrowserRuntimeId): Promise<boolean> {
    const definition = browserRuntimeDefinition(id);
    if (definition.kind !== "managed") {
      throw new Error(`web: browser runtime ${id} is not managed by SyPi`);
    }
    const directory = this.installDirectory(definition);
    if (directory === undefined || !existsSync(directory)) return false;
    try {
      await rm(directory, { recursive: true, force: false });
      return true;
    } catch (error) {
      throw new Error(`web: browser removal failed for ${definition.label}: ${errorText(error)}`, {
        cause: error,
      });
    }
  }
}

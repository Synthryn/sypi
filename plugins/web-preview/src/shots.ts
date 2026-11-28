import { spawn } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Refusal } from "./detect.ts";

export interface Engine {
  readonly name: string;
  readonly executable: string;
}
export interface Shot {
  readonly path: string;
  /** The viewport's name, or `<width>px` for a width the tool was given. */
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly kilobytes: number;
  readonly url: string;
}

const APPLICATIONS: readonly (readonly [string, string])[] = [
  ["Google Chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
  ["Chromium", "/Applications/Chromium.app/Contents/MacOS/Chromium"],
  ["Microsoft Edge", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
  ["Brave", "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"],
];
const COMMANDS: readonly (readonly [string, string])[] = [
  ["Google Chrome", "google-chrome"],
  ["Google Chrome", "google-chrome-stable"],
  ["Chromium", "chromium"],
  ["Chromium", "chromium-browser"],
  ["Microsoft Edge", "microsoft-edge"],
  ["Brave", "brave-browser"],
];
const SEARCH_PATH = "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/snap/bin";
export const INSTALL_HINT =
  "Install Google Chrome, Chromium, Microsoft Edge or Brave, or set the engine setting to its executable. Nothing is downloaded for you.";
const STARTUP_MS = 4000;
const GRACE_MS = 2000;

const runnable = (path: string) => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The configured executable, else the first installed Chromium-family browser; never a download. */
export function detectEngine(configured: string, folders: readonly string[]): Engine | undefined {
  if (configured !== "")
    return runnable(configured)
      ? { name: "configured browser", executable: configured }
      : undefined;
  for (const [name, executable] of APPLICATIONS)
    if (runnable(executable)) return { name, executable };
  const path = [...folders, ...SEARCH_PATH.split(delimiter)];
  for (const [name, command] of COMMANDS)
    for (const directory of path) {
      const executable = join(directory, command);
      if (runnable(executable)) return { name, executable };
    }
  return undefined;
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Width and height from a PNG's header; undefined when the file is not a PNG. */
export function pngSize(file: string): { width: number; height: number } | undefined {
  const head = Buffer.alloc(24);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(file, "r");
    if (readSync(descriptor, head, 0, 24, 0) < 24 || !head.subarray(0, 8).equals(PNG))
      return undefined;
  } catch {
    return undefined;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}

/** A new picture path in the data folder: the oldest beyond `keep` are removed first. */
export function newShotPath(
  directory: string,
  name: string,
  width: number,
  height: number,
  keep: number,
) {
  const folder = join(directory, "shots");
  mkdirSync(folder, { recursive: true });
  const old = readdirSync(folder)
    .filter((file) => file.endsWith(".png"))
    .toSorted();
  for (const file of old.slice(0, Math.max(0, old.length - keep + 1)))
    rmSync(join(folder, file), { force: true });
  const stamp = new Date().toISOString().replace(/\D/gu, "").slice(0, 14);
  return join(folder, `${stamp}-${name}-${width}x${height}.png`);
}

export const sizeKilobytes = (file: string) => Math.max(1, Math.ceil(statSync(file).size / 1024));

interface Request {
  readonly url: string;
  readonly file: string;
  readonly width: number;
  readonly height: number;
  readonly settleMs: number;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
}

/** One headless picture of a page at a viewport size, with a throwaway browser profile. */
export function capture(engine: Engine, request: Request): Promise<void> {
  const profile = mkdtempSync(join(tmpdir(), "sypi-web-preview-"));
  const child = spawn(
    engine.executable,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      `--user-data-dir=${profile}`,
      `--window-size=${request.width},${request.height}`,
      `--virtual-time-budget=${Math.max(1, request.settleMs)}`,
      `--screenshot=${request.file}`,
      request.url,
    ],
    {
      stdio: ["ignore", "ignore", "pipe"],
      // A made-up HOME hangs Chrome on macOS; the throwaway --user-data-dir keeps the real profile out of it.
      env: { HOME: homedir(), PATH: process.env["PATH"] ?? SEARCH_PATH },
      detached: true,
    },
  );
  let output = "";
  child.stderr.on("data", (bytes: Buffer) => {
    output = (output + bytes.toString("utf8")).slice(-1024);
  });
  const kill = (signal: NodeJS.Signals) => {
    try {
      if (child.pid) process.kill(-child.pid, signal);
    } catch {
      child.kill(signal);
    }
  };
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  let reason = "";
  const stop = (why: string) => {
    reason = why;
    kill("SIGTERM");
    setTimeout(() => kill("SIGKILL"), GRACE_MS).unref();
  };
  const timer = setTimeout(() => stop("took too long"), request.timeoutMs + STARTUP_MS);
  const onAbort = () => stop("was cancelled");
  request.signal.addEventListener("abort", onAbort, { once: true });
  child.once("error", (error) => {
    reason = error.message;
  });
  child.once("close", (code) => {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", onAbort);
    // Helper processes can still be flushing the profile as the main one exits.
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    if (reason === "" && code === 0 && pngSize(request.file)) resolve();
    else {
      rmSync(request.file, { force: true });
      reject(
        new Refusal(
          `${engine.name} ${reason || `ended with code ${code ?? "?"} without a picture`}.${
            output.trim() === "" ? "" : ` ${output.trim().split("\n").at(-1)?.slice(0, 200)}`
          }`,
        ),
      );
    }
  });
  return promise;
}

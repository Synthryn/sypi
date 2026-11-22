import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export interface Engine {
  readonly name: string;
  readonly executable: string;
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
  ["Brave", "brave"],
];
/** Plugin processes get no inherited environment, so PATH is usually absent. */
export const DEFAULT_PATH = "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/snap/bin";
export const INSTALL_HINT =
  "Install Google Chrome, Chromium, Microsoft Edge or Brave, or set engine.executable in the browser package settings. SyPi never downloads a browser.";
const runnable = (path: string) => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};
/** The configured executable, else the first installed Chromium-family browser; never a download. */
export function detectEngine(
  configured: string | undefined,
  pathVariable?: string,
): Engine | undefined {
  if (configured !== undefined)
    return runnable(configured) ? { name: "configured engine", executable: configured } : undefined;
  for (const [name, executable] of APPLICATIONS)
    if (runnable(executable)) return { name, executable };
  const directories = (pathVariable ?? DEFAULT_PATH).split(delimiter).filter(Boolean);
  for (const [name, command] of COMMANDS)
    for (const directory of directories) {
      const executable = join(directory, command);
      if (runnable(executable)) return { name, executable };
    }
  return undefined;
}

export interface Launched {
  readonly endpoint: string;
  stop(): Promise<void>;
}
/** Starts a headless engine with a throwaway profile and waits for its DevTools address. */
export function launchEngine(engine: Engine, timeoutMs: number): Promise<Launched> {
  const profile = mkdtempSync(join(tmpdir(), "sypi-browser-"));
  const child: ChildProcess = spawn(
    engine.executable,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "about:blank",
    ],
    {
      stdio: ["ignore", "ignore", "pipe"],
      env: { HOME: profile, PATH: process.env["PATH"] ?? DEFAULT_PATH },
    },
  );
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.kill("SIGTERM");
      const forced = setTimeout(() => child.kill("SIGKILL"), 2000);
      await exited;
      clearTimeout(forced);
    }
    // Helper processes can still be flushing the profile as the main one exits.
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // A temp directory that cannot be removed is not worth failing a close for.
    }
  };
  return new Promise((resolve, reject) => {
    let output = "";
    const fail = (reason: string) => {
      clearTimeout(timer);
      void stop();
      reject(new Error(reason));
    };
    const timer = setTimeout(() => fail("Browser did not report a DevTools address"), timeoutMs);
    child.once("error", (error) => fail(`Browser failed to start: ${error.message}`));
    child.once("exit", () => fail("Browser exited before it was ready"));
    child.stderr?.on("data", (bytes: Buffer) => {
      output = (output + bytes.toString("utf8")).slice(-4096);
      const found = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/u.exec(output);
      if (!found?.[1]) return;
      clearTimeout(timer);
      child.removeAllListeners("exit");
      child.stderr?.removeAllListeners("data");
      child.stderr?.resume();
      resolve({ endpoint: found[1], stop });
    });
  });
}

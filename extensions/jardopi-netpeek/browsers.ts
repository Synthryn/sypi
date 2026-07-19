/**
 * jardopi-netpeek/browsers — detect ANY Chromium-based browser present on the
 * machine and produce the right per-OS launch hint for the remote-debugging
 * flag. Vivaldi is deliberately just one candidate among many, never assumed
 * (Jarod's machines don't all have it).
 *
 * Detection is best-effort and only feeds the hint shown when `attach` can't
 * reach a browser (connection refused). It is fully injectable — platform, a
 * path-exists probe, and a PATH-binary probe are passed in — so the logic is
 * unit-tested without touching the real filesystem.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface BrowserInfo {
  /** Human name, e.g. "Google Chrome". */
  name: string;
  /** A ready-to-run command that launches it with the debug port open. */
  launchHint: string;
}

export interface DetectDeps {
  platform: NodeJS.Platform;
  /** True if an absolute path exists (macOS .app bundles, Windows .exe paths). */
  exists: (path: string) => boolean;
  /** True if a bare binary name resolves on PATH (Linux). */
  onPath: (bin: string) => boolean;
}

export const DEFAULT_PORT = 9222;

/** macOS: `.app` bundle name → display name. */
const MAC_APPS: Array<{ name: string; app: string }> = [
  { name: "Google Chrome", app: "Google Chrome" },
  { name: "Chromium", app: "Chromium" },
  { name: "Microsoft Edge", app: "Microsoft Edge" },
  { name: "Brave", app: "Brave Browser" },
  { name: "Vivaldi", app: "Vivaldi" },
  { name: "Arc", app: "Arc" },
  { name: "Opera", app: "Opera" },
  { name: "Google Chrome Canary", app: "Google Chrome Canary" },
];

/** Linux: candidate binaries, in rough order of popularity. */
const LINUX_BINS: Array<{ name: string; bin: string }> = [
  { name: "Google Chrome", bin: "google-chrome" },
  { name: "Google Chrome", bin: "google-chrome-stable" },
  { name: "Chromium", bin: "chromium" },
  { name: "Chromium", bin: "chromium-browser" },
  { name: "Microsoft Edge", bin: "microsoft-edge" },
  { name: "Microsoft Edge", bin: "microsoft-edge-stable" },
  { name: "Brave", bin: "brave-browser" },
  { name: "Vivaldi", bin: "vivaldi-stable" },
  { name: "Opera", bin: "opera" },
];

/** Windows: default install paths. */
const WIN_PATHS: Array<{ name: string; path: string }> = [
  { name: "Google Chrome", path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" },
  {
    name: "Microsoft Edge",
    path: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  },
  {
    name: "Brave",
    path: "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
  },
  { name: "Vivaldi", path: "C:\\Program Files\\Vivaldi\\Application\\vivaldi.exe" },
];

/**
 * Detect installed Chromium-based browsers, each with a launch hint that opens
 * the CDP debug port. Deduplicated by display name (Linux lists several
 * binaries per browser). Empty when nothing is found or the platform is unknown.
 */
export function detectBrowsers(deps: DetectDeps, port: number = DEFAULT_PORT): BrowserInfo[] {
  const found: BrowserInfo[] = [];
  const seen = new Set<string>();
  const add = (name: string, launchHint: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    found.push({ name, launchHint });
  };

  if (deps.platform === "darwin") {
    for (const { name, app } of MAC_APPS) {
      const bundle = `/Applications/${app}.app`;
      const userBundle = join(homedir(), "Applications", `${app}.app`);
      if (deps.exists(bundle) || deps.exists(userBundle)) {
        add(name, `open -a ${JSON.stringify(app)} --args --remote-debugging-port=${port}`);
      }
    }
  } else if (deps.platform === "win32") {
    for (const { name, path } of WIN_PATHS) {
      if (deps.exists(path)) add(name, `"${path}" --remote-debugging-port=${port}`);
    }
  } else {
    for (const { name, bin } of LINUX_BINS) {
      if (deps.onPath(bin)) add(name, `${bin} --remote-debugging-port=${port}`);
    }
  }
  return found;
}

/** Does `bin` resolve on the current PATH? (default Linux probe) */
function binOnPath(bin: string): boolean {
  const path = process.env["PATH"];
  if (path === undefined || path === "") return false;
  return path.split(":").some((dir) => dir !== "" && existsSync(join(dir, bin)));
}

/** Real-filesystem deps for the current host. */
export function defaultDetectDeps(): DetectDeps {
  return { platform: process.platform, exists: existsSync, onPath: binOnPath };
}

/**
 * The multi-line hint shown when no browser can be reached: each detected
 * browser's exact launch command, or — if none were detected — the generic
 * per-OS forms so the user is never left without a next step.
 */
export function launchHelp(browsers: BrowserInfo[], port: number = DEFAULT_PORT): string {
  if (browsers.length > 0) {
    const lines = browsers.map((b) => `  ${b.name}:  ${b.launchHint}`);
    return [
      `netpeek: no browser answered on the debug port. Relaunch one with remote debugging, then retry op:"attach":`,
      ...lines,
      "",
      'Locked-down/work browser where the flag is blocked? Use op:"har" with a DevTools "Export HAR" file instead.',
    ].join("\n");
  }
  return [
    `netpeek: no browser answered on the debug port, and none were auto-detected. Launch any Chromium browser with remote debugging:`,
    `  macOS:    open -a "Google Chrome" --args --remote-debugging-port=${port}`,
    `  Linux:    google-chrome --remote-debugging-port=${port}`,
    `  Windows:  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --remote-debugging-port=${port}`,
    "  (swap in Chromium/Edge/Brave/Vivaldi/Arc/Opera as installed)",
    "",
    'Locked-down/work browser where the flag is blocked? Use op:"har" with a DevTools "Export HAR" file instead.',
  ].join("\n");
}

import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

export const BROWSER_RUNTIME_IDS = [
  "system-chrome",
  "system-chromium",
  "system-edge",
  "system-brave",
  "system-vivaldi",
  "chrome-headless-shell",
  "lightpanda",
  "crawl4ai",
  "obscura",
] as const;

export type BrowserRuntimeId = (typeof BROWSER_RUNTIME_IDS)[number];
export type RuntimePlatform =
  | "darwin-arm64"
  | "darwin-x64"
  | "linux-arm64"
  | "linux-x64"
  | "win32-x64";
export type RuntimeKind = "system" | "managed" | "external";
export type RuntimeEngine = "chromium" | "lightpanda" | "crawl4ai" | "obscura";
export type RuntimeArchive = "raw" | "tar.gz" | "zip";

export interface BrowserArtifact {
  readonly url: string;
  readonly sha256: string;
  readonly downloadBytes: number;
  readonly installedBytes?: number;
  readonly archive: RuntimeArchive;
  readonly executable: string;
}

export interface BrowserRuntimeDefinition {
  readonly id: BrowserRuntimeId;
  readonly label: string;
  readonly kind: RuntimeKind;
  readonly engine: RuntimeEngine;
  readonly summary: string;
  readonly license: string;
  readonly version?: string;
  readonly experimental?: boolean;
  readonly blockedReason?: string;
  readonly artifacts?: Partial<Record<RuntimePlatform, BrowserArtifact>>;
}

const CHROME_VERSION = "152.0.7977.42";
const CHROME_BASE = `https://storage.googleapis.com/chrome-for-testing-public/${CHROME_VERSION}`;
const LIGHTPANDA_VERSION = "0.3.3";
const LIGHTPANDA_BASE = `https://github.com/lightpanda-io/browser/releases/download/${LIGHTPANDA_VERSION}`;
const OBSCURA_VERSION = "0.2.0";
const OBSCURA_BASE = `https://github.com/h4ckf0r0day/obscura/releases/download/v${OBSCURA_VERSION}`;

const CHROME_ARTIFACTS: Partial<Record<RuntimePlatform, BrowserArtifact>> = {
  "darwin-arm64": {
    url: `${CHROME_BASE}/mac-arm64/chrome-headless-shell-mac-arm64.zip`,
    sha256: "4cca5044201c5472469d26bef44a24aa2ec2e0ce2d1ef4959b8dae3fa662cec1",
    downloadBytes: 97_949_765,
    installedBytes: 202_802_160,
    archive: "zip",
    executable: "chrome-headless-shell-mac-arm64/chrome-headless-shell",
  },
  "darwin-x64": {
    url: `${CHROME_BASE}/mac-x64/chrome-headless-shell-mac-x64.zip`,
    sha256: "f5dc6fc2a0009b5503fffad9006d2dc7bfc6f0650c2cbbeb1b294676cf74a97a",
    downloadBytes: 102_544_108,
    installedBytes: 205_428_060,
    archive: "zip",
    executable: "chrome-headless-shell-mac-x64/chrome-headless-shell",
  },
  "linux-x64": {
    url: `${CHROME_BASE}/linux64/chrome-headless-shell-linux64.zip`,
    sha256: "129686a270d84ac4637c614802c554634aa827aa13214216f81e0a0b9410f8cf",
    downloadBytes: 119_483_791,
    installedBytes: 272_499_036,
    archive: "zip",
    executable: "chrome-headless-shell-linux64/chrome-headless-shell",
  },
  "win32-x64": {
    url: `${CHROME_BASE}/win64/chrome-headless-shell-win64.zip`,
    sha256: "deb28f3f311f684d48677167f02887b9f65864e4520fb0932e1cc254b4203b22",
    downloadBytes: 119_496_271,
    installedBytes: 281_589_413,
    archive: "zip",
    executable: "chrome-headless-shell-win64/chrome-headless-shell.exe",
  },
};

const LIGHTPANDA_ARTIFACTS: Partial<Record<RuntimePlatform, BrowserArtifact>> = {
  "darwin-arm64": {
    url: `${LIGHTPANDA_BASE}/lightpanda-aarch64-macos`,
    sha256: "1ef236a72e63975cf8acc7430e52dd31af5fff27a0b62ba81876eb8dde3e18e2",
    downloadBytes: 66_269_944,
    installedBytes: 66_269_944,
    archive: "raw",
    executable: "lightpanda",
  },
  "darwin-x64": {
    url: `${LIGHTPANDA_BASE}/lightpanda-x86_64-macos`,
    sha256: "631cec32766d2f98f1005e3af6af74794fb55cc28d193d97176cfa21f1d26d0c",
    downloadBytes: 69_304_840,
    installedBytes: 69_304_840,
    archive: "raw",
    executable: "lightpanda",
  },
  "linux-arm64": {
    url: `${LIGHTPANDA_BASE}/lightpanda-aarch64-linux`,
    sha256: "db35c06ee074a79c2e039965c404e578748c1d22cb296e853461970ea0c2945f",
    downloadBytes: 145_113_816,
    installedBytes: 145_113_816,
    archive: "raw",
    executable: "lightpanda",
  },
  "linux-x64": {
    url: `${LIGHTPANDA_BASE}/lightpanda-x86_64-linux`,
    sha256: "b6ab613846f5291cc6bafd7f44ffb9718df51bf00eb83954e1fc5d7f52c7b886",
    downloadBytes: 139_469_968,
    installedBytes: 139_469_968,
    archive: "raw",
    executable: "lightpanda",
  },
};

const OBSCURA_ARTIFACTS: Partial<Record<RuntimePlatform, BrowserArtifact>> = {
  "darwin-arm64": {
    url: `${OBSCURA_BASE}/obscura-aarch64-macos-no-render.tar.gz`,
    sha256: "ee7aa69feb092483bd6e579451b6f299b6094a70dfc54031a467bfe435d8f42e",
    downloadBytes: 42_925_397,
    archive: "tar.gz",
    executable: "obscura",
  },
  "darwin-x64": {
    url: `${OBSCURA_BASE}/obscura-x86_64-macos-no-render.tar.gz`,
    sha256: "a513c3a508a70868219d11e91ecbebe9f512f2b3a7a5ed540e8c516bf0f9a96a",
    downloadBytes: 44_673_711,
    archive: "tar.gz",
    executable: "obscura",
  },
  "linux-arm64": {
    url: `${OBSCURA_BASE}/obscura-aarch64-linux-no-render.tar.gz`,
    sha256: "8e605898303e1b532ab55038680c5c0d1261904c9328b99617af6882827d6a74",
    downloadBytes: 48_772_000,
    archive: "tar.gz",
    executable: "obscura",
  },
  "linux-x64": {
    url: `${OBSCURA_BASE}/obscura-x86_64-linux-no-render.tar.gz`,
    sha256: "475893d6e2b3734f385ac3dba256a57a94f747441e8c260305c88ac62445bea2",
    downloadBytes: 46_953_068,
    archive: "tar.gz",
    executable: "obscura",
  },
  "win32-x64": {
    url: `${OBSCURA_BASE}/obscura-x86_64-windows-no-render.zip`,
    sha256: "12075f6ef99e7d187969ac787a614702c8943d5a5bd4569d9ee1dbaea640cb5d",
    downloadBytes: 39_876_530,
    archive: "zip",
    executable: "obscura.exe",
  },
};

export const BROWSER_RUNTIMES: readonly BrowserRuntimeDefinition[] = [
  {
    id: "system-chrome",
    label: "Google Chrome",
    kind: "system",
    engine: "chromium",
    summary: "use an installed Chrome with an isolated temporary profile",
    license: "Google Chrome Terms of Service",
  },
  {
    id: "system-chromium",
    label: "Chromium",
    kind: "system",
    engine: "chromium",
    summary: "use an installed Chromium-compatible browser",
    license: "BSD-3-Clause and component licenses",
  },
  {
    id: "system-edge",
    label: "Microsoft Edge",
    kind: "system",
    engine: "chromium",
    summary: "use an installed Edge with an isolated temporary profile",
    license: "Microsoft Software License Terms",
  },
  {
    id: "system-brave",
    label: "Brave",
    kind: "system",
    engine: "chromium",
    summary: "use an installed Brave with an isolated temporary profile",
    license: "MPL-2.0 and component licenses",
  },
  {
    id: "system-vivaldi",
    label: "Vivaldi",
    kind: "system",
    engine: "chromium",
    summary: "use an installed Vivaldi with an isolated temporary profile",
    license: "Vivaldi EULA and component licenses",
  },
  {
    id: "chrome-headless-shell",
    label: "Chrome Headless Shell",
    kind: "managed",
    engine: "chromium",
    summary: "high-compatibility headless Chromium maintained by the Chrome team",
    license: "BSD-3-Clause and component licenses",
    version: CHROME_VERSION,
    artifacts: CHROME_ARTIFACTS,
  },
  {
    id: "lightpanda",
    label: "Lightpanda",
    kind: "managed",
    engine: "lightpanda",
    summary: "beta browser without graphical rendering; telemetry is disabled by SyPi",
    license: "AGPL-3.0-only",
    version: LIGHTPANDA_VERSION,
    experimental: true,
    artifacts: LIGHTPANDA_ARTIFACTS,
  },
  {
    id: "crawl4ai",
    label: "Crawl4AI",
    kind: "external",
    engine: "crawl4ai",
    summary: "use an existing user-managed Python and Playwright installation",
    license: "Apache-2.0",
  },
  {
    id: "obscura",
    label: "Obscura",
    kind: "managed",
    engine: "obscura",
    summary: "small native V8 browser; retained in the catalog for a future safe release",
    license: "Apache-2.0",
    version: OBSCURA_VERSION,
    experimental: true,
    blockedReason:
      "security blocked: v0.2.0 has open memory/runtime denial-of-service issues and cannot preserve the configured outbound identity",
    artifacts: OBSCURA_ARTIFACTS,
  },
] as const;

const BY_ID = new Map(BROWSER_RUNTIMES.map((runtime) => [runtime.id, runtime] as const));

export function browserRuntimeDefinition(id: BrowserRuntimeId): BrowserRuntimeDefinition {
  const runtime = BY_ID.get(id);
  if (runtime === undefined) throw new Error(`unknown browser runtime: ${id}`);
  return runtime;
}

export function asBrowserRuntimeId(value: unknown): BrowserRuntimeId | undefined {
  return typeof value === "string" && BY_ID.has(value as BrowserRuntimeId)
    ? (value as BrowserRuntimeId)
    : undefined;
}

export function normalizeBrowserRuntimeChain(value: unknown): readonly BrowserRuntimeId[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<BrowserRuntimeId>();
  const chain: BrowserRuntimeId[] = [];
  for (const entry of value) {
    const id = asBrowserRuntimeId(entry);
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    chain.push(id);
  }
  return chain;
}

export function runtimePlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): RuntimePlatform | undefined {
  if (arch !== "arm64" && arch !== "x64") return undefined;
  if (platform === "darwin" || platform === "linux") return `${platform}-${arch}`;
  return platform === "win32" && arch === "x64" ? "win32-x64" : undefined;
}

export function artifactFor(
  runtime: BrowserRuntimeDefinition,
  platform: RuntimePlatform | undefined = runtimePlatform(),
): BrowserArtifact | undefined {
  return platform === undefined ? undefined : runtime.artifacts?.[platform];
}

type Environment = Readonly<Record<string, string | undefined>>;

function pathCandidates(names: readonly string[], env: Environment): string[] {
  const path = env["PATH"] ?? "";
  return path
    .split(delimiter)
    .filter((entry) => entry !== "")
    .flatMap((entry) => names.map((name) => join(entry, name)));
}

function windowsRoots(env: Environment): string[] {
  return [env["PROGRAMFILES"], env["PROGRAMFILES(X86)"], env["LOCALAPPDATA"]].filter(
    (entry): entry is string => typeof entry === "string" && entry !== "",
  );
}

function systemCandidates(
  id: BrowserRuntimeId,
  platform: NodeJS.Platform,
  env: Environment,
): string[] {
  if (platform === "darwin") {
    const applications: Partial<Record<BrowserRuntimeId, string>> = {
      "system-chrome": "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "system-chromium": "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "system-edge": "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "system-brave": "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      "system-vivaldi": "/Applications/Vivaldi.app/Contents/MacOS/Vivaldi",
    };
    const candidate = applications[id];
    return candidate === undefined ? [] : [candidate];
  }
  if (platform === "linux") {
    const commands: Partial<Record<BrowserRuntimeId, readonly string[]>> = {
      "system-chrome": ["google-chrome-stable", "google-chrome"],
      "system-chromium": ["chromium", "chromium-browser"],
      "system-edge": ["microsoft-edge-stable", "microsoft-edge"],
      "system-brave": ["brave-browser", "brave"],
      "system-vivaldi": ["vivaldi-stable", "vivaldi"],
    };
    return pathCandidates(commands[id] ?? [], env);
  }
  if (platform === "win32") {
    const suffixes: Partial<Record<BrowserRuntimeId, readonly string[]>> = {
      "system-chrome": ["Google/Chrome/Application/chrome.exe"],
      "system-chromium": ["Chromium/Application/chrome.exe"],
      "system-edge": ["Microsoft/Edge/Application/msedge.exe"],
      "system-brave": ["BraveSoftware/Brave-Browser/Application/brave.exe"],
      "system-vivaldi": ["Vivaldi/Application/vivaldi.exe"],
    };
    return [
      ...windowsRoots(env).flatMap((root) =>
        (suffixes[id] ?? []).map((suffix) => join(root, ...suffix.split("/"))),
      ),
      ...pathCandidates(id === "system-chromium" ? ["chromium.exe", "chrome.exe"] : [], env),
    ];
  }
  return [];
}

export function detectSystemRuntime(
  id: BrowserRuntimeId,
  options: {
    readonly platform?: NodeJS.Platform;
    readonly env?: Environment;
    readonly exists?: (path: string) => boolean;
  } = {},
): string | undefined {
  const runtime = browserRuntimeDefinition(id);
  if (runtime.kind !== "system") return undefined;
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const fileExists = options.exists ?? existsSync;
  return systemCandidates(id, platform, env).find((candidate) => fileExists(candidate));
}

import { extensionStateDir } from "@synthryn/sypi-coding-agent/extension-api";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname, machine, release } from "node:os";
import { join } from "node:path";

export const KIMI_UPSTREAM_VERSION = "0.26.0";
export const KIMI_USER_AGENT = `kimi-code-cli/${KIMI_UPSTREAM_VERSION}`;
export const KIMI_PLATFORM = "kimi_code_cli";

const SYSTEM_NAME: Readonly<Record<string, string>> = {
  aix: "AIX",
  freebsd: "FreeBSD",
  linux: "Linux",
  openbsd: "OpenBSD",
  sunos: "SunOS",
};

export interface DeviceModelInput {
  readonly platform: NodeJS.Platform;
  readonly release: string;
  readonly arch: string;
  readonly macVersion?: string;
}

export function computeDeviceModel(input: DeviceModelInput): string {
  const { platform, arch, macVersion } = input;
  if (platform === "darwin") {
    const version = macVersion !== undefined && macVersion !== "" ? macVersion : input.release;
    if (version !== "" && arch !== "") return `macOS ${version} ${arch}`;
    if (version !== "") return `macOS ${version}`;
    return `macOS ${arch}`.trim();
  }
  if (platform === "win32") {
    const parts = input.release.split(".");
    let label = parts[0] ?? "";
    if (label === "10" && parts.length >= 3) {
      const build = Number.parseInt(parts[2] ?? "", 10);
      if (!Number.isNaN(build) && build >= 22000) label = "11";
    }
    if (label !== "" && arch !== "") return `Windows ${label} ${arch}`;
    if (label !== "") return `Windows ${label}`;
    return `Windows ${arch}`.trim();
  }
  const system = SYSTEM_NAME[platform] ?? platform;
  if (input.release !== "" && arch !== "") return `${system} ${input.release} ${arch}`;
  if (input.release !== "") return `${system} ${input.release}`;
  return `${system} ${arch}`.trim();
}

export function asciiHeaderValue(value: string, fallback = "unknown"): string {
  const cleaned = [...value.trim()]
    .filter((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code >= 0x20 && code <= 0x7e;
    })
    .join("")
    .trim();
  return cleaned === "" ? fallback : cleaned;
}

export interface KimiProviderConfig {
  readonly home: string;
}

function defaultKimiCodeHome(): string {
  return join(homedir(), ".kimi-code");
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function kimiConfig(
  providers?: Readonly<Record<string, unknown>>,
  onBadKey?: (message: string, key: string) => void,
): KimiProviderConfig {
  const raw = providers?.["kimi"];
  if (raw === undefined) return { home: defaultKimiCodeHome() };
  if (!isRecord(raw)) {
    onBadKey?.("provider:kimi invalid providers.kimi; using defaults", "kimi");
    return { home: defaultKimiCodeHome() };
  }
  const home = raw["home"];
  if (home === undefined) return { home: defaultKimiCodeHome() };
  if (typeof home !== "string" || home.trim() === "") {
    onBadKey?.("provider:kimi invalid providers.kimi.home; using default", "home");
    return { home: defaultKimiCodeHome() };
  }
  return { home: home.trim() };
}

export function resolveKimiHome(config: KimiProviderConfig = kimiConfig()): string {
  const override = process.env["KIMI_CODE_HOME"]?.trim();
  return override !== undefined && override !== "" ? override : config.home;
}

function readTrimmedFile(path: string): string | undefined {
  try {
    const text = readFileSync(path, "utf8").trim();
    return text === "" ? undefined : text;
  } catch {
    return undefined;
  }
}

export function resolveDeviceId(home: string = resolveKimiHome()): string {
  const official = readTrimmedFile(join(home, "device_id"));
  if (official !== undefined) return official;
  const ownPath = join(extensionStateDir("kimi"), "device_id");
  const own = readTrimmedFile(ownPath);
  if (own !== undefined) return own;
  const fresh = randomBytes(16).toString("hex");
  try {
    writeFileSync(ownPath, fresh, { encoding: "utf8", flag: "wx", mode: 0o600 });
    chmodSync(ownPath, 0o600);
    return fresh;
  } catch {
    return readTrimmedFile(ownPath) ?? fresh;
  }
}

export interface KimiIdentity {
  readonly deviceName: string;
  readonly deviceModel: string;
  readonly osVersion: string;
  readonly deviceId: string;
}

function macOsProductVersion(): string | undefined {
  try {
    const version = execFileSync("/usr/bin/sw_vers", ["-productVersion"], {
      encoding: "utf8",
      timeout: 1_000,
    }).trim();
    return version === "" ? undefined : version;
  } catch {
    return undefined;
  }
}

let cachedIdentity: KimiIdentity | undefined;

function defaultIdentity(): KimiIdentity {
  if (cachedIdentity === undefined) {
    const macVersion = process.platform === "darwin" ? macOsProductVersion() : undefined;
    cachedIdentity = {
      deviceName: hostname(),
      deviceModel: computeDeviceModel({
        platform: process.platform,
        release: release(),
        arch: machine(),
        ...(macVersion === undefined ? {} : { macVersion }),
      }),
      osVersion: release(),
      deviceId: resolveDeviceId(),
    };
  }
  return cachedIdentity;
}

export function kimiIdentityHeaders(
  identity: KimiIdentity = defaultIdentity(),
): Record<string, string> {
  return {
    "User-Agent": KIMI_USER_AGENT,
    "X-Msh-Platform": KIMI_PLATFORM,
    "X-Msh-Version": KIMI_UPSTREAM_VERSION,
    "X-Msh-Device-Name": asciiHeaderValue(identity.deviceName),
    "X-Msh-Device-Model": asciiHeaderValue(identity.deviceModel),
    "X-Msh-Os-Version": asciiHeaderValue(identity.osVersion),
    "X-Msh-Device-Id": asciiHeaderValue(identity.deviceId),
  };
}

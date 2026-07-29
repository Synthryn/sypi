/**
 * sypi-core/cc-seed — locate and validate local Claude Code OAuth
 * credentials so `anthropic` auth can be seeded without a native login.
 * Pure convenience: every failure here is a silent no-op by design (L4 —
 * this must never become a required login path), and the source credential
 * file/Keychain item is read-only — Claude Code owns it, and rewriting or
 * rotating it would break that tool's own login.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { authPath } from "./paths.ts";

export interface CcCredentials {
  access: string;
  refresh: string;
  expires: number;
}

/** Narrow shell-out seam so this module never depends on ExtensionAPI. */
export type ExecFn = (command: string, args: string[]) => Promise<{ code: number; stdout: string }>;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/** Narrow raw JSON of shape `{ claudeAiOauth: { accessToken, refreshToken, expiresAt } }`. */
export function parseCcCredentials(raw: string): CcCredentials | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const oauth = asRecord(asRecord(parsed)?.["claudeAiOauth"]);
  if (oauth === undefined) return undefined;
  const access = oauth["accessToken"];
  const refresh = oauth["refreshToken"];
  const expires = oauth["expiresAt"];
  if (typeof access !== "string" || typeof refresh !== "string" || typeof expires !== "number") {
    return undefined;
  }
  return { access, refresh, expires };
}

/** Claude Code's credentials file path; SYPI_CC_CREDENTIALS overrides for tests. */
export function ccCredentialsFile(): { path: string; overridden: boolean } {
  const override = process.env["SYPI_CC_CREDENTIALS"];
  if (override !== undefined && override !== "") return { path: override, overridden: true };
  return { path: join(homedir(), ".claude", ".credentials.json"), overridden: false };
}

/** Locate CC creds: file first; macOS Keychain only for the default path on darwin. */
export async function findCcCredentials(exec: ExecFn): Promise<CcCredentials | undefined> {
  const { path, overridden } = ccCredentialsFile();
  if (existsSync(path)) {
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
    return parseCcCredentials(raw);
  }
  if (overridden || process.platform !== "darwin") return undefined;
  const result = await exec("security", [
    "find-generic-password",
    "-s",
    "Claude Code-credentials",
    "-w",
  ]);
  if (result.code !== 0) return undefined;
  return parseCcCredentials(result.stdout);
}

/**
 * Pi's auth.json as a record. `{}` when the file is absent; undefined when it
 * exists but is unreadable/non-object (never clobber a file we can't parse).
 */
export function readAuthForSeed(): Record<string, unknown> | undefined {
  const file = authPath();
  if (!existsSync(file)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
  return asRecord(parsed);
}

/** True once `auth` already holds an anthropic entry — seeding never overwrites it. */
export function hasAnthropicAuth(auth: Record<string, unknown>): boolean {
  return "anthropic" in auth;
}

/** Merge CC creds into `auth` as Pi's `anthropic` OAuth entry. Pure — no I/O. */
export function seedAnthropicAuth(
  auth: Record<string, unknown>,
  creds: CcCredentials,
): Record<string, unknown> {
  return {
    ...auth,
    anthropic: {
      type: "oauth",
      access: creds.access,
      refresh: creds.refresh,
      expires: creds.expires,
    },
  };
}

/** Write `auth` to Pi's auth.json, owner-only (0600) — it holds OAuth tokens, never world-readable. */
export function writeSeededAuth(auth: Record<string, unknown>): void {
  const file = authPath();
  writeFileSync(file, `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 });
  // writeFileSync's mode does not re-perm a pre-existing file, so force it.
  try {
    chmodSync(file, 0o600);
  } catch {
    // Odd filesystems may reject chmod; degrade rather than fail seeding.
  }
}

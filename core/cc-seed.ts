/**
 * sypi-core/cc-seed — locate and validate local Claude Code OAuth
 * credentials so `anthropic` auth can be seeded without a native login.
 * Pure convenience: every failure here is a silent no-op; this must never
 * become a required login path. The source credential
 * file/Keychain item is read-only — Claude Code owns it, and rewriting or
 * rotating it would break that tool's own login.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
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

const AUTH_LOCK_STALE_MS = 30_000;
const AUTH_LOCK_RETRY_MS = 20;
const AUTH_FILE_MODE = 0o600;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Match the auth store's `<auth.json>.lock` protocol so core seeding and the
 * package auth store cannot race each other. A crashed writer's stale lock is
 * reclaimed; a live writer is never bypassed.
 */
async function acquireAuthLock(file: string): Promise<() => void> {
  const lock = `${file}.lock`;
  const deadline = Date.now() + AUTH_LOCK_STALE_MS;
  for (;;) {
    try {
      mkdirSync(lock);
      return () => {
        try {
          rmdirSync(lock);
        } catch {
          // A stale-lock reclaimer may have removed it after a process crash.
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let stale = false;
      try {
        stale = Date.now() - statSync(lock).mtimeMs > AUTH_LOCK_STALE_MS;
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw statError;
      }
      if (stale) {
        try {
          rmdirSync(lock);
        } catch (removeError) {
          if ((removeError as NodeJS.ErrnoException).code !== "ENOENT") throw removeError;
        }
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error("auth credential lock remained held", { cause: error });
      }
      await sleep(AUTH_LOCK_RETRY_MS);
    }
  }
}

function writeAuthAtomically(file: string, value: Record<string, unknown>): void {
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: AUTH_FILE_MODE });
    renameSync(temporary, file);
    chmodSync(file, AUTH_FILE_MODE);
  } finally {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // The rename owns the temporary file on success; cleanup is best effort.
    }
  }
}

/** Seed auth.json owner-only without overwriting an entry won by another start. */
export async function writeSeededAuth(creds: CcCredentials): Promise<boolean> {
  const file = authPath();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const release = await acquireAuthLock(file);
  try {
    let current: Record<string, unknown> = {};
    if (existsSync(file)) {
      current =
        asRecord(JSON.parse(readFileSync(file, "utf8"))) ??
        (() => {
          throw new Error("auth credential file is not an object");
        })();
    }
    if (hasAnthropicAuth(current)) return false;
    writeAuthAtomically(file, seedAnthropicAuth(current, creds));
    return true;
  } finally {
    release();
  }
}

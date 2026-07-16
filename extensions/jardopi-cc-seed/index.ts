/**
 * jardopi-cc-seed — optional Claude Code credential reuse (PLAN Part 5, #3).
 *
 * On session_start: if Pi has no anthropic auth but Claude Code credentials
 * exist locally (`~/.claude/.credentials.json`, or the macOS Keychain entry
 * `Claude Code-credentials`), offer to seed Pi's auth.json so even the one
 * native /login is skipped. Pure convenience; every failure is a silent no-op.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { authPath } from "../../core/index.ts";

interface CcCredentials {
  access: string;
  refresh: string;
  expires: number;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/** Narrow raw JSON of shape `{ claudeAiOauth: { accessToken, refreshToken, expiresAt } }`. */
function parseCcCredentials(raw: string): CcCredentials | undefined {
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

/** CC credentials file path; JARDOPI_CC_CREDENTIALS overrides for tests. */
function ccCredentialsFile(): { path: string; overridden: boolean } {
  const override = process.env["JARDOPI_CC_CREDENTIALS"];
  if (override !== undefined && override !== "") return { path: override, overridden: true };
  return { path: join(homedir(), ".claude", ".credentials.json"), overridden: false };
}

/** Locate CC creds: file first; macOS Keychain only for the default path on darwin. */
async function findCcCredentials(pi: ExtensionAPI): Promise<CcCredentials | undefined> {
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
  const result = await pi.exec("security", [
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
function readAuth(): Record<string, unknown> | undefined {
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

async function seedIfPossible(pi: ExtensionAPI, ctx: ExtensionContext): Promise<void> {
  const auth = readAuth();
  if (auth === undefined || "anthropic" in auth) return;
  const creds = await findCcCredentials(pi);
  if (creds === undefined) return;
  if (!ctx.hasUI) return; // never seed silently
  const confirmed = await ctx.ui.confirm(
    "Seed Pi auth?",
    "Claude Code credentials were found on this machine. Copy them into Pi's auth.json so /login can be skipped?",
  );
  if (!confirmed) return;
  const seeded = {
    ...auth,
    anthropic: {
      type: "oauth",
      access: creds.access,
      refresh: creds.refresh,
      expires: creds.expires,
    },
  };
  const file = authPath();
  // auth.json holds OAuth tokens; keep it owner-only (0600), never world-readable.
  writeFileSync(file, `${JSON.stringify(seeded, null, 2)}\n`, { mode: 0o600 });
  // writeFileSync's mode does not re-perm a pre-existing file, so force it.
  try {
    chmodSync(file, 0o600);
  } catch {
    // Odd filesystems may reject chmod; degrade rather than fail seeding.
  }
  ctx.ui.notify("anthropic auth seeded from Claude Code", "info");
}

export default function jardopiCcSeed(pi: ExtensionAPI): void {
  pi.on("session_start", async (_event, ctx): Promise<void> => {
    await seedIfPossible(pi, ctx);
  });
}

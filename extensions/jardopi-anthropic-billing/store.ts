/**
 * jardopi-owned Anthropic OAuth token store (L3).
 *
 * Pi persists provider credentials in its own `auth.json`, but jardopi keeps
 * the authoritative copy of the Claude Pro/Max tokens under
 * `~/.pi/agent/jardopi/anthropic-oauth/tokens.json` with `0600` permissions.
 * Written atomically on every login and refresh; never logged.
 */
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "../../core/index.ts";

/** Credential shape shared with Pi's OAuth provider contract. */
export type AnthropicCredentials = {
  access: string;
  refresh: string;
  expires: number;
};

/** Location of the jardopi token store (inside the jardopi state dir). */
export function tokensPath(): string {
  return join(stateDir("anthropic-oauth"), "tokens.json");
}

/** Atomically persist credentials with owner-only permissions (0600). */
export function saveTokens(credentials: AnthropicCredentials): void {
  const path = tokensPath();
  const temp = `${path}.tmp`;
  writeFileSync(temp, JSON.stringify(credentials, null, 2), { mode: 0o600 });
  chmodSync(temp, 0o600); // writeFileSync mode is ignored when the file pre-exists
  renameSync(temp, path);
  chmodSync(path, 0o600);
}

/** Read stored credentials; undefined when absent or malformed. */
export function loadTokens(): AnthropicCredentials | undefined {
  let raw: string;
  try {
    raw = readFileSync(tokensPath(), "utf8");
  } catch {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const record = parsed as Record<string, unknown>;
  const access = record["access"];
  const refresh = record["refresh"];
  const expires = record["expires"];
  if (typeof access !== "string" || typeof refresh !== "string" || typeof expires !== "number") {
    return undefined;
  }
  return { access, refresh, expires };
}

import { record } from "../_shared/limit-windows.ts";
import {
  type SavedReset,
  type SavedResets,
  type SpendParse,
  spendResult,
  stringOrNull,
} from "../_shared/saved-resets.ts";
import { anthropicUsageRequest } from "./usage.ts";

const API = "https://api.anthropic.com";
export const CEDAR = "cedar_ember";
export const JUNIPER = "juniper_tide";
export type ClaudeProgram = typeof CEDAR | typeof JUNIPER;
const NOT_OFFERED = new Set([404, 405, 410, 501]);
const GRANT_ID = /^[a-z0-9_-]{1,40}$/u;
const ORGANIZATION_ID = /^[A-Za-z0-9_-]{1,128}$/u;

const headers = (accessToken: string) => ({
  ...anthropicUsageRequest(accessToken).headers,
  "content-type": "application/json",
});

/** Anthropic leaves a program's block null until its probe query asks for an evaluation. */
export function claudeResetsRequest(
  accessToken: string,
  program: ClaudeProgram,
): { url: string; headers: Record<string, string> } {
  const query = program === CEDAR ? "cedar_ember=1" : "at_wall=1";
  return { url: `${API}/api/oauth/usage?${query}&skip_spend=1`, headers: headers(accessToken) };
}

export function claudeProfileRequest(accessToken: string): {
  url: string;
  headers: Record<string, string>;
} {
  return { url: `${API}/api/oauth/profile`, headers: headers(accessToken) };
}

/** `requestId` is the client's idempotency key for this one spend (the session reset takes none). */
export function claudeSpendRequest(
  accessToken: string,
  organizationId: string,
  creditId: string,
  requestId: string,
): { url: string; method: "POST"; headers: Record<string, string>; body: string } {
  return {
    url: `${API}/api/organizations/${encodeURIComponent(organizationId)}/reset_rate_limits`,
    method: "POST",
    headers: headers(accessToken),
    body: JSON.stringify(
      creditId === JUNIPER
        ? { program: JUNIPER }
        : { program: CEDAR, grant_id: creditId, request_id: requestId },
    ),
  };
}

export function parseClaudeOrganization(json: unknown): string | undefined {
  const raw = record(json);
  const candidate = record(raw?.["organization"])?.["uuid"] ?? raw?.["organization_uuid"];
  return typeof candidate === "string" && ORGANIZATION_ID.test(candidate) ? candidate : undefined;
}

/** What one program's read said. `unknown` is a null block: never to be read as "no resets". */
export type ClaudeProgramRead =
  | { kind: "not-offered" }
  | { kind: "unknown" }
  | { kind: "failed"; code: string }
  | { kind: "answered"; resets: SavedResets };

const failed = (code: string): ClaudeProgramRead => ({ kind: "failed", code });
const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;

function cedar(block: Record<string, unknown>, now: number): ClaudeProgramRead {
  const grants = block["grants"] ?? [];
  if (!Array.isArray(grants) || typeof block["eligible"] !== "boolean")
    return failed("malformed_response");
  const cooldown = Date.parse(stringOrNull(block["cooldown_until"]) ?? "");
  const credits: SavedReset[] = [];
  let available = 0;
  for (const row of grants) {
    const grant = record(row);
    const id = stringOrNull(grant?.["id"]);
    const left = count(grant?.["resets_left"]);
    if (!grant || id === null || !GRANT_ID.test(id) || left === undefined)
      return failed("malformed_response");
    const expiresAt = stringOrNull(grant["ends_at"]);
    const expired = expiresAt !== null && Date.parse(expiresAt) <= now;
    if (expired || left === 0) continue;
    available += left;
    // Only the grant the provider selected, usable right now, is offered for spending.
    if (
      block["eligible"] &&
      block["next_grant_id"] === id &&
      grant["usable_now"] === true &&
      grant["paused"] !== true &&
      !(cooldown > now)
    ) {
      const clears = Array.isArray(grant["clears"])
        ? grant["clears"].filter((entry) => typeof entry === "string")
        : [];
      credits.push({
        id,
        title: stringOrNull(grant["label"]) ?? "Claude limit reset",
        window: clears.length === 0 ? null : clears.join(", "),
        expiresAt,
      });
    }
  }
  return { kind: "answered", resets: { available, credits } };
}

function juniper(block: Record<string, unknown>): ClaudeProgramRead {
  if (typeof block["eligible"] !== "boolean") return failed("malformed_response");
  const usable = block["eligible"] && block["arm"] === "reset" && block["available"] === true;
  return {
    kind: "answered",
    resets: {
      available: usable ? 1 : 0,
      credits: usable
        ? [
            {
              id: JUNIPER,
              title: "Claude session limit reset",
              window: "5h",
              expiresAt: stringOrNull(block["weekly_resets_at"]),
            },
          ]
        : [],
    },
  };
}

export function parseClaudeResets(
  program: ClaudeProgram,
  status: number,
  json: unknown,
  now: number,
): ClaudeProgramRead {
  if (NOT_OFFERED.has(status)) return { kind: "not-offered" };
  if (status < 200 || status >= 300) return failed(spendFailure(status));
  const raw = record(json);
  if (!raw) return failed("malformed_response");
  const block = raw[program];
  if (block === undefined || block === null) return { kind: "unknown" };
  const parsed = record(block);
  if (!parsed) return failed("malformed_response");
  return program === CEDAR ? cedar(parsed, now) : juniper(parsed);
}

function spendFailure(status: number): string {
  if (status === 401 || status === 403) return "auth_error";
  return status === 429 ? "rate_limited" : `http_${status}`;
}

const ALIASES: Readonly<Record<string, string>> = {
  already_used: "already_redeemed",
  not_limited: "nothing_to_reset",
};

/** Failures are `auth_error | rate_limited | http_N | malformed_response` or an unknown result code. */
export function parseClaudeSpend(status: number, json: unknown): SpendParse {
  if (status < 200 || status >= 300) return { failure: spendFailure(status) };
  const result = record(json)?.["result"];
  if (typeof result !== "string" || result.trim() === "") return { failure: "malformed_response" };
  const code = result.trim();
  return spendResult(ALIASES[code] ?? code);
}

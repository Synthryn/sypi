/**
 * sypi-doctor/probes-auth — credentials/auth domain: per-provider validity,
 * OAuth expiry, and background-LLM (cheap query) reachability plus its
 * recent-failure ring. All pure, reading only the injected `AuthMap`/`now`.
 */
import {
  credentialValid,
  resolveCheapProvider,
  type AuthMap,
  type CheapProvider,
  type CheapQueryFailure,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  formatDuration,
  type Health,
  type ProbeResult,
  type StateHealth,
} from "./probes-shared.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// auth — per-provider validity + OAuth expiry
// ---------------------------------------------------------------------------

export interface AuthRow {
  readonly provider: string;
  readonly valid: boolean;
  readonly note: string;
}

function authNote(value: unknown, now: number): { valid: boolean; note: string } {
  const valid = credentialValid(value, now);
  if (!isRecord(value)) return { valid, note: "malformed entry" };
  const type = value["type"];
  if (type === "api_key") {
    return { valid, note: valid ? "api key" : "api key missing" };
  }
  if (type === "oauth") {
    if (typeof value["access"] !== "string" || value["access"] === "") {
      return { valid: false, note: "oauth, no access token" };
    }
    const expires = value["expires"];
    const hasRefresh = typeof value["refresh"] === "string" && value["refresh"] !== "";
    if (typeof expires === "number") {
      if (expires > now)
        return { valid, note: `oauth, expires in ${formatDuration(expires - now)}` };
      return hasRefresh
        ? { valid, note: "oauth, access expired — refreshes on use" }
        : { valid: false, note: "oauth, expired and no refresh token" };
    }
    return { valid, note: hasRefresh ? "oauth, refreshable" : "oauth" };
  }
  return {
    valid,
    note: typeof type === "string" ? `unknown type "${type}"` : "unknown credential",
  };
}

export function authRows(auth: AuthMap, now: number): AuthRow[] {
  return Object.keys(auth)
    .toSorted()
    .map((provider) => {
      const { valid, note } = authNote(auth[provider], now);
      return { provider, valid, note };
    });
}

export function probeAuth(auth: AuthMap, now: number, store: StateHealth = "ok"): ProbeResult {
  // An unreadable store yields no rows, which reads identically to a box nobody
  // has signed in on — so the file's state has to be reported, not inferred.
  if (store === "corrupt") {
    return {
      id: "auth",
      title: "provider auth",
      health: "fail",
      summary: "auth.json is CORRUPT — stored credentials cannot be read",
      detail: [
        "the credentials may still be intact; nothing here says they are gone",
        "next: repair auth.json, or remove it and sign in again",
      ],
    };
  }
  const rows = authRows(auth, now);
  if (rows.length === 0) {
    return {
      id: "auth",
      title: "provider auth",
      health: "warn",
      summary: "no credentials in auth.json (run the provider OAuth logins on this box)",
      detail: [],
    };
  }
  const validCount = rows.filter((r) => r.valid).length;
  const health: Health = validCount === 0 ? "fail" : validCount < rows.length ? "warn" : "ok";
  return {
    id: "auth",
    title: "provider auth",
    health,
    summary: `${validCount}/${rows.length} providers valid`,
    detail: rows.map((r) =>
      r.valid
        ? `${r.provider} — ${r.note}`
        : `${r.provider} — ${r.note} [INVALID] — sign in again or replace its credential`,
    ),
  };
}

// ---------------------------------------------------------------------------
// cheapQuery reachability + recent failure ring
// ---------------------------------------------------------------------------

export function probeCheapQuery(
  auth: AuthMap,
  now: number,
  catalog: readonly CheapProvider[],
): ProbeResult {
  const provider = resolveCheapProvider(auth, now, catalog);
  if (provider !== undefined) {
    return {
      id: "cheap-query",
      title: "background LLM (capture/dream)",
      health: "ok",
      summary: `reachable via ${provider.authKey}`,
      detail: [`model ${provider.model}`],
    };
  }
  return {
    id: "cheap-query",
    title: "background LLM (capture/dream)",
    health: "warn",
    summary: "no cheap provider authed — offline capture/dream passes will no-op",
    detail: [
      `tried: ${catalog.map((c) => c.authKey).join(", ")}`,
      "next: sign in to one listed provider or leave background passes disabled",
    ],
  };
}

const FAILURE_DETAIL_CAP = 5;

export function probeCheapFailures(
  failures: readonly CheapQueryFailure[],
  now: number,
): ProbeResult {
  if (failures.length === 0) {
    return {
      id: "cheap-failures",
      title: "background LLM failures",
      health: "ok",
      summary: "none recorded this session",
      detail: [],
    };
  }
  const newestFirst = failures.toReversed();
  const detail = newestFirst
    .slice(0, FAILURE_DETAIL_CAP)
    .map((f) => `${f.provider}: ${f.reason} (${formatDuration(now - f.timestamp)} ago)`);
  return {
    id: "cheap-failures",
    title: "background LLM failures",
    health: "warn",
    summary: `${failures.length} recent failure(s) — a background pass silently produced nothing`,
    detail,
  };
}

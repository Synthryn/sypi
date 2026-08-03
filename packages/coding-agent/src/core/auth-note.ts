import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface AuthNoteProvider {
  readonly authKey: string;
  readonly label: string;
}

export const AUTH_NOTE_PROVIDERS: readonly AuthNoteProvider[] = [
  { authKey: "anthropic", label: "anthropic" },
  { authKey: "kimi-coding", label: "kimi" },
  { authKey: "minimax", label: "minimax" },
  { authKey: "xai", label: "xai" },
  { authKey: "openrouter", label: "openrouter" },
];

export const AUTH_NOTE_EXPIRY_WINDOW_MS = 15 * 60 * 1000;

export interface AuthExpiryFlag {
  readonly label: string;
  readonly state: "expired" | "expiring";
  readonly msLeft: number;
}

export interface AuthNoteReport {
  readonly authed: readonly string[];
  readonly total: number;
  readonly expiring: readonly AuthExpiryFlag[];
}

type AuthStore = Readonly<Record<string, unknown>>;

function readAuthStore(path: string): AuthStore {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return parsed as AuthStore;
  } catch {
    return {};
  }
}

function credentialValid(credential: unknown, now: number): boolean {
  if (typeof credential !== "object" || credential === null) return false;
  const record = credential as Record<string, unknown>;
  if (record["type"] === "api_key") {
    return typeof record["key"] === "string" && record["key"] !== "";
  }
  if (record["type"] !== "oauth") return false;
  if (typeof record["access"] !== "string" || record["access"] === "") return false;
  return (
    (typeof record["expires"] === "number" && record["expires"] > now) ||
    (typeof record["refresh"] === "string" && record["refresh"] !== "")
  );
}

function oauthExpiry(credential: unknown): number | undefined {
  if (typeof credential !== "object" || credential === null) return undefined;
  const record = credential as Record<string, unknown>;
  return record["type"] === "oauth" && typeof record["expires"] === "number"
    ? record["expires"]
    : undefined;
}

export function probeAuthNote(
  auth: AuthStore,
  now: number,
  window: number = AUTH_NOTE_EXPIRY_WINDOW_MS,
  providers: readonly AuthNoteProvider[] = AUTH_NOTE_PROVIDERS,
): AuthNoteReport {
  const authed: string[] = [];
  const expiring: AuthExpiryFlag[] = [];
  for (const provider of providers) {
    const credential = auth[provider.authKey];
    if (credentialValid(credential, now)) authed.push(provider.label);
    const expires = oauthExpiry(credential);
    if (expires !== undefined && expires <= now + window) {
      expiring.push({
        label: provider.label,
        state: expires <= now ? "expired" : "expiring",
        msLeft: expires - now,
      });
    }
  }
  return { authed, total: providers.length, expiring };
}

function minutesLeft(msLeft: number): number {
  return Math.max(0, Math.round(msLeft / 60_000));
}

export function formatAuthNote(report: AuthNoteReport): string | undefined {
  if (report.authed.length === 0 && report.expiring.length === 0) return undefined;
  const authenticated =
    report.authed.length > 0
      ? `authed: ${report.authed.join(", ")} (of ${report.total})`
      : `no providers authed (of ${report.total})`;
  const expiry = report.expiring.map((flag) =>
    flag.state === "expired"
      ? `${flag.label} expired`
      : `${flag.label} in ~${minutesLeft(flag.msLeft)}m`,
  );
  return `auth: ${[authenticated, expiry.length > 0 ? `expiring: ${expiry.join(", ")}` : undefined].filter((part): part is string => part !== undefined).join("; ")}`;
}

export function formatAuthExpiryBanner(report: AuthNoteReport): string | undefined {
  if (report.expiring.length === 0) return undefined;
  const items = report.expiring
    .map((flag) =>
      flag.state === "expired"
        ? `${flag.label} (expired)`
        : `${flag.label} (~${minutesLeft(flag.msLeft)}m left)`,
    )
    .join(", ");
  return `auth: credentials expiring: ${items}; re-auth to avoid a mid-session failure`;
}

export function readAuthNote(agentDir: string, now: number = Date.now()): AuthNoteReport {
  return probeAuthNote(readAuthStore(join(agentDir, "auth.json")), now);
}

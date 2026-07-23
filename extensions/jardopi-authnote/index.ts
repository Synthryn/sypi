/**
 * jardopi-authnote: multi-machine auth surfacing.
 *
 * OAuth tokens live per-box in Pi's `auth.json` and do NOT sync (chezmoi carries
 * config, not secrets), so the set of providers you can actually reach differs
 * from machine to machine. Two silent failure modes follow: the model burns a
 * turn routing to a provider that isn't authed here (dead-route waste), and a
 * token that looked fine at login expires mid-session (auth face-plant).
 *
 * At session_start this reads Pi's auth store (via core, never a provider
 * extension, L1) and:
 *   - injects a one-line auth-reality note into the model's context naming which
 *     known providers are usable on THIS box (display:false: it steers routing,
 *     it does not clutter the transcript);
 *   - notifies the user when an OAuth token is expired or expiring soon, the
 *     actionable half that warrants a visible banner and a re-auth.
 * Token-free and best-effort: it reads one local JSON file, makes no network
 * call, and never throws into session start. L2: a session_start hook, no tool.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type AuthMap, credentialValid, readAuthMap } from "../../core/llm-child.ts";

export interface ProviderSpec {
  readonly authKey: string;
  readonly label: string;
}

/**
 * The known providers, keyed by their auth.json entry. Mirrors core's cheapest-
 * first catalog plus Anthropic (the subscription provider that catalog omits).
 * Kept local; a drifted entry here only under/over-reports the note, never
 * breaks anything, and this extension must not import a provider ext (L1).
 */
export const AUTH_PROVIDERS: readonly ProviderSpec[] = [
  { authKey: "anthropic", label: "anthropic" },
  { authKey: "kimi-coding", label: "kimi" },
  { authKey: "minimax", label: "minimax" },
  { authKey: "xai", label: "xai" },
  { authKey: "openrouter", label: "openrouter" },
];

/** Default "expiring soon" horizon: flag an OAuth token within 15 min of expiry. */
export const DEFAULT_EXPIRY_WINDOW_MS = 15 * 60 * 1000;

export type ExpiryState = "expired" | "expiring";

export interface ExpiryFlag {
  readonly label: string;
  readonly state: ExpiryState;
  /** Milliseconds until expiry; `<= 0` once expired. */
  readonly msLeft: number;
}

export interface AuthReport {
  readonly authed: readonly string[];
  /** How many providers were probed (the "of N" denominator). */
  readonly total: number;
  readonly expiring: readonly ExpiryFlag[];
}

function oauthExpiry(entry: unknown): number | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const record = entry as Record<string, unknown>;
  if (record["type"] !== "oauth") return undefined;
  const expires = record["expires"];
  return typeof expires === "number" ? expires : undefined;
}

/**
 * Classify every known provider against the auth store. "Usable" reuses core's
 * `credentialValid`, so the note matches what routing can actually reach; the
 * expiry scan is independent, so a dying token is surfaced either way.
 */
export function probeAuth(
  auth: AuthMap,
  now: number,
  window: number = DEFAULT_EXPIRY_WINDOW_MS,
  providers: readonly ProviderSpec[] = AUTH_PROVIDERS,
): AuthReport {
  const authed: string[] = [];
  const expiring: ExpiryFlag[] = [];
  for (const provider of providers) {
    const entry = auth[provider.authKey];
    if (credentialValid(entry, now)) authed.push(provider.label);
    const expires = oauthExpiry(entry);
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

/** One expiry flag as a note phrase: "anthropic expired" / "anthropic in ~8m". */
function expiryPhrase(flag: ExpiryFlag): string {
  return flag.state === "expired"
    ? `${flag.label} expired`
    : `${flag.label} in ~${minutesLeft(flag.msLeft)}m`;
}

/**
 * The model-facing one-liner, or undefined when there is nothing to say (no
 * usable provider AND no expiry concern). Names only the usable providers,
 * then appends any expiry concern so routing sees the whole picture at once.
 */
export function formatNote(report: AuthReport): string | undefined {
  if (report.authed.length === 0 && report.expiring.length === 0) return undefined;
  const parts: string[] = [
    report.authed.length > 0
      ? `authed: ${report.authed.join(", ")} (of ${report.total})`
      : `no providers authed (of ${report.total})`,
  ];
  if (report.expiring.length > 0) {
    parts.push(`expiring: ${report.expiring.map(expiryPhrase).join(", ")}`);
  }
  return `Provider auth on this machine — ${parts.join("; ")}.`;
}

/**
 * The user-facing expiry banner, or undefined when no token is timing out. This
 * is the actionable half (re-auth), so it goes to a visible notification rather
 * than to silent context.
 */
export function formatExpiryBanner(report: AuthReport): string | undefined {
  if (report.expiring.length === 0) return undefined;
  const items = report.expiring
    .map((flag) =>
      flag.state === "expired"
        ? `${flag.label} (expired)`
        : `${flag.label} (~${minutesLeft(flag.msLeft)}m left)`,
    )
    .join(", ");
  return `Auth expiring on this machine: ${items} — re-auth to avoid a mid-session failure.`;
}

const NOTE_TYPE = "jardopi-authnote";

export default function (pi: ExtensionAPI): void {
  pi.on("session_start", (_event, ctx) => {
    try {
      const report = probeAuth(readAuthMap(), Date.now());
      const note = formatNote(report);
      if (note !== undefined) {
        pi.sendMessage({
          customType: NOTE_TYPE,
          content: note,
          display: false,
          details: undefined,
        });
      }
      const banner = formatExpiryBanner(report);
      if (banner !== undefined) ctx.ui.notify(banner, "warning");
    } catch {
      // Best-effort surfacing; a bad auth store must never break session start.
    }
  });
}

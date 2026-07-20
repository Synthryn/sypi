/**
 * jardopi-notify/config — read the extension's tunables off the active profile.
 *
 * The knobs live under a `notify` key in the profile JSON. Core's `Profile` type
 * does not (strictly) validate that key, so we read it defensively via core's
 * `readExtConfig`: each field is coerced one at a time, an absent value takes the
 * code default silently, and a PRESENT-but-invalid value takes the default AND
 * fires a one-shot warning (wired to `ctx.ui.notify` by the caller) so a mistyped
 * setting is surfaced, never silently ignored. A broken profile never fires
 * spurious pushes: the safe defaults win (local banner on, ntfy off).
 *
 * The ntfy bearer TOKEN is deliberately NOT part of this config — it is a secret
 * and lives in the OS keyring (see `secrets.ts`), never the profile JSON (T-276).
 * The only place this module touches the token is the one-time migration seam
 * (`readLegacyNtfyToken` / `stripNtfyToken`) that lifts a legacy plaintext token
 * out of the profile and into the keyring.
 */
import {
  activeProfile,
  type ConfigCoercer,
  type ConfigCoercers,
  type Profile,
  readExtConfig,
  type ReadExtConfigOptions,
  readProfile,
  writeProfile,
} from "../../core/index.ts";

/** Optional ntfy phone-push target (off unless explicitly enabled). The bearer
 *  token is a secret and is NOT here — it lives in the OS keyring (T-276). */
export interface NtfyConfig {
  /** Master switch for the HTTPS push; default OFF (local banner is the default). */
  enabled: boolean;
  /** Base server URL; default the public `https://ntfy.sh`. */
  server: string;
  /** Topic (channel) the push posts to; empty disables the push even when enabled. */
  topic: string;
  /** Optional ntfy Priority header value (e.g. "high"); empty omits it. */
  priority: string;
}

/** Fully-resolved notify tunables (every field defaulted). */
export interface NotifyConfig {
  /** Master switch for the local desktop banner; default ON. */
  enabled: boolean;
  /** Only turns that ran at least this many seconds notify; short turns stay silent. */
  minSeconds: number;
  /** Optional phone push. */
  ntfy: NtfyConfig;
}

/** The top-level `notify` fields (the nested `ntfy` block is resolved separately). */
interface NotifyTop {
  enabled: boolean;
  minSeconds: number;
}

const NOTIFY_TOP_DEFAULTS: NotifyTop = { enabled: true, minSeconds: 30 };

const NTFY_DEFAULTS: NtfyConfig = {
  enabled: false,
  server: "https://ntfy.sh",
  topic: "",
  priority: "",
};

export const DEFAULT_CONFIG: NotifyConfig = {
  enabled: NOTIFY_TOP_DEFAULTS.enabled,
  minSeconds: NOTIFY_TOP_DEFAULTS.minSeconds,
  ntfy: NTFY_DEFAULTS,
};

const coerceBool: ConfigCoercer<boolean> = (raw) => (typeof raw === "boolean" ? raw : undefined);
const coerceStr: ConfigCoercer<string> = (raw) => (typeof raw === "string" ? raw : undefined);
const coerceSeconds: ConfigCoercer<number> = (raw) =>
  typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;

const NOTIFY_TOP_COERCERS: ConfigCoercers<NotifyTop> = {
  enabled: coerceBool,
  minSeconds: coerceSeconds,
};

const NTFY_COERCERS: ConfigCoercers<NtfyConfig> = {
  enabled: coerceBool,
  server: coerceStr,
  topic: coerceStr,
  priority: coerceStr,
};

/** A one-shot warn callback, wired to `ctx.ui.notify(message, "warning")` by the caller. */
export type OnBadKey = (message: string, key: string) => void;

/** Build the `readExtConfig` options, including `onBadKey` only when supplied. */
function extOpts(scope: string, onBadKey: OnBadKey | undefined): ReadExtConfigOptions {
  return { scope, ...(onBadKey !== undefined ? { onBadKey } : {}) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The raw `notify` object off the active profile, or undefined when there is none. */
function readNotifyBlock(cwd: string): unknown {
  const profile = readProfile(activeProfile(cwd));
  if (profile === undefined) return undefined;
  return (profile as unknown as { notify?: unknown }).notify;
}

/**
 * Read the active profile's `notify` config, one key at a time. Any absent field
 * takes its code default silently; a present-but-invalid field takes the default
 * and (when `onBadKey` is given) fires a one-shot warning. Never reads the ntfy
 * token — that is a keyring secret (T-276).
 */
export function readNotifyConfig(cwd: string, onBadKey?: OnBadKey): NotifyConfig {
  const raw = readNotifyBlock(cwd);
  const top = readExtConfig(
    raw,
    NOTIFY_TOP_COERCERS,
    NOTIFY_TOP_DEFAULTS,
    extOpts("notify", onBadKey),
  );
  const ntfyRaw = isRecord(raw) ? raw["ntfy"] : undefined;
  const ntfy = readExtConfig(
    ntfyRaw,
    NTFY_COERCERS,
    NTFY_DEFAULTS,
    extOpts("notify.ntfy", onBadKey),
  );
  return { enabled: top.enabled, minSeconds: top.minSeconds, ntfy };
}

/**
 * The one-time migration read: a legacy plaintext `notify.ntfy.token` still sitting
 * in the profile, or undefined when there is none. This is the ONLY path that reads
 * the token from the profile — steady-state reads never do (T-276). Once migrated
 * into the keyring, `stripNtfyToken` removes it here so this returns undefined next.
 */
export function readLegacyNtfyToken(cwd: string): string | undefined {
  const raw = readNotifyBlock(cwd);
  if (!isRecord(raw)) return undefined;
  const ntfy = raw["ntfy"];
  if (!isRecord(ntfy)) return undefined;
  const token = ntfy["token"];
  return typeof token === "string" && token !== "" ? token : undefined;
}

/**
 * Remove a migrated `notify.ntfy.token` from the profile file, preserving every
 * other key. Best-effort: an unwritable profile is swallowed (the keyring copy
 * already wins on read, so the orphaned plaintext is harmless) so migration never
 * breaks the turn.
 */
export function stripNtfyToken(cwd: string): void {
  const name = activeProfile(cwd);
  const profile = readProfile(name);
  if (profile === undefined) return;
  const record = profile as unknown as Record<string, unknown>;
  const notify = record["notify"];
  if (!isRecord(notify)) return;
  const ntfy = notify["ntfy"];
  if (!isRecord(ntfy) || !("token" in ntfy)) return;
  const nextNtfy: Record<string, unknown> = { ...ntfy };
  delete nextNtfy["token"];
  const next = { ...record, notify: { ...notify, ntfy: nextNtfy } } as unknown as Profile;
  try {
    writeProfile(next);
  } catch {
    // Profile unwritable (permissions, a race with a live edit) — the token is
    // already in the keyring and wins on read, so the leftover plaintext is inert.
    // A notification must never error the turn.
  }
}

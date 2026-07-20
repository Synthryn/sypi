/**
 * jardopi-notify/config — read the extension's tunables off the active profile.
 *
 * The knobs live under a `notify` key in the profile JSON. Core's `Profile`
 * type does not (yet) declare that key, so we read it defensively: the profile
 * object is narrowed to `unknown`, its `notify` sub-object validated against a
 * local Typebox schema, and anything missing or malformed falls back to the
 * code defaults. No new command — every switch is a profile setting, where the
 * rest of jardopi's tunables live. A broken profile never fires spurious pushes:
 * on any parse/shape failure the safe defaults win (local banner on, ntfy off).
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { activeProfile, readProfile } from "../../core/index.ts";

/** Optional ntfy phone-push target (off unless explicitly enabled). */
export interface NtfyConfig {
  /** Master switch for the HTTPS push; default OFF (local banner is the default). */
  enabled: boolean;
  /** Base server URL; default the public `https://ntfy.sh`. */
  server: string;
  /** Topic (channel) the push posts to; empty disables the push even when enabled. */
  topic: string;
  /** Optional bearer token for a protected topic; empty means no auth header. */
  token: string;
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

export const DEFAULT_CONFIG: NotifyConfig = {
  enabled: true,
  minSeconds: 30,
  ntfy: {
    enabled: false,
    server: "https://ntfy.sh",
    topic: "",
    token: "",
    priority: "",
  },
};

const NTFY_SCHEMA = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
  server: Type.Optional(Type.String()),
  topic: Type.Optional(Type.String()),
  token: Type.Optional(Type.String()),
  priority: Type.Optional(Type.String()),
});

const NOTIFY_SCHEMA = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
  minSeconds: Type.Optional(Type.Number()),
  ntfy: Type.Optional(NTFY_SCHEMA),
});

/** The subset of profile fields this extension reads (core's Profile omits `notify`). */
type RawNtfy = {
  enabled?: boolean;
  server?: string;
  topic?: string;
  token?: string;
  priority?: string;
};
type RawNotify = {
  enabled?: boolean;
  minSeconds?: number;
  ntfy?: RawNtfy;
};

function resolveNtfy(raw: RawNtfy | undefined): NtfyConfig {
  const base = DEFAULT_CONFIG.ntfy;
  if (raw === undefined) return base;
  return {
    enabled: raw.enabled ?? base.enabled,
    server: raw.server ?? base.server,
    topic: raw.topic ?? base.topic,
    token: raw.token ?? base.token,
    priority: raw.priority ?? base.priority,
  };
}

/** Merge a validated raw config over the defaults, dropping `undefined` fields. */
export function resolveConfig(raw: RawNotify | undefined): NotifyConfig {
  if (raw === undefined) return DEFAULT_CONFIG;
  return {
    enabled: raw.enabled ?? DEFAULT_CONFIG.enabled,
    minSeconds: raw.minSeconds ?? DEFAULT_CONFIG.minSeconds,
    ntfy: resolveNtfy(raw.ntfy),
  };
}

/**
 * Read the active profile's `notify` config, validated. Any read/parse/shape
 * failure yields the defaults — a broken profile never turns the banner into a
 * push nor spams a turn.
 */
export function readNotifyConfig(cwd: string): NotifyConfig {
  const profile = readProfile(activeProfile(cwd));
  if (profile === undefined) return DEFAULT_CONFIG;
  const raw = (profile as unknown as { notify?: unknown }).notify;
  if (raw === undefined) return DEFAULT_CONFIG;
  if (!Check(NOTIFY_SCHEMA, raw)) return DEFAULT_CONFIG;
  return resolveConfig(raw as RawNotify);
}

/**
 * sypi-notify/config: read the extension's tunables off the active profile.
 *
 * The knobs live under a `notify` key core's `Profile` type does not strictly
 * validate, so each field is coerced defensively via `readExtConfig`: absent
 * takes the code default silently, present-but-invalid takes the default and
 * fires a one-shot warning. Phone-push configuration is intentionally ignored:
 * local desktop notifications never need external credentials.
 */
import {
  type ConfigCoercer,
  type ConfigCoercers,
  readExtConfig,
  type ReadExtConfigOptions,
  resolveProfile,
} from "../../core/profile.ts";

/** Fully-resolved notify tunables (every field defaulted). */
export interface NotifyConfig {
  /** Master switch for the local desktop banner; default ON. */
  enabled: boolean;
  /** Only turns that ran at least this many seconds notify; short turns stay silent. */
  minSeconds: number;
}

const NOTIFY_DEFAULTS: NotifyConfig = { enabled: true, minSeconds: 30 };

export const DEFAULT_CONFIG: NotifyConfig = NOTIFY_DEFAULTS;

const coerceBool: ConfigCoercer<boolean> = (raw) => (typeof raw === "boolean" ? raw : undefined);
const coerceSeconds: ConfigCoercer<number> = (raw) =>
  typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;

const NOTIFY_COERCERS: ConfigCoercers<NotifyConfig> = {
  enabled: coerceBool,
  minSeconds: coerceSeconds,
};

/** A one-shot warn callback, wired to `ctx.ui.notify(message, "warning")` by the caller. */
export type OnBadKey = (message: string, key: string) => void;

/** Build the `readExtConfig` options, including `onBadKey` only when supplied. */
function extOpts(scope: string, onBadKey: OnBadKey | undefined): ReadExtConfigOptions {
  return { scope, ...(onBadKey !== undefined ? { onBadKey } : {}) };
}

/** The raw `notify` object off the active profile, or undefined when there is none. */
function readNotifyBlock(cwd: string, projectTrusted = false): unknown {
  const profile = resolveProfile(cwd, projectTrusted);
  if (profile === undefined) return undefined;
  return (profile as unknown as { notify?: unknown }).notify;
}

/** A present-but-invalid field takes the default and (when `onBadKey` is given)
 * fires a one-shot warning. Unknown fields, including retired phone-push
 * credentials, are ignored. */
export function readNotifyConfig(
  cwd: string,
  onBadKey?: OnBadKey,
  projectTrusted = false,
): NotifyConfig {
  const raw = readNotifyBlock(cwd, projectTrusted);
  const config = readExtConfig(raw, NOTIFY_COERCERS, NOTIFY_DEFAULTS, extOpts("notify", onBadKey));
  return { enabled: config.enabled, minSeconds: config.minSeconds };
}

/**
 * Accounts the runtime holds back because a provider said an account-wide usage window is
 * exhausted. A pause exists only while the provider-stated reset time (`resetsAt`) is in the
 * future; the runtime resumes by itself at `resumeAt`, which is `resetsAt` plus a small random
 * delay so several runtimes do not hit the provider in the same second. Nothing here switches
 * account, provider or billing: queued work for the account simply waits.
 *
 * Additive contract: clients ignore notifications and methods they do not know, and the runtime
 * serves a client that never asks.
 *
 * - notification `runtime.subscription.pause` carries `SubscriptionPauseEvent` (the full set, so a
 *   replayed or missed one is harmless);
 * - request `client.subscription.state` -> `{ pauses }`;
 * - requests `client.subscription.resume` / `client.subscription.cancel` with `{ key }`.
 */
export interface SubscriptionPauseView {
  /** Opaque, stable while the pause lasts; pass it back to resume or cancel. */
  readonly key: string;
  readonly provider: string;
  readonly accountId: string;
  readonly plan: string | null;
  /** The account-wide window that is exhausted, e.g. `5h`. */
  readonly window: string;
  readonly pausedAt: string;
  readonly resetsAt: string;
  readonly resumeAt: string;
}

export interface SubscriptionPauseEvent {
  readonly type: "subscription.pause";
  readonly pauses: readonly SubscriptionPauseView[];
}

const MAX_PAUSES = 32;
const SHORT = 256;

function iso(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}
function text(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= SHORT;
}

/** Validates an untrusted pause list (for example one received over RPC); undefined when invalid. */
export function parseSubscriptionPauses(
  value: unknown,
): readonly SubscriptionPauseView[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_PAUSES) return undefined;
  const pauses: SubscriptionPauseView[] = [];
  for (const item of value as unknown[]) {
    const raw = item as Record<string, unknown> | null;
    if (
      raw === null ||
      typeof raw !== "object" ||
      Object.keys(raw).length !== 8 ||
      !text(raw["key"]) ||
      !text(raw["provider"]) ||
      !text(raw["accountId"]) ||
      (raw["plan"] !== null && !text(raw["plan"])) ||
      !text(raw["window"]) ||
      !iso(raw["pausedAt"]) ||
      !iso(raw["resetsAt"]) ||
      !iso(raw["resumeAt"])
    )
      return undefined;
    pauses.push({
      key: raw["key"],
      provider: raw["provider"],
      accountId: raw["accountId"],
      plan: raw["plan"],
      window: raw["window"],
      pausedAt: raw["pausedAt"],
      resetsAt: raw["resetsAt"],
      resumeAt: raw["resumeAt"],
    });
  }
  return pauses;
}

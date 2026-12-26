import type { ProviderLimits } from "../../../protocol/src/provider-limits.ts";
import type {
  SubscriptionPauseEvent,
  SubscriptionPauseView,
} from "../../../protocol/src/subscription-pause.ts";

import { limitsFromHeaders } from "../providers/_shared/header-limits.ts";
import { OWN_LIMIT_HEADER } from "../providers/_shared/transient-retry.ts";

export interface PauseClock {
  now(): number;
  setTimeout(run: () => void, milliseconds: number): unknown;
  clearTimeout(timer: unknown): void;
}

const SYSTEM_CLOCK: PauseClock = {
  now: () => Date.now(),
  setTimeout: (run, milliseconds) => {
    const timer = setTimeout(run, milliseconds);
    timer.unref();
    return timer;
  },
  clearTimeout: (timer) => clearTimeout(timer as NodeJS.Timeout),
};

/** `setTimeout` fires immediately above this; longer waits are re-armed in steps. */
const MAX_TIMER_MS = 2 ** 31 - 1;
const DEFAULT_RESUME_JITTER_MS = 15_000;
const MAX_RESUME_JITTER_MS = 600_000;
const MAX_BACKOFF_STEPS = 16;
const MAX_BACKOFF_SECONDS = 86_400;
/** Waits after consecutive rate limits that state no reset time; the last step repeats. */
const DEFAULT_UNSTATED_BACKOFF_SECONDS: readonly number[] = [30, 120, 600];

export class SubscriptionPauseCancelled extends Error {
  constructor() {
    super("The paused subscription was cancelled; the request was not sent");
  }
}

/**
 * The limits one reply states. A subscription's 429 without a stated wait takes the account's next
 * backoff step; an API key's holds only the request that met it, so the reply is marked instead.
 */
export function limitsOfReply(
  pause: SubscriptionPause,
  account: { readonly provider: string; readonly accountId: string },
  reply: Response,
  billing: NonNullable<ProviderLimits["billing"]>,
): ProviderLimits | undefined {
  const { provider, accountId } = account;
  return limitsFromHeaders({
    provider,
    accountId,
    headers: reply.headers,
    status: reply.status,
    now: Date.now(),
    billing,
    unstatedWaitMs: () => {
      if (billing === "subscription") return pause.unstatedWaitMs(provider, accountId);
      reply.headers.set(OWN_LIMIT_HEADER, "1");
      return undefined;
    },
  });
}

interface Waiter {
  resolve(): void;
  reject(reason: unknown): void;
}
interface Pause {
  readonly view: SubscriptionPauseView;
  timer: unknown;
  readonly waiters: Set<Waiter>;
}

interface SubscriptionPauseOptions {
  readonly clock?: PauseClock;
  /** Largest random delay added to the provider's reset time; 0 resumes exactly at reset. */
  readonly jitterMs?: number;
  /** Uniform in [0, 1); injectable for tests. */
  readonly random?: () => number;
  /** Seconds to wait after each consecutive rate limit without a stated reset; empty never pauses. */
  readonly unstatedBackoffSeconds?: readonly number[];
}

let autoWait = true;

/**
 * Whether an exhausted usage window or a rate limit holds requests until it resets. Off, the request
 * fails with the provider's rejection and the person decides. Set once at start.
 */
export function setSubscriptionAutoWait(enabled: boolean): void {
  autoWait = enabled;
}

/**
 * Holds provider requests for one account while a provider-stated usage window is exhausted, and
 * releases them at the reset time or on a manual resume, or fails them on cancel. A pause needs a
 * reset time: a provider-stated one, a `retry-after`, or, for a rate limit that states neither, the
 * next step of the backoff schedule. An exhausted usage window with no `resetsAt` never pauses by
 * itself.
 */
export class SubscriptionPause {
  readonly #clock: PauseClock;
  readonly #random: () => number;
  #jitterMs = DEFAULT_RESUME_JITTER_MS;
  #backoff: readonly number[] = DEFAULT_UNSTATED_BACKOFF_SECONDS;
  /** Consecutive rate limits per account that stated no reset; a success clears the count. */
  readonly #streaks = new Map<string, number>();
  readonly #pauses = new Map<string, Pause>();
  readonly #listeners = new Set<(event: SubscriptionPauseEvent) => void>();

  constructor(options: SubscriptionPauseOptions = {}) {
    this.#clock = options.clock ?? SYSTEM_CLOCK;
    this.#random = options.random ?? Math.random;
    if (options.jitterMs !== undefined) this.setJitter(options.jitterMs);
    if (options.unstatedBackoffSeconds !== undefined)
      this.setUnstatedBackoff(options.unstatedBackoffSeconds);
  }

  /** Applies from the next rate limit on. */
  setUnstatedBackoff(seconds: readonly number[]): void {
    if (
      seconds.length > MAX_BACKOFF_STEPS ||
      seconds.some((step) => !Number.isInteger(step) || step < 1 || step > MAX_BACKOFF_SECONDS)
    )
      throw new RangeError("backoff schedule out of range");
    this.#backoff = [...seconds];
  }

  /**
   * Milliseconds to wait after a rate limit that stated no reset: the schedule step for this
   * account's run of such limits. Undefined when the schedule is empty (never pause on a guess).
   */
  unstatedWaitMs(provider: string, accountId: string): number | undefined {
    if (!autoWait || this.#backoff.length === 0) return undefined;
    const key = SubscriptionPause.keyOf(provider, accountId);
    const streak = this.#streaks.get(key) ?? 0;
    this.#streaks.set(key, streak + 1);
    return (this.#backoff[Math.min(streak, this.#backoff.length - 1)] ?? 0) * 1000;
  }

  /** A request got through: the next rate limit starts the schedule over. */
  succeeded(provider: string, accountId: string): void {
    this.#streaks.delete(SubscriptionPause.keyOf(provider, accountId));
  }

  /** Applies to pauses that start from now on. */
  setJitter(milliseconds: number): void {
    if (!Number.isFinite(milliseconds) || milliseconds < 0 || milliseconds > MAX_RESUME_JITTER_MS)
      throw new RangeError("resume jitter out of range");
    this.#jitterMs = milliseconds;
  }

  static keyOf(provider: string, accountId: string): string {
    return `${provider}\u0000${accountId}`;
  }

  /** Called with every changed limits record: starts, keeps or ends the pause of its account. */
  observe(limits: ProviderLimits): void {
    if (!autoWait) return;
    const key = SubscriptionPause.keyOf(limits.provider, limits.accountId);
    const now = this.#clock.now();
    const until = limits.blockedUntil === null ? Number.NaN : Date.parse(limits.blockedUntil);
    const current = this.#pauses.get(key);
    if (!(until > now)) {
      if (current) this.#end(key, "resolve");
      return;
    }
    if (current && Date.parse(current.view.resetsAt) === until) return;
    const window = limits.windows.find(
      (item) =>
        item.status === "exhausted" &&
        !item.id.includes(":") &&
        item.resetsAt !== null &&
        Date.parse(item.resetsAt) === until,
    );
    if (current) this.#clock.clearTimeout(current.timer);
    // An API key's rate limit ends when the provider says: jitter would only delay the retry.
    const jitter = limits.billing === "API billing" && window?.id === "retry" ? 0 : this.#jitterMs;
    const resumeAt = until + Math.floor(this.#random() * jitter);
    const pause: Pause = {
      view: {
        key,
        provider: limits.provider,
        accountId: limits.accountId,
        plan: limits.plan,
        window: window?.id ?? "unknown",
        pausedAt: current?.view.pausedAt ?? new Date(now).toISOString(),
        resetsAt: new Date(until).toISOString(),
        resumeAt: new Date(resumeAt).toISOString(),
      },
      timer: undefined,
      waiters: current?.waiters ?? new Set<Waiter>(),
    };
    this.#pauses.set(key, pause);
    this.#arm(pause, resumeAt);
    this.#emit();
  }

  /** Resolves at once for an account that is not paused; otherwise when it resumes. */
  gate(provider: string, accountId: string, signal?: AbortSignal): Promise<void> {
    const pause = this.#pauses.get(SubscriptionPause.keyOf(provider, accountId));
    if (!pause) return Promise.resolve();
    if (signal?.aborted) return Promise.reject(signal.reason);
    // The `lib` target predates Promise.withResolvers.
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        pause.waiters.delete(waiter);
        reject(signal?.reason);
      };
      const waiter: Waiter = {
        resolve: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        },
        reject: (reason) => {
          signal?.removeEventListener("abort", onAbort);
          reject(reason);
        },
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      pause.waiters.add(waiter);
    });
  }

  /** Lets the waiting requests go now. False when that account is not paused. */
  resume(key: string): boolean {
    return this.#end(key, "resolve");
  }

  /** Fails the waiting requests with `SubscriptionPauseCancelled`. False when not paused. */
  cancel(key: string): boolean {
    return this.#end(key, "reject");
  }

  pauses(): readonly SubscriptionPauseView[] {
    return [...this.#pauses.values()].map((pause) => pause.view);
  }

  onChange(listener: (event: SubscriptionPauseEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #arm(pause: Pause, resumeAt: number): void {
    const remaining = resumeAt - this.#clock.now();
    pause.timer = this.#clock.setTimeout(
      () => {
        if (this.#clock.now() >= resumeAt) this.#end(pause.view.key, "resolve");
        else this.#arm(pause, resumeAt);
      },
      Math.min(Math.max(remaining, 0), MAX_TIMER_MS),
    );
  }

  #end(key: string, outcome: "resolve" | "reject"): boolean {
    const pause = this.#pauses.get(key);
    if (!pause) return false;
    this.#clock.clearTimeout(pause.timer);
    this.#pauses.delete(key);
    for (const waiter of pause.waiters) {
      if (outcome === "resolve") waiter.resolve();
      else waiter.reject(new SubscriptionPauseCancelled());
    }
    this.#emit();
    return true;
  }

  #emit(): void {
    const event: SubscriptionPauseEvent = { type: "subscription.pause", pauses: this.pauses() };
    for (const listener of this.#listeners) listener(event);
  }
}

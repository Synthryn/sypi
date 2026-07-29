/**
 * sypi-diagnostics/limiter — the budget that runs before anything leaves.
 *
 * Bucket and breaker live in the state file, not in memory, so a process
 * crash-looping cannot reset its own allowance. Nothing retries and nothing
 * queues: over budget, in cooloff, or over size means the report is dropped.
 */
import type { DiagnosticsState } from "./config.ts";

export const BUCKET_CAPACITY = 12;
/** One token per quarter hour: a healthy install sends a handful of reports a day. */
export const REFILL_MS = 900_000;
export const BASE_COOLOFF_MS = 300_000;
export const MAX_COOLOFF_MS = 86_400_000;
/** Highest doubling of the cooloff, so the shift can never overflow. */
const MAX_BACKOFF_STEPS = 12;

/** In-memory bound on captured errors: past it, new captures are dropped, not queued. */
export const MAX_QUEUED_ERRORS = 32;
/** A serialized report above this is dropped rather than trimmed indefinitely. */
export const MAX_PAYLOAD_BYTES = 16_384;

export interface Budget {
  readonly tokens: number;
  readonly tokensAt: number;
  readonly failures: number;
  readonly cooloffUntil: number;
}

export function budgetOf(state: DiagnosticsState, now: number): Budget {
  return {
    tokens: state.tokens ?? BUCKET_CAPACITY,
    tokensAt: state.tokensAt ?? now,
    failures: state.failures ?? 0,
    cooloffUntil: state.cooloffUntil ?? 0,
  };
}

export function withBudget(state: DiagnosticsState, budget: Budget): DiagnosticsState {
  return {
    ...state,
    tokens: budget.tokens,
    tokensAt: budget.tokensAt,
    failures: budget.failures,
    cooloffUntil: budget.cooloffUntil,
  };
}

/**
 * Advance the bucket by whole refill intervals only, so the remainder of a
 * partly-elapsed interval carries forward instead of being rounded away.
 */
export function refill(budget: Budget, now: number): Budget {
  if (now <= budget.tokensAt) return budget;
  const earned = Math.floor((now - budget.tokensAt) / REFILL_MS);
  if (earned <= 0) return budget;
  return {
    ...budget,
    tokens: Math.min(BUCKET_CAPACITY, budget.tokens + earned),
    tokensAt: budget.tokensAt + earned * REFILL_MS,
  };
}

export function inCooloff(budget: Budget, now: number): boolean {
  return now < budget.cooloffUntil;
}

/** Take one token, or refuse. Refusal is final for this attempt — nothing is held back. */
export function consume(budget: Budget, now: number): { allowed: boolean; next: Budget } {
  const filled = refill(budget, now);
  if (filled.tokens < 1) return { allowed: false, next: filled };
  return { allowed: true, next: { ...filled, tokens: filled.tokens - 1 } };
}

/** Back off exponentially and stay backed off; the caller drops what it held. */
export function afterFailure(budget: Budget, now: number): Budget {
  const steps = Math.min(budget.failures, MAX_BACKOFF_STEPS);
  const wait = Math.min(MAX_COOLOFF_MS, BASE_COOLOFF_MS * 2 ** steps);
  return { ...budget, failures: budget.failures + 1, cooloffUntil: now + wait };
}

export function afterSuccess(budget: Budget): Budget {
  return { ...budget, failures: 0, cooloffUntil: 0 };
}

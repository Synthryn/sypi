/** One saved rate-limit reset an account can spend; fields the provider did not state are null. */
export interface SavedReset {
  id: string;
  title: string | null;
  window: string | null;
  expiresAt: string | null;
}

export interface SavedResets {
  available: number;
  credits: SavedReset[];
}

export const SPEND_OUTCOMES = [
  "reset",
  "already_redeemed",
  "no_credit",
  "nothing_to_reset",
] as const;
export type SpendOutcome = (typeof SPEND_OUTCOMES)[number];

/** A provider's spend answer: one of the four known outcomes, or the failure code it gave. */
export type SpendParse = { outcome: SpendOutcome } | { failure: string };

/** Any code outside the known outcomes is a failure, never a spend that worked. */
export function spendResult(code: string): SpendParse {
  const outcome = SPEND_OUTCOMES.find((known) => known === code);
  return outcome === undefined ? { failure: code } : { outcome };
}

export const stringOrNull = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

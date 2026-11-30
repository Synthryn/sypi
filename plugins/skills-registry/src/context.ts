import type { Act, Hit, Review } from "./cards.ts";
import type { Listing } from "./market.ts";

/** What the panel browses: the installed skills and configured sources, or the public index. */
export type Mode = "mine" | "market" | "trending";

export interface Detail {
  readonly listing: Listing;
  /** The start of the skill's SKILL.md when the index could send it; empty otherwise. */
  readonly preview: string;
  readonly note: string;
}

export interface Context {
  queue: Promise<unknown>;
  viewRevision: string;
  status: string;
  query: string;
  hits: Hit[];
  mode: Mode;
  market: { query: string; heading: string; listings: Listing[]; detail?: Detail };
  reviews: Map<string, { review: Review; decide?: (outcome: Outcome) => void }>;
  acts: Map<string, Act>;
}
export interface Outcome {
  readonly status: "saved" | "discarded" | "failed" | "expired";
  readonly message: string;
}

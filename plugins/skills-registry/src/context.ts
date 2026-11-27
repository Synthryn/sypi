import type { Act, Hit, Review } from "./cards.ts";

export interface Context {
  queue: Promise<unknown>;
  viewRevision: string;
  status: string;
  query: string;
  hits: Hit[];
  reviews: Map<string, { review: Review; decide?: (outcome: Outcome) => void }>;
  acts: Map<string, Act>;
}
export interface Outcome {
  readonly status: "saved" | "discarded" | "failed" | "expired";
  readonly message: string;
}

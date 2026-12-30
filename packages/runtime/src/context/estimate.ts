// A leaf: the client estimates sizes on screen, and `capacity.ts` would bring the whole store with it.
export interface TokenObservation {
  readonly status: "known" | "estimated" | "unknown";
  readonly tokens: number | null;
  readonly source: string;
}
/** The one size rule: what requests are counted by, and anything else estimated in tokens. */
export const BYTES_PER_TOKEN = 3;
/** Includes tools and instructions; local estimate, not a provider count or invoice. */
export function estimateRequestTokensFromBytes(
  bytes: number,
): TokenObservation & { readonly tokens: number } {
  return {
    status: "estimated",
    tokens: Math.ceil(bytes / BYTES_PER_TOKEN),
    source: "local UTF-8 bytes / 3; media and provider framing approximate",
  };
}

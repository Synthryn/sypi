// A leaf: the client estimates sizes on screen, and `capacity.ts` would bring the whole store with it.
export interface TokenObservation {
  readonly status: "known" | "estimated" | "unknown";
  readonly tokens: number | null;
  readonly source: string;
}
/** Includes tools and instructions; local estimate, not a provider count or invoice. */
export function estimateRequestTokensFromBytes(
  bytes: number,
): TokenObservation & { readonly tokens: number } {
  return {
    status: "estimated",
    tokens: Math.ceil(bytes / 3),
    source: "local UTF-8 bytes / 3; media and provider framing approximate",
  };
}

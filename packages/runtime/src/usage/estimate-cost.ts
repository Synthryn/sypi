import type { ProviderModelInfo } from "../providers/_shared/model-info.ts";

export type Pricing = NonNullable<ProviderModelInfo["pricing"]>;

/** The token counts of one request, as `neutralCounts` gives them: input includes cache reads and writes. */
export interface PricedCounts {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly cacheWriteTokens: number | null;
}

/**
 * What one request costs at its listed prices (USD per million tokens). `null` when a count is
 * missing; a cache price a model does not list counts as the plain input price.
 */
export function estimateCost(
  counts: PricedCounts,
  price: Pricing,
  oneHourCache: boolean,
): number | null {
  const { inputTokens: input, outputTokens: output } = counts;
  if (input === null || output === null) return null;
  const rate = price.above !== undefined && input > price.above.tokens ? price.above : price;
  const read = counts.cachedInputTokens ?? 0;
  const written = counts.cacheWriteTokens ?? 0;
  const writeRate = (oneHourCache ? rate.cacheWrite1h : undefined) ?? rate.cacheWrite ?? rate.input;
  return (
    (Math.max(0, input - read - written) * rate.input +
      read * (rate.cacheRead ?? rate.input) +
      written * writeRate +
      output * rate.output) /
    1_000_000
  );
}

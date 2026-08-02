import { createHash } from "node:crypto";

export const EDIT_STRATEGIES = ["hashline", "pi-native", "omp-editor", "search-replace"] as const;
export type EditStrategy = (typeof EDIT_STRATEGIES)[number];

export interface StrategyBaseline {
  readonly strategy: EditStrategy;
  readonly cases: number;
  readonly success: number;
  readonly exact: number;
  readonly calls: number;
}

export interface EditStrategyReceipt {
  readonly schemaVersion: 1;
  readonly corpusHash: string;
  readonly strategies: readonly StrategyBaseline[];
  readonly localOnly: true;
}

/** Stable hash of a frozen corpus document, independent of object key order. */
export function corpusReceiptHash(corpus: unknown): string {
  return createHash("sha256").update(JSON.stringify(corpus)).digest("hex");
}

/**
 * Build a local-only comparison receipt. It rejects incomplete strategy sets
 * rather than letting a partial baseline masquerade as a four-way result.
 */
export function editStrategyReceipt(
  corpus: unknown,
  strategies: readonly StrategyBaseline[],
): EditStrategyReceipt {
  const names = strategies.map((entry) => entry.strategy);
  if (
    names.length !== EDIT_STRATEGIES.length ||
    EDIT_STRATEGIES.some((name) => names.filter((item) => item === name).length !== 1)
  ) {
    throw new Error("edit strategy baseline must include every strategy exactly once");
  }
  for (const entry of strategies) {
    if (
      !Number.isInteger(entry.cases) ||
      entry.cases < 1 ||
      entry.success < 0 ||
      entry.exact < 0 ||
      entry.calls < 0 ||
      entry.success > entry.cases ||
      entry.exact > entry.success
    ) {
      throw new Error(`invalid edit strategy baseline for ${entry.strategy}`);
    }
  }
  return Object.freeze({
    schemaVersion: 1,
    corpusHash: corpusReceiptHash(corpus),
    strategies: Object.freeze([...strategies]),
    localOnly: true,
  });
}

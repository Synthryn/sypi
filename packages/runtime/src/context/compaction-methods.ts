/**
 * The ways a compaction can replace older history. A new method (for example one a provider
 * performs itself) is added here; `preflightCompaction` keeps one runner per name, typed
 * exhaustively, so the compiler asks for it. `methodOrder` then lets a profile place it.
 */
export const COMPACTION_METHODS = ["summary", "truncate", "snapcompact", "shake"] as const;
export type CompactionMethodName = (typeof COMPACTION_METHODS)[number];

/** The names of a `methodOrder` setting, in order; `undefined` when a name is unknown or repeated. */
export function parseMethodOrder(text: string): CompactionMethodName[] | undefined {
  const names = text
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  const known: readonly string[] = COMPACTION_METHODS;
  if (names.some((name) => !known.includes(name)) || new Set(names).size !== names.length)
    return undefined;
  return names as CompactionMethodName[];
}

/**
 * The methods a compaction tries, first to last. Without `methodOrder` this is what `method` and
 * `methodFallback` always meant: snapcompact falls back to the summary, and a failed summary to
 * truncation when the fallback allows it.
 */
export function methodOrder(settings: {
  readonly method: CompactionMethodName;
  readonly methodFallback: "none" | "truncate";
  readonly methodOrder: string;
}): readonly CompactionMethodName[] {
  const named = parseMethodOrder(settings.methodOrder) ?? [];
  if (named.length > 0) return named;
  const chain: CompactionMethodName[] =
    settings.method === "snapcompact" ? ["snapcompact", "summary"] : [settings.method];
  if (chain.includes("summary") && settings.methodFallback === "truncate") chain.push("truncate");
  return chain;
}

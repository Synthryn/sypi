import { type CellFrameSpanInput } from "./frame.ts";

/**
 * Preserve hit ownership on paint-only spans. Background cells have no source
 * range, but they still belong to the same interactive owner as their node.
 */
export function attachBackgroundHitOwners(
  spans: readonly CellFrameSpanInput[],
  hitOwners: ReadonlyMap<string, string | null>,
): readonly CellFrameSpanInput[] {
  let changed = false;
  const owned = spans.map((span) => {
    if (span.sourceStart !== null || span.sourceEnd !== null || span.hitOwner !== null) {
      return span;
    }
    const hitOwner = hitOwners.get(span.semanticOwner) ?? null;
    if (hitOwner === null) return span;
    changed = true;
    return Object.freeze({ ...span, hitOwner });
  });
  return changed ? Object.freeze(owned) : spans;
}

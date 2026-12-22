import type { CatalogBucket, CatalogModel } from "./entry.ts";

const bare = (id: string): string => id.replace(/^models\//u, "");
const undated = (id: string): string => bare(id).replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2})$/u, "");

/** The id as `findModel` last folds it: no `models/`, no date suffix, dots as dashes. */
export const foldId = (id: string): string => undated(id).replaceAll(".", "-");

const normalizers = [bare, undated, foldId];

const indexes = new WeakMap<CatalogBucket, Map<string, string[]>[]>();
function indexOf(bucket: CatalogBucket): Map<string, string[]>[] {
  let built = indexes.get(bucket);
  if (built === undefined) {
    built = normalizers.map((normalize) => {
      const index = new Map<string, string[]>();
      for (const key of Object.keys(bucket)) {
        const form = normalize(key);
        index.set(form, [...(index.get(form) ?? []), key]);
      }
      return index;
    });
    indexes.set(bucket, built);
  }
  return built;
}

/**
 * Exact id, then `models/` stripped, then the date suffix stripped, then dots folded to dashes
 * (`claude-opus-4.6` ↔ `claude-opus-4-6`). A step counts only when it names exactly one model;
 * two candidates mean no match.
 */
export function findModel(bucket: CatalogBucket, id: string): CatalogModel | undefined {
  if (Object.hasOwn(bucket, id)) return bucket[id];
  const index = indexOf(bucket);
  for (const [level, normalize] of normalizers.entries()) {
    const candidates = index[level]?.get(normalize(id));
    if (candidates !== undefined)
      return candidates.length === 1 ? bucket[candidates[0] ?? id] : undefined;
  }
  return undefined;
}

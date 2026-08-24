const UINT64_MAX = 18_446_744_073_709_551_615n;
const UINT64_PATTERN = /^(?:0|[1-9][0-9]*)$/u;
const MAX_DIRTY_NODE_IDS = 1_024;

export function normalizeDirtyNodeIds(
  value: readonly (string | bigint)[] | undefined,
): readonly string[] | null | undefined {
  if (value === undefined) return undefined;
  const candidates = unknownArray(value);
  if (candidates === null || candidates.length > MAX_DIRTY_NODE_IDS) return null;
  const ids = new Set<string>();
  for (const candidate of candidates) {
    if (typeof candidate !== "string" && typeof candidate !== "bigint") return null;
    const normalized = normalizeUint64(candidate);
    if (normalized === null || ids.has(normalized)) return null;
    ids.add(normalized);
  }
  return Object.freeze(
    [...ids].toSorted((left, right) => {
      const leftValue = BigInt(left);
      const rightValue = BigInt(right);
      return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
    }),
  );
}

function unknownArray(value: unknown): readonly unknown[] | null {
  return Array.isArray(value) ? value : null;
}

export function normalizeDirtyBaseRevision(
  value: string | bigint | null | undefined,
): string | null | undefined {
  if (value === undefined || value === null) return value;
  const normalized = normalizeUint64(value);
  return normalized === null ? undefined : normalized;
}

function normalizeUint64(value: string | bigint): string | null {
  if (typeof value === "string") {
    if (!UINT64_PATTERN.test(value)) return null;
    const parsed = BigInt(value);
    return parsed <= UINT64_MAX ? value : null;
  }
  if (value < 0n || value > UINT64_MAX) return null;
  return value.toString(10);
}

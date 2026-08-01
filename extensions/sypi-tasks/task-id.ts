/** Canonical task id keys and ordering, prefix-agnostic and zero-pad tolerant. */

/** Canonical comparison key for a raw id: `PREFIX-<number>` (pad/case-agnostic). */
export function idKey(raw: string): string | undefined {
  const match = /^([A-Za-z][A-Za-z0-9]*)-0*(\d+)$/.exec(raw.trim());
  if (match === null) return undefined;
  return `${(match[1] ?? "").toUpperCase()}-${Number.parseInt(match[2] ?? "0", 10)}`;
}

/** Order by prefix, then numeric id — stable across zero-pad widths. */
export function compareIds(a: string, b: string): number {
  const ka = idKey(a);
  const kb = idKey(b);
  if (ka === undefined || kb === undefined) return a.localeCompare(b);
  const [pa = "", na = "0"] = ka.split("-");
  const [pb = "", nb = "0"] = kb.split("-");
  return pa === pb ? Number(na) - Number(nb) : pa.localeCompare(pb);
}

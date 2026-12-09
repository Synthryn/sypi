/** The comma list setting as ids. */
export const idsOf = (value: unknown): string[] =>
  String(value)
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");

export interface ListRow {
  readonly id: string;
  readonly on: boolean;
}

/** The listed ids in order, then every other option off. */
export function listRows(value: unknown, options: readonly string[]): ListRow[] {
  const on = idsOf(value).filter((id) => options.includes(id));
  return [
    ...on.map((id) => ({ id, on: true })),
    ...options.filter((id) => !on.includes(id)).map((id) => ({ id, on: false })),
  ];
}

/** The text with the id turned on (last place) or off. */
export function toggled(value: unknown, options: readonly string[], id: string): string {
  const rows = listRows(value, options);
  const row = rows.find((r) => r.id === id);
  if (row === undefined)
    return rows
      .filter((r) => r.on)
      .map((r) => r.id)
      .join(",");
  return rows
    .filter((r) => (r.id === id ? !r.on : r.on))
    .map((r) => r.id)
    .join(",");
}

/** The text with a listed id one place earlier (-1) or later (1); an unlisted id changes nothing. */
export function moved(
  value: unknown,
  options: readonly string[],
  id: string,
  delta: 1 | -1,
): string {
  const ids = listRows(value, options)
    .filter((r) => r.on)
    .map((r) => r.id);
  const at = ids.indexOf(id);
  const to = at + delta;
  if (at !== -1 && to >= 0 && to < ids.length) [ids[at], ids[to]] = [ids[to] ?? id, id];
  return ids.join(",");
}

export interface LimitRow {
  readonly id: string;
  readonly cap: number | undefined;
}

/** Every known provider, and any other already in the table, with its cap; capped ones first. */
export function limitRows(
  table: Readonly<Record<string, number>>,
  providers: readonly string[],
): LimitRow[] {
  const ids = [...new Set([...Object.keys(table), ...providers])];
  const capped = ids.filter((id) => table[id] !== undefined);
  return [...capped, ...ids.filter((id) => table[id] === undefined)].map((id) => ({
    id,
    cap: table[id],
  }));
}

/** The table with the provider's cap one step more or fewer; below `min` removes the cap, an uncapped provider starts at `min`. */
export function stepped(
  table: Readonly<Record<string, number>>,
  id: string,
  delta: 1 | -1,
  min: number,
  max: number,
): Record<string, number> {
  const { [id]: cap, ...rest } = table;
  if (cap === undefined) return delta === 1 ? { ...rest, [id]: min } : { ...rest };
  const next = Math.min(max, cap + delta);
  return next < min ? rest : { ...rest, [id]: next };
}

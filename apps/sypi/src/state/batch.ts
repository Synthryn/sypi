import type { Entities } from "./entities.ts";

export type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Tables = { -readonly [K in keyof Entities]: Mutable<Entities[K]> };

/** Copy-on-write access to the entities for one batch: what nothing touches keeps its identity. */
export function batchOf(entities: Entities) {
  const tables: Tables = { ...entities };
  const copiedTables = new Set<keyof Entities>();
  const owned = new Set<object>();
  const table = <K extends keyof Entities>(name: K): Tables[K] => {
    if (!copiedTables.has(name)) {
      tables[name] = { ...tables[name] };
      copiedTables.add(name);
    }
    return tables[name];
  };
  /** The entity as a batch-private mutable copy; `undefined` when it does not exist. */
  const edit = <K extends keyof Entities>(
    name: K,
    id: string,
  ): Mutable<Entities[K][string]> | undefined => {
    const current = tables[name][id] as Mutable<Entities[K][string]> | undefined;
    if (current === undefined || owned.has(current)) return current;
    const copy = { ...current };
    owned.add(copy);
    (table(name) as Record<string, unknown>)[id] = copy;
    return copy;
  };
  const add = <K extends keyof Entities>(
    name: K,
    entity: Entities[K][string] & { id: string },
  ): void => {
    owned.add(entity);
    (table(name) as Record<string, unknown>)[entity.id] = entity;
  };
  /** `known` is false when `value` cannot be in the list yet, which spares a scan of a long one. */
  const append = (parent: object, key: string, value: string, known = true): void => {
    const list = (parent as Record<string, string[]>)[key] ?? [];
    if (known && list.includes(value)) return;
    if (owned.has(list)) list.push(value);
    else {
      const copy = [...list, value];
      owned.add(copy);
      (parent as Record<string, string[]>)[key] = copy;
    }
  };
  return { tables, edit, add, append };
}

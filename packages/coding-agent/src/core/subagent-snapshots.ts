import type { SubagentAgentRecord } from "./subagent-facade.ts";

/** Recursively mark a value's object and array members as readonly. */
type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer Item)[]
    ? readonly DeepReadonly<Item>[]
    : T extends object
      ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
      : T;

/**
 * Public view of a subagent record. The runtime snapshot is deeply frozen and
 * this type prevents mutation through nested arrays and objects as well.
 */
export type SubagentAgentSnapshot = DeepReadonly<SubagentAgentRecord>;

function deepFreeze<T>(value: T, seen = new WeakSet()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) deepFreeze(Reflect.get(value, key), seen);
  return Object.freeze(value);
}

/** Clone one mutable manager record into an isolated, deeply frozen snapshot. */
export function snapshotSubagentRecord(record: SubagentAgentRecord): SubagentAgentSnapshot {
  return deepFreeze(structuredClone(record));
}

/** Clone and freeze a record collection, including its outer array. */
export function snapshotSubagentRecords(
  records: readonly SubagentAgentRecord[],
): readonly SubagentAgentSnapshot[] {
  return Object.freeze(records.map(snapshotSubagentRecord));
}

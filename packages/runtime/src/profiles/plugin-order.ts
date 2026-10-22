import type { ContributionRecord } from "../plugins/contribution-registry.ts";

export interface PluginOrderEntry {
  readonly origin: string;
  readonly packageId: string;
}
export function isPluginExecutionOrder(value: unknown): value is readonly PluginOrderEntry[] {
  return (
    Array.isArray(value) &&
    value.length <= 128 &&
    value.every(
      (entry: unknown) =>
        entry !== null &&
        typeof entry === "object" &&
        !Array.isArray(entry) &&
        Object.keys(entry).length === 2 &&
        "origin" in entry &&
        "packageId" in entry &&
        typeof entry.origin === "string" &&
        entry.origin.length > 0 &&
        entry.origin.length <= 256 &&
        typeof entry.packageId === "string" &&
        entry.packageId.length > 0 &&
        entry.packageId.length <= 256,
    )
  );
}
const key = (entry: PluginOrderEntry) => JSON.stringify([entry.origin, entry.packageId]);
/** Explicit package priority, followed by deterministic identity order; never discovery order. */
export function resolvePluginExecutionOrder(
  requested: readonly PluginOrderEntry[],
  records: readonly ContributionRecord[],
) {
  const available = new Map<string, PluginOrderEntry>();
  for (const record of records) {
    if (
      record.state !== "eligible" ||
      !["observer", "session-event", "transforming-hook", "controller"].includes(
        record.descriptor.kind,
      )
    )
      continue;
    const entry = { origin: record.key.origin, packageId: record.key.packageId };
    available.set(key(entry), entry);
  }
  const conflicts: string[] = [];
  const seen = new Set<string>();
  const order: PluginOrderEntry[] = [];
  for (const entry of requested) {
    const id = key(entry);
    if (seen.has(id)) {
      conflicts.push(`Duplicate order entry: ${entry.origin}/${entry.packageId}`);
      continue;
    }
    seen.add(id);
    if (!available.has(id))
      conflicts.push(`Unavailable plugin: ${entry.origin}/${entry.packageId}`);
    else order.push(entry);
  }
  order.push(
    ...[...available.entries()]
      .filter(([id]) => !seen.has(id))
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, entry]) => entry),
  );
  return { order, conflicts };
}
/** Event owners supply their admission snapshot, not mutable selected-profile state. */
export function capturedPluginExecutionOrder(config: unknown): readonly PluginOrderEntry[] {
  if (!config || typeof config !== "object" || !("profile" in config)) return [];
  const profile = config.profile;
  if (!profile || typeof profile !== "object" || !("sections" in profile)) return [];
  const sections = profile.sections;
  if (!sections || typeof sections !== "object" || !("pluginConfiguration" in sections)) return [];
  const section = sections.pluginConfiguration;
  if (!section || typeof section !== "object" || !("values" in section)) return [];
  const values = section.values;
  if (!values || typeof values !== "object" || !("hostExecutionOrder" in values)) return [];
  return isPluginExecutionOrder(values.hostExecutionOrder) ? values.hostExecutionOrder : [];
}
export function pluginExecutionRank(
  order: readonly PluginOrderEntry[],
  origin: string,
  packageId: string,
): number {
  const index = order.findIndex(
    (entry) => entry.origin === origin && entry.packageId === packageId,
  );
  return index < 0 ? order.length : index;
}

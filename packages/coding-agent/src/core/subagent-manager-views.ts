import type { SubagentAgentRecord, SubagentMergeResult } from "./subagent-facade.ts";
import { isActiveAgent, renderPill, type AgentActivitySnapshot } from "./subagent-manager-types.ts";
import {
  snapshotSubagentRecord,
  snapshotSubagentRecords,
  type SubagentAgentSnapshot,
} from "./subagent-snapshots.ts";

function orderedRecords(records: Iterable<SubagentAgentRecord>): SubagentAgentRecord[] {
  return [...records].toSorted(
    (a, b) =>
      (a.displayOrder ?? a.startedAt) - (b.displayOrder ?? b.startedAt) ||
      a.startedAt - b.startedAt ||
      a.id.localeCompare(b.id),
  );
}

export function listSubagentRecords(
  records: ReadonlyMap<string, SubagentAgentRecord>,
): readonly SubagentAgentSnapshot[] {
  return snapshotSubagentRecords(orderedRecords(records.values()));
}

export function statusSubagentRecord(
  records: ReadonlyMap<string, SubagentAgentRecord>,
  id: string,
): SubagentAgentSnapshot | undefined {
  const record = records.get(id);
  return record === undefined ? undefined : snapshotSubagentRecord(record);
}

export function historySubagentRecords(
  history: readonly SubagentAgentRecord[],
): readonly SubagentAgentSnapshot[] {
  return snapshotSubagentRecords(history);
}

export function historySubagentEntry(
  history: readonly SubagentAgentRecord[],
  id: string,
): SubagentAgentSnapshot | undefined {
  const record = history.find((entry) => entry.id === id);
  return record === undefined ? undefined : snapshotSubagentRecord(record);
}

export function activitySubagentRecords(
  records: ReadonlyMap<string, SubagentAgentRecord>,
  history: readonly SubagentAgentRecord[],
): AgentActivitySnapshot {
  const current = listSubagentRecords(records);
  const currentIds = new Set(current.map((record) => record.id));
  const active = Object.freeze(current.filter(isActiveAgent));
  const historySnapshots = snapshotSubagentRecords(
    history.filter((record) => !currentIds.has(record.id)),
  );
  return Object.freeze({
    current,
    active,
    timeline: Object.freeze([...current, ...historySnapshots]),
  });
}

export function renameSubagentRecord(
  records: ReadonlyMap<string, SubagentAgentRecord>,
  id: string,
  name: string,
  emit: () => void,
): SubagentMergeResult {
  const record = records.get(id);
  if (record === undefined) return { ok: false, reason: "no such agent" };
  const next = name.replace(/\s+/g, " ").trim();
  if (next === "") return { ok: false, reason: "name is required" };
  record.name = next.slice(0, 48);
  emit();
  return { ok: true };
}

export function reorderSubagentRecord(
  records: ReadonlyMap<string, SubagentAgentRecord>,
  id: string,
  direction: -1 | 1,
  emit: () => void,
): SubagentMergeResult {
  const ordered = orderedRecords(records.values());
  const from = ordered.findIndex((record) => record.id === id);
  if (from === -1) return { ok: false, reason: "no such agent" };
  const to = from + direction;
  if (to < 0 || to >= ordered.length) return { ok: false, reason: "already at edge" };
  const source = ordered[from];
  const target = ordered[to];
  if (source === undefined || target === undefined) return { ok: false, reason: "no such agent" };
  const sourceOrder = source.displayOrder ?? source.startedAt;
  source.displayOrder = target.displayOrder ?? target.startedAt;
  target.displayOrder = sourceOrder;
  emit();
  return { ok: true };
}

export function pillForSubagentRecords(
  records: ReadonlyMap<string, SubagentAgentRecord>,
): string | undefined {
  return renderPill([...records.values()]);
}

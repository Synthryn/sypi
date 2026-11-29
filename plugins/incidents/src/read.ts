import type { Incidents } from "./api.ts";
import type { Configuration } from "./config.ts";
import type { IncidentView, ListView, OnCallView } from "./session.ts";

/** Incidents with a status filter; `open` is triggered and acknowledged. */
export async function loadList(
  api: Incidents,
  filter: ListView["filter"],
  limit: number,
): Promise<ListView> {
  const found = await api.incidents(filter, limit);
  return {
    kind: "list",
    filter,
    incidents: found.items,
    more: found.more,
    truncated: found.truncated,
  };
}

/** One incident with its timeline and latest notes. */
export async function loadIncident(
  api: Incidents,
  config: Configuration,
  id: string,
): Promise<IncidentView> {
  const [shown, entries, notes] = await Promise.all([
    api.incident(id),
    config.entries > 0
      ? api.entries(id, config.entries)
      : { items: [], more: false, truncated: false },
    config.notes > 0 ? api.notes(id, config.notes) : { items: [], more: false, truncated: false },
  ]);
  return {
    kind: "incident",
    incident: shown.found,
    entries: entries.items,
    notes: notes.items,
    moreEntries: entries.more,
    moreNotes: notes.more,
    truncated: shown.truncated || entries.truncated || notes.truncated,
  };
}

export async function loadOnCall(api: Incidents, limit: number): Promise<OnCallView> {
  const found = await api.oncalls(limit);
  return { kind: "oncall", shifts: found.items, more: found.more, truncated: found.truncated };
}

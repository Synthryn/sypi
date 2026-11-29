import { IncidentsError, STATUSES, type Incidents } from "./api.ts";
import type { Configuration } from "./config.ts";
import { clip, cut, stamp } from "./models.ts";
import { loadIncident, loadList, loadOnCall } from "./read.ts";
import type { IncidentView, ListView, Opened, OnCallView } from "./session.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Args = Readonly<Record<string, unknown>>;
export interface ToolResult {
  readonly output: { [key: string]: Json };
  /** What the call read, so the panel can show it. */
  readonly opened: Opened;
}
/** The most characters of timeline and notes one tool result holds. */
const TEXT_CHARS = 12_000;

export function str(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new IncidentsError(`${key} must be text`);
  return value;
}
function integer(args: Args, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new IncidentsError(`${key} must be a positive whole number`);
  return value as number;
}
export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const dash = (value: string) => value || "–";

function listOutput(view: ListView): { [key: string]: Json } {
  const rows = view.incidents.map((entry) => [
    entry.id,
    `#${entry.number}`,
    clip(entry.title, 300),
    entry.status,
    entry.urgency,
    dash(entry.priority),
    dash(entry.service),
    dash(entry.assignees.join(", ")),
    stamp(entry.created),
  ]);
  return {
    type: "incidents.list",
    summary: clip(`${plural(rows.length, "incident")} (${view.filter})`, 500),
    meta: [],
    columns: [
      "Id",
      "Number",
      "Title",
      "Status",
      "Urgency",
      "Priority",
      "Service",
      "Assigned",
      "Created",
    ],
    rows: rows.slice(0, 50).map((row) => row.map((cell) => clip(cell, 400))),
    text: "",
    truncated: view.truncated,
    notes: view.more ? ["More exist; raise limit (up to 25) or narrow the status."] : [],
  };
}

function incidentOutput(view: IncidentView): { [key: string]: Json } {
  const { incident } = view;
  const meta: [string, string][] = [
    ["Status", incident.status],
    ["Urgency", incident.urgency],
    ["Priority", incident.priority],
    ["Service", incident.service],
    ["Assigned", incident.assignees.join(", ")],
    ["Escalation policy", incident.policy],
    ["Created", stamp(incident.created)],
    ["Link", incident.url],
  ];
  const body = [
    ...(view.entries.length > 0
      ? ["Timeline:", ...view.entries.map((e) => `— ${stamp(e.when)} ${e.summary}`)]
      : []),
    ...(view.notes.length > 0
      ? ["", "Notes:", ...view.notes.map((n) => `— ${n.author} ${stamp(n.when)}: ${n.body}`)]
      : []),
  ];
  const notes: string[] = [];
  if (view.moreEntries) notes.push("The timeline has earlier entries than shown.");
  if (view.moreNotes) notes.push("There are earlier notes than shown.");
  if (view.truncated)
    notes.push("The host cut a response at its size cap; some fields may be missing.");
  return {
    type: "incidents.incident",
    summary: clip(`#${incident.number} ${incident.title} (${incident.status})`, 500),
    meta: meta
      .filter(([, value]) => value !== "")
      .map(([key, value]) => ({ key, value: clip(value, 400) })),
    columns: [],
    rows: [],
    text: cut(body.join("\n"), TEXT_CHARS),
    truncated: view.truncated,
    notes: notes.map((note) => clip(note, 300)),
  };
}

function onCallOutput(view: OnCallView): { [key: string]: Json } {
  return {
    type: "incidents.oncall",
    summary: clip(`${plural(view.shifts.length, "on-call shift")} now`, 500),
    meta: [],
    columns: ["Policy", "Level", "Schedule", "On call", "Until"],
    rows: view.shifts
      .slice(0, 50)
      .map((shift) =>
        [shift.policy, `${shift.level}`, shift.schedule, shift.who, stamp(shift.until)].map(
          (cell) => clip(dash(cell), 400),
        ),
      ),
    text: "",
    truncated: view.truncated,
    notes: view.more ? ["More shifts exist than are listed; raise limit (up to 25)."] : [],
  };
}

/** incidents_read: an incident when `id` is given, else who is on call, else a list. */
export async function readTool(
  args: Args,
  api: Incidents,
  config: Configuration,
): Promise<ToolResult> {
  const kind = str(args, "kind");
  if (kind !== "incidents" && kind !== "oncall")
    throw new IncidentsError("kind is incidents or oncall");
  const limit = integer(args, "limit") ?? config.limit;
  if (limit > 25) throw new IncidentsError("limit is at most 25");
  if (kind === "oncall") {
    const opened = await loadOnCall(api, limit);
    return { output: onCallOutput(opened), opened };
  }
  const id = str(args, "id")?.trim();
  if (id) {
    const opened = await loadIncident(api, config, id);
    return { output: incidentOutput(opened), opened };
  }
  const status = str(args, "status") ?? "open";
  if (!(STATUSES as readonly string[]).includes(status))
    throw new IncidentsError(`status is one of ${STATUSES.join(", ")}`);
  const opened = await loadList(api, status as ListView["filter"], limit);
  return { output: listOutput(opened), opened };
}

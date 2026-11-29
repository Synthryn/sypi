import { IncidentsError, type Incidents } from "./api.ts";
import { clip, type Incident } from "./models.ts";
import { str, type Args } from "./tools.ts";

/** A change the user must approve before anything is sent. */
export interface Staged {
  readonly action: string;
  /** Where it goes and how: the incident and the request. */
  readonly target: string;
  /** Exactly the text that is sent, or what the request does. */
  readonly preview: string;
  /** Sends exactly what the preview shows; returns what happened, in words. */
  readonly run: (api: Incidents) => Promise<string>;
}
export const WRITES = ["incidents_update"];
export const ACTIONS = ["acknowledge", "resolve", "note"] as const;
/** The longest note the plugin sends; the host takes a request body of 16 KiB, JSON escapes included. */
export const MAX_NOTE = 8000;
const BODY_BYTES = 15_000;

const name = (found: Incident) => `#${found.number || found.id} ${clip(found.title, 120)}`;
const who = (found: Incident) => found.assignees.join(", ") || "unassigned";

/** Acknowledging or resolving, after looking the incident up so the card names it and refuses a no-op. */
export async function describeStatus(
  api: Incidents,
  id: string,
  status: "acknowledged" | "resolved",
  base: string,
): Promise<Staged> {
  const { found } = await api.incident(id);
  if (found.status === status) throw new IncidentsError(`${name(found)} is already ${status}.`);
  if (found.status === "resolved")
    throw new IncidentsError(`${name(found)} is resolved; it cannot be ${status}.`);
  const verb = status === "resolved" ? "Resolve" : "Acknowledge";
  return {
    action: `${verb} #${found.number || found.id}`,
    target: `${name(found)} · ${found.service || "no service"} · PUT ${base}/incidents/${found.id}`,
    preview: [`Status: ${found.status || "?"} → ${status}`, `Assigned: ${who(found)}`].join("\n"),
    run: async (client) => {
      const now = await client.setStatus(found.id, status);
      return `${found.number ? `#${found.number}` : found.id} is ${now}`;
    },
  };
}

/** A note on an incident: the exact text PagerDuty will receive. */
export async function describeNote(
  api: Incidents,
  id: string,
  body: string,
  base: string,
): Promise<Staged> {
  const content = body.trim();
  if (content === "") throw new IncidentsError("note is required");
  if (content.length > MAX_NOTE)
    throw new IncidentsError(
      `The note is ${content.length} characters; the limit is ${MAX_NOTE}. Shorten it.`,
    );
  if (Buffer.byteLength(JSON.stringify({ note: { content } })) > BODY_BYTES)
    throw new IncidentsError("The note is too long to send once encoded; shorten it.");
  const { found } = await api.incident(id);
  return {
    action: `Add a note to #${found.number || found.id}`,
    target: `${name(found)} · POST ${base}/incidents/${found.id}/notes`,
    preview: content,
    run: async (client) => {
      const noteId = await client.addNote(found.id, content);
      return `noted on ${found.number ? `#${found.number}` : found.id}${noteId ? ` (note ${noteId})` : ""}`;
    },
  };
}

export function describeWrite(
  tool: string,
  args: Args,
  api: Incidents,
  base: string,
): Promise<Staged> {
  if (tool !== "incidents_update") throw new IncidentsError(`Unknown tool ${tool}`);
  const id = (str(args, "id") ?? "").trim();
  const action = str(args, "action");
  if (id === "") throw new IncidentsError("id is required");
  if (action === "note") return describeNote(api, id, str(args, "note") ?? "", base);
  if (action === "acknowledge" || action === "resolve")
    return describeStatus(api, id, action === "resolve" ? "resolved" : "acknowledged", base);
  throw new IncidentsError(`action is one of ${ACTIONS.join(", ")}`);
}

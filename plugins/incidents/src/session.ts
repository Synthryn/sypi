import type { Configuration } from "./config.ts";
import type { Entry, Incident, Note, OnCall } from "./models.ts";
import type { Staged } from "./writes.ts";

/** The tab the panel is on. */
export type Tab = "open" | "triggered" | "resolved" | "oncall";

/** Incidents of one status filter (`open` is triggered and acknowledged), as one row each. */
export interface ListView {
  readonly kind: "list";
  readonly filter: "open" | "triggered" | "acknowledged" | "resolved";
  readonly incidents: readonly Incident[];
  readonly more: boolean;
  /** The host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
/** One incident with its timeline and newest notes. */
export interface IncidentView {
  readonly kind: "incident";
  readonly incident: Incident;
  readonly entries: readonly Entry[];
  readonly notes: readonly Note[];
  readonly moreEntries: boolean;
  readonly moreNotes: boolean;
  readonly truncated: boolean;
}
/** Who is on call now. */
export interface OnCallView {
  readonly kind: "oncall";
  readonly shifts: readonly OnCall[];
  readonly more: boolean;
  readonly truncated: boolean;
}
export type Opened = ListView | IncidentView | OnCallView;

export interface WriteOutcome {
  readonly status: "posted" | "discarded" | "failed" | "expired";
  readonly message: string;
}
export interface Pending {
  readonly staged: Staged;
  readonly config: Configuration;
  /** Settles the waiting tool call; absent for a change the panel itself proposed. */
  readonly decide: ((outcome: WriteOutcome) => void) | undefined;
}
/** What a session's panel shows; it outlives the runs that publish it. */
export interface Session {
  notice: string;
  /** The last list shown, which Back returns to. */
  list: ListView | undefined;
  opened: Opened | undefined;
  /** What the person typed in the note field. */
  compose: string;
  readonly pending: Map<string, Pending>;
}

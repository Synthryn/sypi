import type { Configuration } from "./config.ts";
import type { Opened, Section } from "./panel.ts";
import type { Staged } from "./writes.ts";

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
  /** Narrows the grouped list to one project; empty shows every project. */
  project: string;
  sections: readonly Section[] | undefined;
  opened: Opened | undefined;
  readonly pending: Map<string, Pending>;
}

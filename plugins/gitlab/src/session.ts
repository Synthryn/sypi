import type { Configuration } from "./config.ts";
import type { Diff, Item, Job, Note, Pipeline } from "./models.ts";
import type { Staged } from "./writes.ts";

export type What = "merge_request" | "issue" | "pipeline";

/** A list: merge requests, issues or pipelines, as one row each. */
export interface ListView {
  readonly kind: "list";
  readonly what: What;
  /** The state (or pipeline status) the list was filtered by. */
  readonly filter: string;
  /** The author and label a list of merge requests or issues was narrowed to, as text; empty when not narrowed. */
  readonly narrow: string;
  readonly items: readonly Item[];
  readonly pipelines: readonly Pipeline[];
  readonly more: boolean;
  /** The host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
/** One merge request or issue, with the files it changes (merge requests) and its latest comments. */
export interface ItemView {
  readonly kind: "item";
  readonly item: Item;
  readonly files: readonly Diff[];
  /** Files beyond `files` exist, or their diffs were cut: the line counts are partial. */
  readonly filesPartial: boolean;
  readonly notes: readonly Note[];
  readonly truncated: boolean;
}
export interface PipelineView {
  readonly kind: "pipeline";
  readonly pipeline: Pipeline;
  readonly duration: number;
  readonly by: string;
  readonly jobs: readonly Job[];
  readonly more: boolean;
  readonly truncated: boolean;
}
export type Opened = ListView | ItemView | PipelineView;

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
  /** The project the panel reads; empty until one is known. */
  project: string;
  /** The tab the panel is on. */
  what: What;
  /** The last list shown, which Back returns to. */
  list: ListView | undefined;
  opened: Opened | undefined;
  /** What the person typed in the comment field. */
  compose: string;
  readonly pending: Map<string, Pending>;
}

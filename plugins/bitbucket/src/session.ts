import type { Configuration } from "./config.ts";
import type { Build, Comment, FileChange, Pipeline, Pull, Repo, Step } from "./models.ts";
import type { Staged } from "./writes.ts";

export type What = "repository" | "pull_request" | "pipeline";

/** A list: repositories, pull requests or pipelines, as one row each. */
export interface ListView {
  readonly kind: "list";
  readonly what: What;
  /** The pull request state the list was filtered by (open, merged, declined); "" for the others. */
  readonly filter: string;
  readonly repos: readonly Repo[];
  readonly pulls: readonly Pull[];
  readonly pipelines: readonly Pipeline[];
  /** The path of the next page; "" on the last. */
  readonly next: string;
  /** The host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
/** One pull request with the files it changes, its builds and its latest comments. */
export interface PullView {
  readonly kind: "pull";
  readonly pull: Pull;
  readonly files: readonly FileChange[];
  /** Files Bitbucket counts; more than `files` when the first page was not all. */
  readonly filesTotal: number;
  readonly builds: readonly Build[];
  readonly comments: readonly Comment[];
  readonly truncated: boolean;
}
export interface PipelineView {
  readonly kind: "pipeline";
  readonly pipeline: Pipeline;
  readonly steps: readonly Step[];
  readonly more: boolean;
  readonly truncated: boolean;
}
export type Opened = ListView | PullView | PipelineView;

export interface WriteOutcome {
  readonly status: "sent" | "discarded" | "failed" | "expired";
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
  /** The repository the panel reads (`workspace/repo`); empty until one is known. */
  repo: string;
  /** The workspace whose repositories are listed; empty until one is known. */
  workspace: string;
  /** The tab the panel is on. */
  what: What;
  /** The last list shown, which Back returns to. */
  list: ListView | undefined;
  opened: Opened | undefined;
  /** What the person typed in the comment field. */
  compose: string;
  readonly pending: Map<string, Pending>;
}

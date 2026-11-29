import type { Configuration } from "./config.ts";
import type { Project, Story, Task } from "./models.ts";
import type { Staged } from "./writes.ts";

/** Where a page of a list sits: the offset that fetched it, the ones before it, and the token for the next. */
export interface Paging {
  readonly offset: string;
  readonly trail: readonly string[];
  readonly next: string;
}
/** Incomplete tasks: mine, or one project's. */
export interface TaskList extends Paging {
  readonly kind: "tasks";
  readonly project: Project | undefined;
  readonly tasks: readonly Task[];
  /** The host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
export interface ProjectList extends Paging {
  readonly kind: "projects";
  readonly projects: readonly Project[];
  readonly truncated: boolean;
}
/** One task with its subtasks and newest comments. */
export interface TaskView {
  readonly kind: "task";
  readonly task: Task;
  readonly subtasks: readonly Task[];
  readonly moreSubtasks: boolean;
  readonly comments: readonly Story[];
  readonly moreComments: boolean;
  readonly truncated: boolean;
}
export type Listing = TaskList | ProjectList;
export type Opened = Listing | TaskView;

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
  /** The last list of my tasks or of projects shown, which Back returns to. */
  list: Listing | undefined;
  /** The project's task list shown since that list, which Back from a task returns to. */
  project: TaskList | undefined;
  opened: Opened | undefined;
  /** What the person typed in the field below the list or task. */
  compose: string;
  readonly pending: Map<string, Pending>;
}

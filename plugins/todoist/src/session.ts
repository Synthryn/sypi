import type { Configuration } from "./config.ts";
import type { Comment, Label, Project, Source, Task } from "./models.ts";
import type { Staged } from "./writes.ts";

/** Tasks of a source, sorted; the panel shows `rows` of them from `from`. */
export interface TaskList {
  readonly kind: "tasks";
  readonly source: Source;
  readonly tasks: readonly Task[];
  /** Project names by id, for the row tags. */
  readonly names: Readonly<Record<string, string>>;
  readonly from: number;
  /** The host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
export interface ProjectList {
  readonly kind: "projects";
  readonly projects: readonly Project[];
  readonly from: number;
  readonly truncated: boolean;
}
export interface LabelList {
  readonly kind: "labels";
  readonly labels: readonly Label[];
  readonly from: number;
  readonly truncated: boolean;
}
/** One task with its project and newest comments. */
export interface TaskView {
  readonly kind: "task";
  readonly task: Task;
  /** The project's name, "" when it could not be read. */
  readonly project: string;
  readonly comments: readonly Comment[];
  readonly moreComments: boolean;
  readonly truncated: boolean;
}
export type Listing = TaskList | ProjectList | LabelList;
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
/** A task completed from this panel: the REST API lists only active tasks, so this is the way back. */
export interface Completed {
  readonly id: string;
  readonly content: string;
}
/** What a session's panel shows; it outlives the runs that publish it. */
export interface Session {
  notice: string;
  /** The last day view, project list or label list shown, which Back returns to. */
  list: Listing | undefined;
  /** The project's or label's task list shown since that list, which Back from a task returns to. */
  drill: TaskList | undefined;
  opened: Opened | undefined;
  /** What the person typed in the main field (a new task, or a comment). */
  compose: string;
  /** The due string the next new task gets ("tomorrow 5pm"), "" for none. */
  quickDue: string;
  /** Tasks completed here, newest first, each with a way to reopen it. */
  completed: Completed[];
  readonly pending: Map<string, Pending>;
}

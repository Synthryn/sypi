import type { Configuration } from "./config.ts";
import type { ListRef, Space, Status, Story, Task, Team } from "./models.ts";
import type { Staged } from "./writes.ts";

/** Workspaces the token belongs to. */
export interface TeamList {
  readonly kind: "teams";
  readonly teams: readonly Team[];
}
export interface SpaceList {
  readonly kind: "spaces";
  readonly team: Team;
  readonly spaces: readonly Space[];
}
export interface ListList {
  readonly kind: "lists";
  readonly team: Team;
  readonly space: Space;
  readonly lists: readonly ListRef[];
}
/** Open tasks: mine (`list` undefined) or one list's; `page` is ClickUp's page number. */
export interface TaskList {
  readonly kind: "tasks";
  readonly list: ListRef | undefined;
  readonly tasks: readonly Task[];
  readonly page: number;
  /** False when another page may exist. */
  readonly last: boolean;
  /** The host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
/** One task with its subtasks, checklists and newest comments. */
export interface TaskView {
  readonly kind: "task";
  readonly task: Task;
  /** The statuses of the task's list: what the status buttons offer. */
  readonly statuses: readonly Status[];
  readonly comments: readonly Story[];
  readonly moreComments: boolean;
  readonly truncated: boolean;
}
export type Opened = TeamList | SpaceList | ListList | TaskList | TaskView;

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
  opened: Opened | undefined;
  /** The views Back returns to, nearest last. */
  trail: Opened[];
  /** What the person typed in the field below the list or task. */
  compose: string;
  /** What the person typed in the due date field. */
  due: string;
  readonly pending: Map<string, Pending>;
}

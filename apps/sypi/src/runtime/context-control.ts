import type { ContextCapacity } from "../../../../packages/runtime/src/context/capacity.ts";
import type { PruneReport, PruneRequest } from "../../../../packages/runtime/src/context/prune.ts";
import type { ContextBlock } from "../../../../packages/protocol/src/session-catalog.ts";
import type { ControlResult, LibrarySession } from "./control.ts";

/** The runtime's compaction states, as the readback names them. */
export type ContextPhase =
  | "ready"
  | "awaiting-consent"
  | "preparing"
  | "committed"
  | "declined"
  | "failed"
  | "cancelled"
  | "blocked";

/** What the runtime says would make it compact: `none`, or the threshold or limit reached. */
export type ContextTrigger = ContextCapacity["trigger"];

/** Where the session's compaction stands. */
export interface CompactionState {
  readonly phase: ContextPhase;
  /** The compaction the run waits for an answer to; absent unless `phase` is `awaiting-consent`. */
  readonly planId?: string;
}

interface ContextBlocksControl {
  /** The saved conversation as the next request would carry it, oldest first. */
  list(): Promise<readonly ContextBlock[]>;
  /** Leave the completed turn `turnId` out of future requests; the saved messages stay on disk. */
  drop(turnId: string): Promise<ControlResult>;
}

/** What a prune of tool results from the model's requests reports: dropped and skipped ones, or restored ids. */
export type PruneOutcome =
  | PruneReport
  | { readonly mode: "restore"; readonly restored: readonly string[] };
export type PruneAsk =
  | PruneRequest
  | { readonly mode: "restore"; readonly effectIds?: readonly string[] };

/** What the runtime offers to inspect and empty the active session's context; absent when it cannot. */
export interface ContextControl {
  /**
   * Empty the active session's context in place: later requests carry none of what was said so far.
   * The title, settings and files stay, and the saved messages stay on disk. Refuses while a run is active.
   */
  clearContext?: () => Promise<ControlResult>;
  /** The blocks of the active session's context and a way to drop one. */
  contextBlocks?: ContextBlocksControl | undefined;
  /**
   * Leave old tool results out of the model's requests (never out of the saved conversation), or send
   * them again. `dryRun` only reports. Rejects with the runtime's reason; absent when it cannot.
   */
  pruneContext?: ((request: PruneAsk, dryRun: boolean) => Promise<PruneOutcome>) | undefined;
}

/** Library deletion and what is left to delete, apart from the rest of the library control. */
export interface LibraryRemoval {
  /**
   * Erase one stored session and its own data (shared stored outputs stay). Refuses the session the
   * runtime is serving. Absent when the runtime cannot delete.
   */
  remove?: (
    session: Pick<LibrarySession, "id">,
  ) => Promise<ControlResult & { /** Nothing was saved in it. */ readonly missing?: true }>;
  /** How many private sessions are left in this folder that no open window will erase. */
  leftPrivate?: () => Promise<number>;
}

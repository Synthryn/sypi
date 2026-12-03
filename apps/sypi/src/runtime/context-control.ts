import type { ContextBlock } from "../../../../packages/protocol/src/session-catalog.ts";
import type { ControlResult, LibrarySession } from "./control.ts";

export interface ContextBlocksControl {
  /** The saved conversation as the next request would carry it, oldest first. */
  list(): Promise<readonly ContextBlock[]>;
  /** Leave the completed turn `turnId` out of future requests; the saved messages stay on disk. */
  drop(turnId: string): Promise<ControlResult>;
}

/** What the runtime offers to inspect and empty the active session's context; absent when it cannot. */
export interface ContextControl {
  /**
   * Empty the active session's context in place: later requests carry none of what was said so far.
   * The title, settings and files stay, and the saved messages stay on disk. Refuses while a run is active.
   */
  clearContext?: () => Promise<ControlResult>;
  /** The blocks of the active session's context and a way to drop one. */
  contextBlocks?: ContextBlocksControl | undefined;
}

/** Library deletion, apart from the rest of the library control. */
export interface LibraryRemoval {
  /**
   * Erase one stored session and its own data (shared stored outputs stay). Refuses the session the
   * runtime is serving. Absent when the runtime cannot delete.
   */
  remove?: (session: Pick<LibrarySession, "id">) => Promise<ControlResult>;
}

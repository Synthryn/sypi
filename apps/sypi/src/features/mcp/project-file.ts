import type { McpProjectFileView } from "../../../../../packages/runtime/src/mcp/project-file.ts";
import type { McpSource } from "../../runtime/mcp.ts";
import { createStore, type Store } from "../../state/create-store.ts";

export interface ProjectFileState {
  readonly status: "idle" | "loading" | "ready" | "failed";
  readonly view: McpProjectFileView | undefined;
  readonly error: string | undefined;
  /** The candidate an approval is being sent for. */
  readonly approving: string | undefined;
}

export interface ProjectFile {
  readonly state: Store<ProjectFileState>;
  readonly load: () => Promise<void>;
  /** Approve exactly the candidate that was shown: `digest` is the one on screen, never a fresh read. */
  readonly approve: (id: string, digest: string) => Promise<void>;
}

/** The servers the workspace's `.mcp.json` lists, and the approval of one exact command. */
export function createProjectFile(
  list: NonNullable<McpSource["projectFile"]>,
  approveOne: NonNullable<McpSource["approveProjectFile"]>,
  saved: () => Promise<void>,
): ProjectFile {
  const state = createStore<ProjectFileState>({
    status: "idle",
    view: undefined,
    error: undefined,
    approving: undefined,
  });
  const patch = (next: Partial<ProjectFileState>): void => state.set((s) => ({ ...s, ...next }));
  let requests = 0;
  const load = async (): Promise<void> => {
    const mine = ++requests;
    patch({ status: "loading" });
    const listing = await list();
    if (mine !== requests) return;
    if (listing.ok) patch({ status: "ready", view: listing.file });
    else patch({ status: "failed", view: undefined, error: listing.reason });
  };
  return {
    state,
    load,
    async approve(id, digest) {
      patch({ approving: id, error: undefined });
      const result = await approveOne(id, digest);
      patch({ approving: undefined, ...(result.ok ? {} : { error: result.reason }) });
      // A refusal usually means the file changed: show it as it reads now.
      await Promise.all([load(), result.ok ? saved() : Promise.resolve()]);
    },
  };
}

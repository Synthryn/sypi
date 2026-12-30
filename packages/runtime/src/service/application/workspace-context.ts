import { statSync } from "node:fs";
import { canonicalSkillProjectIdentity } from "../../skills/settings.ts";
import { workspaceProfileSelection } from "../../profiles/workspace-selection.ts";
import { FOLDER_REFUSED } from "../../../../protocol/src/private-stream.ts";
import { stateInsideWorkspace } from "../../storage/private-files.ts";
import type { RuntimeContext } from "./context.ts";

/** One folder the runtime serves windows in. */
export interface WorkspaceContext {
  /** The folder as a window named it. */
  readonly directory: string;
  /** The folder's real path when it was first opened; folder settings are keyed by it. */
  readonly identity: string;
  /** Whether the folder still resolves to `identity`: false once it is moved, removed or relinked. */
  identityIsCurrent(): boolean;
}

export function workspaceContext(directory: string, identity: string): WorkspaceContext {
  return {
    directory,
    identity,
    identityIsCurrent() {
      try {
        return canonicalSkillProjectIdentity(directory) === identity;
      } catch {
        return false;
      }
    },
  };
}

/** Where the folder remembers the profile its windows start on. */
export function selectionOf(
  ctx: RuntimeContext,
  workspace: WorkspaceContext,
): RuntimeContext["profileSelection"] {
  return workspace === ctx.launchWorkspace
    ? ctx.profileSelection
    : workspaceProfileSelection(ctx.stateDirectory, workspace.directory);
}

/** The real path of an existing absolute folder, or undefined. */
export function folderIdentity(directory: string): string | undefined {
  try {
    if (!statSync(directory).isDirectory()) return undefined;
    return canonicalSkillProjectIdentity(directory);
  } catch {
    return undefined;
  }
}

/**
 * Binds the connection's window to `directory` on its first open that names one. Naming the same folder
 * again is fine; another folder is refused, since the window's chats, queue and tools work there.
 */
export function bindWorkspace(
  ctx: RuntimeContext,
  connectionId: string,
  directory: unknown,
): { code: number; message: string } | undefined {
  if (typeof directory !== "string") return { code: -32602, message: "invalid parameters" };
  const identity = folderIdentity(directory);
  if (identity === undefined) return { code: -32602, message: `no folder at ${directory}` };
  const bound = ctx.windows.get(connectionId)?.workspace;
  if (bound !== undefined)
    return bound.identity === identity
      ? undefined
      : { code: -32004, message: `this window already works in ${bound.directory}` };
  const refusal = stateInsideWorkspace(ctx.stateDirectory, identity);
  if (refusal !== undefined) return { code: FOLDER_REFUSED, message: refusal };
  let workspace = ctx.workspaces.get(identity);
  if (workspace === undefined) {
    workspace = workspaceContext(directory, identity);
    ctx.workspaces.set(identity, workspace);
  }
  ctx.bindWindow(connectionId, workspace);
  void ctx.sweepLeftovers(identity);
  return undefined;
}

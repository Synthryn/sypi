import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { failure } from "./control.ts";

type Peer = Pick<RemoteProfilePeer, "workspaceDirectories">;

/** The directories the workspace now holds, or why a change was refused. */
export type DirectoriesResult =
  | {
      readonly ok: true;
      readonly directories: readonly string[];
      /** The broad roots among `directories` (the filesystem root, home, system folders, a parent of the workspace), each with why. */
      readonly warnings: readonly { readonly path: string; readonly reason: string }[];
    }
  | { readonly ok: false; readonly reason: string };

/**
 * Extra directories of the workspace. Every session there shares them (the runtime keeps them by
 * workspace in its private state, never in the profile or the repository), and a change reaches
 * the next run: a run already admitted keeps the roots it started with.
 */
export interface DirectoriesControl {
  /** What the workspace holds now, read from the runtime. */
  list(): Promise<DirectoriesResult>;
  /** Adds the existing directory at the absolute `path`; the runtime refuses unsafe roots. */
  add(path: string): Promise<DirectoriesResult>;
  /** Takes `path` out again; refuses one that was not added. */
  remove(path: string): Promise<DirectoriesResult>;
}

/** The runtime's per-workspace directories, one change at a time so two quick commands never interleave. */
export function workspaceDirectories(peer: Peer): DirectoriesControl {
  let turn: Promise<unknown> = Promise.resolve();
  const ask = (action: "list" | "add" | "remove", path?: string): Promise<DirectoriesResult> => {
    const run = turn.then(() => peer.workspaceDirectories(action, path)).catch(failure);
    turn = run;
    return run;
  };
  return {
    list: () => ask("list"),
    add: (path) => ask("add", path),
    remove: (path) => ask("remove", path),
  };
}

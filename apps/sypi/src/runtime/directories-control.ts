import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { failure } from "./control.ts";

type Peer = Pick<RemoteProfilePeer, "sessionDirectories">;

/** The directories the session now holds, or why a change was refused. */
export type DirectoriesResult =
  | { readonly ok: true; readonly directories: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/**
 * Extra directories of the session's workspace. They belong to the served session alone (the
 * runtime keeps them by workspace and session, never in the profile), are saved with it, and a
 * change reaches the next run: a run already admitted keeps the roots it started with.
 */
export interface DirectoriesControl {
  /** What the session holds now, read from the runtime. */
  list(): Promise<DirectoriesResult>;
  /** Adds the existing directory at the absolute `path`; the runtime refuses unsafe roots. */
  add(path: string): Promise<DirectoriesResult>;
  /** Takes `path` out again; refuses one that was not added. */
  remove(path: string): Promise<DirectoriesResult>;
}

/** The runtime's per-session directories, one change at a time so two quick commands never interleave. */
export function sessionDirectories(peer: Peer): DirectoriesControl {
  let turn: Promise<unknown> = Promise.resolve();
  const ask = (action: "list" | "add" | "remove", path?: string): Promise<DirectoriesResult> => {
    const run = turn.then(() => peer.sessionDirectories(action, path)).catch(failure);
    turn = run;
    return run;
  };
  return {
    list: () => ask("list"),
    add: (path) => ask("add", path),
    remove: (path) => ask("remove", path),
  };
}

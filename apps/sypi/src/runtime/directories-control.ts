import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  MAX_ADDED_DIRECTORIES,
  NO_DIRECTORIES,
  parseDirectorySetting,
} from "../../../../packages/runtime/src/context/added-directories.ts";
import { failure } from "./control.ts";

type Peer = Pick<RemoteProfilePeer, "loadDraft" | "setContextSettings" | "saveDraft">;

/** The directories the session now holds, or why a change was refused. */
export type DirectoriesResult =
  | { readonly ok: true; readonly directories: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/**
 * Extra directories of the session's workspace. They belong to the session (its profile), are saved
 * with it, and a change reaches the wanted run: a run already admitted keeps the roots it started with.
 */
export interface DirectoriesControl {
  /** What the session holds now, read from the runtime. */
  list(): Promise<DirectoriesResult>;
  /** Adds the existing directory at the absolute `path`. */
  add(path: string): Promise<DirectoriesResult>;
  /** Takes `path` out again; refuses one that was not added. */
  remove(path: string): Promise<DirectoriesResult>;
}

/**
 * Added directories live in the attached profile's draft (`context.directories`, saved at once so a
 * restart keeps them), which the runtime reads from the snapshot it admits each run with.
 */
export function profileDirectories(
  peer: Peer,
  profile: () => string | undefined,
): DirectoriesControl {
  let turn: Promise<unknown> = Promise.resolve();
  const held = async (id: string): Promise<readonly string[]> => {
    const stored = (await peer.loadDraft(id)).sections.context.values["directories"];
    return parseDirectorySetting(typeof stored === "string" ? stored : NO_DIRECTORIES) ?? [];
  };
  /** One change at a time, so two quick commands never overwrite each other. */
  const change = (
    edit: (current: readonly string[]) => Promise<readonly string[] | string>,
  ): Promise<DirectoriesResult> => {
    const run = turn.then(async (): Promise<DirectoriesResult> => {
      const id = profile();
      if (id === undefined) return { ok: false, reason: "no profile is open" };
      try {
        const current = await held(id);
        const wanted = await edit(current);
        if (typeof wanted === "string") return { ok: false, reason: wanted };
        if (wanted.length === current.length && wanted.every((path, at) => path === current[at]))
          return { ok: true, directories: current };
        await peer.setContextSettings(id, { updates: { directories: JSON.stringify(wanted) } });
        const saved = await peer.saveDraft(id);
        if (saved.status === "invalid") return { ok: false, reason: saved.error };
        if (saved.status === "conflict")
          return { ok: false, reason: "the profile changed elsewhere; try again" };
        return { ok: true, directories: wanted };
      } catch (error) {
        return failure(error);
      }
    });
    turn = run;
    return run;
  };
  return {
    list: () => change((current) => Promise.resolve(current)),
    add: (path) =>
      change(async (current) => {
        if (!isAbsolute(path)) return `${path} is not an absolute path`;
        const physical = await realpath(path).catch(() => undefined);
        if (physical === undefined) return `${path} does not exist`;
        if (!(await stat(physical)).isDirectory()) return `${path} is not a directory`;
        if (current.includes(physical)) return `${physical} is already added`;
        if (current.length >= MAX_ADDED_DIRECTORIES)
          return `a session holds at most ${MAX_ADDED_DIRECTORIES} added directories`;
        return [...current, physical];
      }),
    remove: (path) =>
      change((current) =>
        Promise.resolve(
          current.includes(path)
            ? current.filter((kept) => kept !== path)
            : `${path} was not added`,
        ),
      ),
  };
}

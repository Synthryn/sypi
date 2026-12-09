import { isAbsolute, relative, sep } from "node:path";
import type { ActionResult } from "../../actions/registry.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { DirectoriesResult } from "../../runtime/directories-control.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { postNotice } from "../../state/notice.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { resolveDirectory } from "../session-commands/directory.ts";
import { fill } from "../../text/template.ts";

export const DIRS_OPEN = "session.dirs";
export const DIRS_ADD = "session.dirs.add";
export const DIRS_REMOVE = "session.dirs.remove";

export interface Directories {
  /** Whether the `/dirs` sheet is open. */
  readonly sheet: Store<boolean>;
  /** Adds the directory `argument` names (absolute, `~` or relative to the workspace). */
  add(argument: string): Promise<ActionResult>;
  remove(path: string): Promise<ActionResult>;
  /** Reads what the workspace holds from the runtime into the app state. */
  sync(): Promise<void>;
}

const inside = (root: string, path: string): boolean => {
  const rest = relative(root, path);
  return rest === "" || (rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest));
};

/**
 * The workspace's added directories: the runtime holds them (shared by every session there), the app state
 * mirrors them for the explorer and the composer's file mentions, and this reads and changes them.
 */
export function createDirectories(deps: {
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly config: Store<SypiConfig>;
  readonly control: RuntimeControl;
}): Directories {
  const { client, app, config, control } = deps;
  const sheet = createStore(false);
  const words = () => config.get().directories;
  const publish = (result: Extract<DirectoriesResult, { ok: true }>): void =>
    app.set((state) => ({
      ...state,
      directories: result.directories,
      directoryWarnings: result.warnings,
    }));
  const fail = (reason: string): ActionResult => {
    postNotice(client, fill(words().failed, { reason }));
    return { ok: false, reason };
  };

  async function sync(): Promise<void> {
    const session = client.get().activeSessionId;
    const result = await control.directories?.list();
    // A read that finished after the person moved to another session is that session's no more.
    if (result?.ok === true && client.get().activeSessionId === session) publish(result);
  }

  return {
    sheet,
    sync,
    async add(argument) {
      const input = argument.trim();
      if (input === "") return { ok: false, reason: words().usage };
      const directories = control.directories;
      if (directories === undefined) return fail(words().unavailable);
      const workspace = app.get().runtime?.workspace ?? process.cwd();
      const found = resolveDirectory(input, workspace);
      if (!found.ok) return fail(found.reason);
      if (inside(workspace, found.path))
        return fail(fill(words().inWorkspace, { path: found.path }));
      const result = await directories.add(found.path);
      if (!result.ok) return fail(result.reason);
      publish(result);
      postNotice(client, fill(words().added, { path: found.path }));
      const broad = result.warnings.find((warning) => warning.path === found.path);
      if (broad) postNotice(client, fill(words().warning, { reason: broad.reason }));
      return { ok: true };
    },
    async remove(path) {
      const directories = control.directories;
      if (directories === undefined) return fail(words().unavailable);
      const result = await directories.remove(path);
      if (!result.ok) return fail(result.reason);
      publish(result);
      postNotice(client, fill(words().removed, { path }));
      return { ok: true };
    },
  };
}

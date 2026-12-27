import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, parse, relative, sep } from "node:path";
import { inside, refuseAddedRoot } from "../context/added-root-policy.ts";
import { createManagedFileTools } from "./managed-files.ts";
import { NATIVE_HOST, trueNames, windowsPathRefusal } from "./windows-paths.ts";
import {
  type ManagedFileOwnerPort,
  type ManagedFileToolPort,
  type ManagedFileToolsInput,
} from "./managed-files/types.ts";

type WriteCall = Parameters<NonNullable<ManagedFileToolPort["write"]>>[0];

/**
 * The physical paths of the directories added to the workspace, as one run will use them: each
 * must still be the very directory that was stored (a path that has since become, or runs through,
 * a symlink is dropped), outside the workspace and SyPi's own state, and listed once. A root that
 * vanished or is not a directory is left out, so the run never sees authority over it.
 */
export async function resolveAddedRoots(
  listed: readonly string[],
  workspaceRoot: string,
  stateDirectory: string,
): Promise<readonly string[]> {
  if (listed.length === 0) return [];
  const workspace = await realpath(workspaceRoot);
  const roots: string[] = [];
  for (const directory of listed) {
    try {
      const physical = await realpath(directory);
      if (
        physical !== directory ||
        !(await lstat(physical)).isDirectory() ||
        refuseAddedRoot(physical, { workspace, stateDirectory }) !== undefined ||
        roots.includes(physical)
      )
        continue;
      roots.push(physical);
    } catch {
      // Gone since it was added: not available to this run.
    }
  }
  return roots;
}

/**
 * An absolute path inside `root`, as its relative form. Links are followed only on the way to the
 * root (`/tmp` for `/private/tmp`): what follows it stays as named, for the tools' symlink checks.
 */
async function belowRoot(root: string, path: string): Promise<string | undefined> {
  const parts = path.split(sep);
  for (let end = 1; end <= parts.length; end++) {
    // The first prefix keeps its separator: `/`, and on Windows `C:\` rather than `C:` (its cwd).
    const prefix = end === 1 ? `${parts[0]}${sep}` : parts.slice(0, end).join(sep);
    const physical = await realpath(prefix).catch(() => undefined);
    if (physical === undefined) return undefined;
    if (physical === root) return parts.slice(end).join("/") || ".";
  }
  return undefined;
}

interface AddedRoot {
  readonly root: string;
  readonly tools: ManagedFileToolPort;
}

/** The tools of each added root: the workspace's own checks and root-wide grants, approvals marked as the root's. */
async function openAddedRoots(
  input: ManagedFileToolsInput,
  directories: readonly string[],
): Promise<readonly AddedRoot[]> {
  const owner = input.owner;
  // The approval names the root it is about, so a decision can never be read as the workspace's.
  const addedOwner: ManagedFileOwnerPort = {
    requestEdit: (request) => owner.requestEdit({ ...request, addedRoot: true }),
    ...(owner.requestRead
      ? {
          requestRead: (request, signal) =>
            owner.requestRead?.({ ...request, addedRoot: true }, signal) ??
            Promise.resolve(undefined),
        }
      : {}),
    ...(owner.requestWrite
      ? {
          requestWrite: (request) =>
            owner.requestWrite?.({ ...request, addedRoot: true }) ?? Promise.resolve(undefined),
        }
      : {}),
    isRevoked: (grantId) => owner.isRevoked(grantId),
    isRevokedNow: (...grantIds) => owner.isRevokedNow(...grantIds),
  };
  const policy = {
    ...input.policy,
    grants: input.policy.grants.filter(
      (grant) => grant.directory === "." || grant.directory === "./",
    ),
  };
  const roots: AddedRoot[] = [];
  // Longest first, so a root inside another one is found before the one around it.
  for (const root of directories.toSorted((a, b) => b.length - a.length)) {
    try {
      roots.push({
        root,
        tools: await createManagedFileTools({
          root,
          execution: input.execution,
          scope: input.scope,
          policy,
          owner: addedOwner,
          journal: input.journal,
          ...(input.originalStore === undefined ? {} : { originalStore: input.originalStore }),
          ...(input.consent === undefined ? {} : { consent: input.consent }),
          ...(input.envFiles === undefined ? {} : { envFiles: input.envFiles }),
          addedRoot: true,
        }),
      });
    } catch {
      // A root that cannot be opened is simply not part of this run.
    }
  }
  return roots;
}

/**
 * The managed file tools for the workspace root plus the roots added to the workspace. A relative path
 * means the workspace root; an absolute path must lie inside an added root or the workspace, and is
 * handled by that root's own tools, so each root gets the same symlink, identity, grant and revision
 * checks (an added root takes the workspace's root-wide grants). Any other absolute path is denied,
 * and the model is told why.
 */
export async function createRootedFileTools(
  input: ManagedFileToolsInput & { readonly directories: readonly string[] },
): Promise<ManagedFileToolPort> {
  const { directories, ...rest } = input;
  const main = await createManagedFileTools(rest);
  const added = directories.length === 0 ? [] : await openAddedRoots(rest, directories);
  const workspace = await realpath(rest.root);
  const route = async (
    given: string,
  ): Promise<{ tools: ManagedFileToolPort; path: string } | undefined> => {
    if (!isAbsolute(given)) return { tools: main, path: given };
    let path = given;
    if (NATIVE_HOST.windows) {
      // Refused forms stay outside every root; the rest is matched in the disk's spelling.
      if (windowsPathRefusal(given) !== undefined) return undefined;
      // Normalised first: `..` and empty names are not names the disk could answer for.
      const normal = NATIVE_HOST.path.normalize(given);
      const top = parse(normal).root;
      const names = normal.slice(top.length).split(/[\\/]/u).filter(Boolean);
      path = NATIVE_HOST.path.join(top, ...trueNames(NATIVE_HOST, top, names));
    }
    const found = added.find((entry) => inside(entry.root, path));
    if (found) return { tools: found.tools, path: relative(found.root, path).split(sep).join("/") };
    const below = await belowRoot(workspace, path);
    return below === undefined ? undefined : { tools: main, path: below };
  };
  const denied = {
    status: "denied",
    reason: "policy",
    detail:
      "that path is outside the workspace and its added folders; name a file inside the workspace, relative to its root",
  } as const;
  const canWrite = main.write !== undefined || added.some((entry) => entry.tools.write);
  const { write: _write, ...shared } = main;
  return {
    ...shared,
    read: async (call) => {
      const routed = await route(call.path);
      return routed ? routed.tools.read({ ...call, path: routed.path }) : denied;
    },
    search: async (call) => {
      const routed = await route(call.path);
      return routed ? routed.tools.search({ ...call, path: routed.path }) : denied;
    },
    edit: async (call) => {
      const routed = await route(call.path);
      return routed ? routed.tools.edit({ ...call, path: routed.path }) : denied;
    },
    ...(canWrite
      ? {
          write: async (call: WriteCall) => {
            const routed = await route(call.path);
            if (!routed) return denied;
            return (
              routed.tools.write?.({ ...call, path: routed.path }) ?? {
                status: "denied",
                reason: "policy",
              }
            );
          },
        }
      : {}),
  };
}

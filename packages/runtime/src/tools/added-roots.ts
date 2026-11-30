import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { parseDirectorySetting } from "../context/added-directories.ts";
import {
  createManagedFileTools,
  type ManagedFileOwnerPort,
  type ManagedFileToolPort,
  type ManagedFileToolsInput,
} from "./managed-files.ts";

type WriteCall = Parameters<NonNullable<ManagedFileToolPort["write"]>>[0];

const inside = (root: string, path: string): boolean => {
  const rest = relative(root, path);
  return rest === "" || (rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest));
};

/**
 * The physical paths of the directories a session added, as one run will use them: each must still
 * be a real directory, outside the workspace (which already covers it) and listed once. A root that
 * vanished or is not a directory is left out, so the run never sees authority over it.
 */
export async function resolveAddedRoots(
  setting: string,
  workspaceRoot: string,
): Promise<readonly string[]> {
  const listed = parseDirectorySetting(setting) ?? [];
  if (listed.length === 0) return [];
  const workspace = await realpath(workspaceRoot);
  const roots: string[] = [];
  for (const directory of listed) {
    try {
      const physical = await realpath(directory);
      if (
        !(await lstat(physical)).isDirectory() ||
        inside(workspace, physical) ||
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
 * The managed file tools for the workspace root plus the roots a session added. A relative path
 * means the workspace root as before; an absolute path must lie inside one added root and is then
 * handled by that root's own tools, so each root gets the very same symlink, identity, grant and
 * revision checks as the workspace (an added root takes the workspace's root-wide grants). An
 * absolute path inside no root is denied like any path the policy does not cover.
 */
export async function createRootedFileTools(
  input: ManagedFileToolsInput & { readonly directories: readonly string[] },
): Promise<ManagedFileToolPort> {
  const { directories, ...rest } = input;
  const main = await createManagedFileTools(rest);
  const added = directories.length === 0 ? [] : await openAddedRoots(rest, directories);
  const route = (path: string): { tools: ManagedFileToolPort; path: string } | undefined => {
    if (!isAbsolute(path)) return { tools: main, path };
    const found = added.find((entry) => inside(entry.root, path));
    return found && { tools: found.tools, path: relative(found.root, path).split(sep).join("/") };
  };
  const denied = Promise.resolve({ status: "denied", reason: "policy" } as const);
  const canWrite = main.write !== undefined || added.some((entry) => entry.tools.write);
  const { write: _write, ...shared } = main;
  return {
    ...shared,
    read: async (call) => {
      const routed = route(call.path);
      return routed ? routed.tools.read({ ...call, path: routed.path }) : denied;
    },
    search: async (call) => {
      const routed = route(call.path);
      return routed ? routed.tools.search({ ...call, path: routed.path }) : denied;
    },
    edit: async (call) => {
      const routed = route(call.path);
      return routed ? routed.tools.edit({ ...call, path: routed.path }) : denied;
    },
    ...(canWrite
      ? {
          write: async (call: WriteCall) => {
            const routed = route(call.path);
            return (routed && routed.tools.write?.({ ...call, path: routed.path })) || denied;
          },
        }
      : {}),
  };
}

import { join } from "node:path";
import { sessionRegistryDirectory } from "../../commands/session-registry.ts";
import { openWorkspaceDirectories } from "../../context/workspace-directories.ts";
import { RuntimeCommandExecutionOwner } from "../../sessions/command-execution.ts";
import type { RuntimeFileExecutionOwner } from "../../sessions/file-execution.ts";
import type { FrozenFileSelection } from "../../sessions/file-execution-context.ts";
import { resolveAddedRoots } from "../../tools/added-roots.ts";
import type { GrantEnforcement, GrantService } from "../grants.ts";
import { restrictGrants } from "../unattended-grants.ts";
import type { RuntimeContext } from "./context.ts";
import { digest } from "./rpc-frames.ts";
import type { WorkspaceContext } from "./workspace-context.ts";

/** What runs, approvals and grants in one folder work with; built on the folder's first request. */
export interface FolderOwners {
  readonly workspace: WorkspaceContext;
  /** Where the folder's configured command sources are recorded. */
  readonly legacyProfileId: string;
  readonly grants: GrantService;
  readonly commands: RuntimeCommandExecutionOwner;
  readonly files: RuntimeFileExecutionOwner;
  /** The directories the user added to the folder. */
  readonly directories: RuntimeContext["workspaceDirectories"];
  /** The physical roots added to the folder, as every session there sees them now. */
  addedRoots(): Promise<readonly string[]>;
}

/** The grants a run in the folder works under; a pre-approved unattended run sees only `listed`. */
export function runGrants(
  folder: Pick<FolderOwners, "grants">,
  listed: ReadonlySet<string> | undefined,
): GrantEnforcement {
  return listed ? restrictGrants(folder.grants.enforcement, listed) : folder.grants.enforcement;
}

/** Puts the commands a run in the folder wants to run to the windows working there. */
export function approveCommandsIn(
  ctx: RuntimeContext,
  folder: Pick<FolderOwners, "workspace">,
): RuntimeContext["requestCommandApproval"] {
  return (prompt, action) => ctx.requestCommandApproval(prompt, action, folder.workspace.directory);
}

/**
 * The folder's owners, built once. The launch folder's are the ones startup builds; a folder whose
 * configured command sources changed is refused, with the reason, each time it is asked for.
 */
export function ownersOf(ctx: RuntimeContext, workspace: WorkspaceContext): Promise<FolderOwners> {
  let owners = ctx.folderOwners.get(workspace.identity);
  if (owners === undefined) {
    owners = buildOwners(ctx, workspace);
    ctx.folderOwners.set(workspace.identity, owners);
    owners.catch(() => {
      if (ctx.folderOwners.get(workspace.identity) === owners)
        ctx.folderOwners.delete(workspace.identity);
    });
  }
  return owners;
}

/**
 * The owners of the folder a run was admitted in, as its frozen selection names it; a run admitted
 * before folders were recorded ran in the launch folder. A folder with no owners is refused.
 */
export function ownersOfAdmitted(
  ctx: RuntimeContext,
  frozen: { readonly execution?: unknown } | undefined,
): Promise<FolderOwners> {
  const identity =
    (frozen?.execution as FrozenFileSelection | undefined)?.workspaceIdentity ||
    ctx.launchWorkspace.identity;
  return (
    ctx.folderOwners.get(identity) ??
    Promise.reject(new Error("this run's folder is not open in this runtime"))
  );
}

/** Where a folder's configured command sources are recorded. */
export function legacyProfileIdOf(identity: string): string {
  return `legacy-command:${digest(identity)}`;
}

/**
 * The folder's command owner. Configured command sources are recorded on first sight; one whose
 * definition changed since is refused, and one the user revoked stays revoked.
 */
export async function commandOwnerIn(
  ctx: RuntimeContext,
  directory: string,
  legacyProfileId: string,
): Promise<RuntimeCommandExecutionOwner> {
  const commands = new RuntimeCommandExecutionOwner({
    workspaceRoot: directory,
    originalsDirectory: join(ctx.stateDirectory, "originals"),
    registry: sessionRegistryDirectory(ctx.stateDirectory),
    ...(ctx.options.commandPolicy === undefined ? {} : { policy: ctx.options.commandPolicy }),
  });
  const legacySources = (await ctx.journal.grants.read(legacyProfileId)).legacySources;
  for (const grant of commands.settingsSummary({}).grants) {
    const old = legacySources.find((source) => source.sourceId === grant.id);
    if (!old)
      await ctx.journal.grants.recordLegacy(legacyProfileId, {
        sourceId: grant.id,
        executable: grant.executable,
        directory: grant.directory,
        requireUserApproval: grant.requireUserApproval,
        status: "configured",
      });
    else if (
      old.executable !== grant.executable ||
      old.directory !== grant.directory ||
      old.requireUserApproval !== grant.requireUserApproval
    )
      throw new Error("legacy configured command source changed; choose a new source id");
    else if (old.status !== "configured") commands.revokeGrant(grant.id);
  }
  return commands;
}

/** The physical roots added to the folder, read fresh each time. */
export function addedRootsIn(
  ctx: RuntimeContext,
  directory: string,
  directories: Pick<ReturnType<typeof openWorkspaceDirectories>, "read">,
): () => Promise<readonly string[]> {
  return async () => {
    try {
      return await resolveAddedRoots(directories.read(), directory, ctx.stateDirectory);
    } catch (error) {
      // Fail closed: no root is added while the saved list cannot be read.
      ctx.reportFailure("the added directories cannot be read; none are applied", error);
      return [];
    }
  };
}

async function buildOwners(
  ctx: RuntimeContext,
  workspace: WorkspaceContext,
): Promise<FolderOwners> {
  const legacyProfileId = legacyProfileIdOf(workspace.identity);
  const grants = ctx.grantService.forWorkspace(workspace.identity, legacyProfileId);
  const commands = await commandOwnerIn(ctx, workspace.directory, legacyProfileId);
  const directories = openWorkspaceDirectories(ctx.stateDirectory, workspace.directory);
  const addedRoots = addedRootsIn(ctx, workspace.directory, directories);
  const partial = { workspace, legacyProfileId, grants, commands, directories, addedRoots };
  return { ...partial, files: ctx.fileOwnerFor(partial) };
}

import { join } from "node:path";
import { sessionRegistryDirectory } from "../../commands/session-registry.ts";
import { openWorkspaceDirectories } from "../../context/workspace-directories.ts";
import {
  RuntimeCommandExecutionOwner,
  type RuntimeCommandSettingsSummary,
} from "../../sessions/command-execution.ts";
import type { RuntimeFileExecutionOwner } from "../../sessions/file-execution.ts";
import type { FrozenFileSelection } from "../../sessions/file-execution-context.ts";
import type { McpConnectionRuntime } from "../../mcp/connection-runtime.ts";
import type { HostScope } from "../../plugins/dispatch.ts";
import { resolveAddedRoots } from "../../tools/added-roots.ts";
import type { GrantEnforcement, GrantService } from "../grants.ts";
import { restrictGrants } from "../unattended-grants.ts";
import type { RuntimeContext } from "./context.ts";
import type { SessionContext } from "./runtime-state.ts";
import { digest } from "./rpc-frames.ts";
import { folderIdentity, workspaceContext, type WorkspaceContext } from "./workspace-context.ts";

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
  readonly mcp: McpConnectionRuntime;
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
 * before folders were recorded ran in the launch folder. A folder no window has open is refused.
 */
export async function ownersOfAdmitted(
  ctx: RuntimeContext,
  frozen: { readonly execution?: unknown } | undefined,
): Promise<FolderOwners> {
  const identity =
    (frozen?.execution as FrozenFileSelection | undefined)?.workspaceIdentity ||
    ctx.launchWorkspace.identity;
  const built = ctx.folderOwners.get(identity);
  if (built !== undefined) return built;
  // A window shows its chat before its first request has built the folder's owners.
  const workspace = ctx.workspaces.get(identity);
  if (workspace === undefined) throw new Error("this run's folder is not open in this runtime");
  return ownersOf(ctx, workspace);
}

/** The folder a run was admitted in; one admitted before folders were recorded ran in the launch folder. */
export function admittedWorkspace(
  ctx: RuntimeContext,
  frozen: { readonly execution?: unknown } | undefined,
): { readonly identity: string; readonly root: string } {
  const execution = frozen?.execution as FrozenFileSelection | undefined;
  return execution?.workspaceIdentity
    ? { identity: execution.workspaceIdentity, root: execution.workspaceRoot }
    : { identity: ctx.launchWorkspace.identity, root: ctx.workspaceDirectory };
}

/** The plugin hosts an admitted run calls: its profile's, in the folder it was admitted in. */
export function runHostScope(
  ctx: RuntimeContext,
  admitted: {
    readonly admission: { readonly frozenSelection?: { readonly execution?: unknown } };
    readonly execution: { readonly profileId: string };
  },
): HostScope & { readonly workspaceIdentity: string } {
  return {
    profileId: admitted.execution.profileId,
    workspaceIdentity: admittedWorkspace(ctx, admitted.admission.frozenSelection).identity,
  };
}

/**
 * The folder whose windows see a queued run: the one it was admitted in while that path still leads
 * there. One admitted before folders were recorded, or whose folder was since moved, removed or
 * relinked, shows in the launch folder, which can remove it; resuming it is still refused.
 */
export function admittedFolder(
  ctx: RuntimeContext,
  frozen: { readonly execution?: unknown } | undefined,
): string {
  const execution = frozen?.execution as FrozenFileSelection | undefined;
  return execution?.workspaceIdentity && frozenFolderResolves(execution)
    ? execution.workspaceIdentity
    : ctx.launchWorkspace.identity;
}

/** Whether the run's recorded folder path still leads to the folder it was admitted in. */
export function frozenFolderResolves(execution: FrozenFileSelection): boolean {
  return folderIdentity(execution.workspaceRoot) === execution.workspaceIdentity;
}

/**
 * The owners a queued run resumes with: those of the folder it was admitted in, opened again after a
 * restart, or undefined once that folder was moved, removed or relinked. A run admitted before
 * folders were recorded resumes in the launch folder.
 */
export function ownersToResume(
  ctx: RuntimeContext,
  frozen: { readonly execution?: unknown } | undefined,
): Promise<FolderOwners> | undefined {
  const execution = frozen?.execution as FrozenFileSelection | undefined;
  const identity = execution?.workspaceIdentity;
  if (!execution || !identity || identity === ctx.launchWorkspace.identity)
    return ownersOf(ctx, ctx.launchWorkspace);
  if (!frozenFolderResolves(execution)) return undefined;
  let workspace = ctx.workspaces.get(identity);
  if (workspace === undefined) {
    workspace = workspaceContext(execution.workspaceRoot, identity);
    ctx.workspaces.set(identity, workspace);
  }
  return ownersOf(ctx, workspace);
}

/**
 * The folder the session works in: the one its first run recorded when this runtime has it open,
 * else the folder of a window showing it, else the launch folder.
 */
export function folderShowing(ctx: RuntimeContext, session: SessionContext): WorkspaceContext {
  const { cwd } = session.state;
  for (const workspace of ctx.workspaces.values())
    if (workspace.directory === cwd) return workspace;
  for (const window of ctx.windows.values())
    if (window.session === session && window.workspace) return window.workspace;
  return ctx.launchWorkspace;
}

/**
 * The chat a window shows in `profileId`, in whichever folder it works; when several windows do,
 * the one that entered its chat last. `seed` stays in the launch folder, so it serves only when no
 * window shows the profile. A private chat is never the answer: only its own window works in it.
 */
export function shownSessionOf<
  Session extends {
    readonly profile: { readonly id: string };
    readonly state: { readonly private?: true };
  },
>(
  ctx: {
    readonly windows: ReadonlyMap<
      string,
      { readonly session: Session; readonly generation: number }
    >;
    readonly seed: Session;
  },
  profileId: string,
): Session | undefined {
  const serves = ({ profile, state }: Session) =>
    profile.id === profileId && state.private !== true;
  let newest: { readonly session: Session; readonly generation: number } | undefined;
  for (const window of ctx.windows.values())
    if (serves(window.session) && window.generation > (newest?.generation ?? -1)) newest = window;
  return newest?.session ?? (serves(ctx.seed) ? ctx.seed : undefined);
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
    redact: (text) => ctx.redactor.text("transcript", text),
    ...(ctx.options.commandPolicy === undefined ? {} : { policy: ctx.options.commandPolicy }),
  });
  const legacySources = (await ctx.journal.grants.read(legacyProfileId)).legacySources;
  for (const grant of commands.settingsSummary({}).grants) {
    const old = legacySources.find((source) => source.sourceId === grant.id);
    const revoked = ctx.revokedCommandSources.has(grant.id);
    if (!old)
      await ctx.journal.grants.recordLegacy(legacyProfileId, {
        sourceId: grant.id,
        executable: grant.executable,
        directory: grant.directory,
        requireUserApproval: grant.requireUserApproval,
        status: revoked ? "revoked" : "configured",
      });
    else if (
      old.executable !== grant.executable ||
      old.directory !== grant.directory ||
      old.requireUserApproval !== grant.requireUserApproval
    )
      throw new Error("legacy configured command source changed; choose a new source id");
    else if (old.status === "configured" && revoked)
      await ctx.journal.grants.recordLegacy(legacyProfileId, { ...old, status: "revoked" });
    if (revoked || (old !== undefined && old.status !== "configured"))
      commands.revokeGrant(grant.id);
  }
  return commands;
}

/** The record every folder shares of the configured command sources the user revoked. */
const REVOKED_COMMAND_SOURCES = "legacy-command:revoked";

/** The configured command sources revoked in any folder, in this launch or an earlier one. */
export async function revokedCommandSources(ctx: RuntimeContext): Promise<Set<string>> {
  const { legacySources } = await ctx.journal.grants.read(REVOKED_COMMAND_SOURCES);
  return new Set(legacySources.map((source) => source.sourceId));
}

/**
 * Revokes a configured command source in every folder: the ones built now stop running it, the
 * revoke is recorded for every folder, and a folder built later, in any launch, starts with it
 * revoked. Every folder stops running it before anything is written, so a failed write cannot
 * leave one still running it.
 */
export async function revokeCommandSource(
  ctx: RuntimeContext,
  revoked: RuntimeCommandSettingsSummary["grants"][number],
): Promise<void> {
  const sourceId = revoked.id;
  ctx.revokedCommandSources.add(sourceId);
  const folders: FolderOwners[] = [];
  for (const built of ctx.folderOwners.values()) {
    const folder = await built.catch(() => undefined);
    if (!folder) continue;
    folder.commands.revokeGrant(sourceId);
    folders.push(folder);
  }
  const shared = await ctx.journal.grants.read(REVOKED_COMMAND_SOURCES);
  if (!shared.legacySources.some((source) => source.sourceId === sourceId))
    await ctx.journal.grants.recordLegacy(REVOKED_COMMAND_SOURCES, {
      sourceId,
      executable: revoked.executable,
      directory: revoked.directory,
      requireUserApproval: revoked.requireUserApproval,
      status: "revoked",
    });
  for (const folder of folders) {
    const source = (await ctx.journal.grants.read(folder.legacyProfileId)).legacySources.find(
      (candidate) => candidate.sourceId === sourceId,
    );
    if (source?.status === "configured")
      await ctx.journal.grants.recordLegacy(folder.legacyProfileId, {
        ...source,
        status: "revoked",
      });
  }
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
  return { ...partial, files: ctx.fileOwnerFor(partial), mcp: ctx.mcpFor(partial) };
}

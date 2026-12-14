import type { HostScope } from "../../plugins/dispatch.ts";
import type { HostFolder } from "../../plugins/runtime-context.ts";
import type { RuntimeContext, WindowContext } from "./context.ts";
import type { FrozenFileSelection } from "../../sessions/file-execution-context.ts";
import { admittedWorkspace, frozenFolderResolves } from "./folder-owners.ts";

/** The hosts each live queue entry calls; a run whose folder no longer resolves calls none. */
function queuedScopes(ctx: RuntimeContext): HostScope[] {
  const scopes: HostScope[] = [];
  for (const { receipt } of ctx.queue.values()) {
    if (receipt.state !== "queued" && receipt.state !== "running" && receipt.state !== "suspended")
      continue;
    const { frozenSelection } = receipt.enqueue;
    const execution = frozenSelection?.execution as FrozenFileSelection | undefined;
    if (execution?.workspaceIdentity && !frozenFolderResolves(execution)) continue;
    scopes.push({
      profileId: receipt.enqueue.profileId,
      workspaceIdentity: admittedWorkspace(ctx, frozenSelection).identity,
    });
  }
  return scopes;
}

/** Hosts that work admitted, or about to be, still calls: submissions, queue entries and children. */
function scopesInUse(ctx: RuntimeContext): HostScope[] {
  return [
    ...ctx.submitting,
    ...queuedScopes(ctx),
    ...[...ctx.childFamilies.values()].map(({ scope }) => scope),
  ];
}

function windowFolder(ctx: RuntimeContext, workspace: { identity: string } | undefined): string {
  return (workspace ?? ctx.launchWorkspace).identity;
}

/**
 * Whether the folder hosts the profile's packages: a window there shows the profile, or work from
 * there is being submitted, queued, run, or may still start children. The launch folder also shows
 * the seed session, and before it is restored, the startup profile startup migration asks about.
 */
export function hostedIn(ctx: RuntimeContext, folderIdentity: string, profileId: string): boolean {
  const launch = folderIdentity === ctx.launchWorkspace.identity;
  if (launch && !Object.hasOwn(ctx, "seed")) return profileId === ctx.startupProfileId;
  if (launch && ctx.seed.profile.id === profileId) return true;
  for (const window of ctx.windows.values())
    if (showsIn(ctx, window, folderIdentity, profileId)) return true;
  return scopesInUse(ctx).some(
    (scope) => scope.workspaceIdentity === folderIdentity && scope.profileId === profileId,
  );
}

/** Whether a person's window in the folder shows a session of the profile. */
export function showsIn(
  ctx: RuntimeContext,
  window: WindowContext,
  folderIdentity: string,
  profileId: string,
): boolean {
  return (
    windowFolder(ctx, window.workspace) === folderIdentity &&
    window.session.profile.id === profileId
  );
}

/**
 * The person's window of the folder that entered a session of the profile last; undefined when none
 * does. A channel delivery's or a wake's own window is nobody to ask.
 */
export function newestWindowIn(
  ctx: RuntimeContext,
  folderIdentity: string,
  profileId: string,
): WindowContext | undefined {
  let newest: WindowContext | undefined;
  for (const [connectionId, window] of ctx.windows)
    if (
      ctx.isAttached(connectionId) &&
      showsIn(ctx, window, folderIdentity, profileId) &&
      (!newest || window.generation > newest.generation)
    )
      newest = window;
  return newest;
}

/** Every folder a window opened and not yet released; the plugin runtime adds the launch folder. */
export function hostFolders(ctx: RuntimeContext): HostFolder[] {
  return [...ctx.workspaces.values()].map(({ identity, directory }) => ({
    identity,
    root: directory,
  }));
}

function folderInUse(ctx: RuntimeContext, identity: string): boolean {
  for (const window of ctx.windows.values())
    if (windowFolder(ctx, window.workspace) === identity) return true;
  return scopesInUse(ctx).some((scope) => scope.workspaceIdentity === identity);
}

/**
 * Releases each folder other than the launch folder that no window, submission, queue entry or child
 * uses: its MCP connections close, its package hosts stop, and its owners are forgotten, to be built
 * again when a window opens it. A folder taken back into use while that was under way stays.
 */
export async function releaseIdleFolders(ctx: RuntimeContext): Promise<void> {
  for (const workspace of ctx.workspaces.values()) {
    const { identity } = workspace;
    if (identity === ctx.launchWorkspace.identity || folderInUse(ctx, identity)) continue;
    const mcp = ctx.folderMcp.get(identity);
    ctx.folderMcp.delete(identity);
    await mcp?.close();
    await ctx.managedPlugins?.releaseFolder(identity);
    if (folderInUse(ctx, identity)) continue;
    ctx.folderOwners.delete(identity);
    ctx.workspaces.delete(identity);
  }
}

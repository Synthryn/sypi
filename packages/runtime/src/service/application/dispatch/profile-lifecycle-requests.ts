import type { StarterOffer } from "../../grants.ts";
import {
  exportCoreProfile,
  previewCoreProfileImport,
  importedCoreProfileSections,
} from "../../../profiles/import-export.ts";
import { randomUUID } from "node:crypto";
import { debuglog } from "node:util";
import {
  bindWorkspace,
  folderIdentity,
  selectionOf,
  type WorkspaceContext,
} from "../workspace-context.ts";
import {
  FOLDER_REFUSED,
  INTERFACE_CLIENT_PREFIX,
} from "../../../../../protocol/src/private-stream.ts";
import {
  encodeRpcNotification,
  parseRpcEnvelope,
} from "../../../../../protocol/src/rpc-envelope.ts";
import { isRecord } from "../../../../../protocol/src/value-guards.ts";
import { REMOVE } from "../../../profiles/resolve.ts";
import { profilesAfterWrite } from "../../../profiles/private-store.ts";
import {
  objectParams,
  rpcError,
  response,
  notify,
  identifier,
  objectParamsWithOptional,
} from "../rpc-frames.ts";
import { resolvedView, profileSummary } from "../profile-view.ts";
import {
  chatElsewhere,
  folderElsewhere,
  homeOfSession,
  inTurn,
  recordSessionCwd,
  renewSeed,
  restoredSession,
  sessionToResume,
} from "../session-home.ts";
import { historyScope, sessionIdentity } from "../session-state.ts";
import { prewarmSession } from "../prewarm.ts";
import type { RuntimeContext } from "../context.ts";
import { knownTo } from "../private-work.ts";
import type { SessionContext } from "../runtime-state.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

const debug = debuglog("sypi");

export async function handleProfileLifecycleRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call, connectionId, sendFrame } = rpcRequest;
  const {
    refreshRunningWindow,
    snapshotFor,
    profileCatalog,
    views,
    providers,
    pendingApprovalSnapshot,
    activeStopSnapshot,
    savedNoticeChannels,
    savedSubscribers,
    options,
    trackSessionAttachment,
    pendingMcpApprovals,
    pendingPluginApprovals,
    selectionToken,
    persistedProfileChanged,
    sessionProfileChanged,
    generatedConversationProfiles,
    starterProfiles,
    grantService,
    copyPluginGrants,
    sessions,
    stateDirectory,
    rememberSession,
    refreshAssistantWindow,
    reconcileSessionHosts,
  } = ctx;
  switch (call.method) {
    case "client.runtime.open":
    case "client.profile.list": {
      const params =
        call.method === "client.runtime.open"
          ? objectParamsWithOptional(call.params, [], ["workspace"])
          : objectParams(call.params, []);
      if (!params) return rpcError(call, -32602, "invalid parameters");
      if ("workspace" in params) {
        const unbound = ctx.windows.get(connectionId)?.workspace === undefined;
        if (unbound && (await returnsUnnamed(ctx, connectionId, params["workspace"])))
          return rpcError(
            call,
            FOLDER_REFUSED,
            "SyPi was updated while this window was open, and it cannot return to its session by itself. Your sessions are saved: restart SyPi",
          );
        if (unbound && !ctx.openedSessions.has(connectionId)) {
          await inTurn(ctx, async () => {
            await renewSeed(ctx);
            if (ctx.windowOf(connectionId).session !== ctx.seed)
              ctx.enterWindow(connectionId, ctx.seed);
          });
        }
        const refused = bindWorkspace(ctx, connectionId, params["workspace"]);
        if (refused) return rpcError(call, refused.code, refused.message);
        const workspace = ctx.windowOf(connectionId).workspace;
        if (workspace !== undefined)
          ctx.clientFolders.add(
            `${ctx.clientInstances.get(connectionId) ?? ""}\n${workspace.identity}`,
          );
        // A window opening another folder starts on that folder's profile and chat, never on one
        // recorded in the launch folder.
        if (unbound && workspace !== undefined && workspace !== ctx.launchWorkspace)
          await inTurn(ctx, () => startIn(ctx, connectionId, workspace));
      }
      const current = ctx.windowOf(connectionId).session;
      await refreshRunningWindow(current);
      const outgoing = response(
        call,
        snapshotFor(
          current,
          profileCatalog,
          views,
          providers,
          connectionId,
          pendingApprovalSnapshot(connectionId),
          activeStopSnapshot(connectionId),
        ),
      );
      const encoded = parseRpcEnvelope(outgoing);
      const attaching = !savedSubscribers.has(connectionId);
      if (
        call.method === "client.runtime.open" &&
        encoded.kind === "response" &&
        "result" in encoded &&
        savedNoticeChannels.has(connectionId)
      )
        savedSubscribers.add(connectionId);
      if (options.pluginRoute && call.method === "client.runtime.open")
        trackSessionAttachment(connectionId, current.identity.sessionId, encoded);
      // A request is pushed once, to whoever was connected: a client attaching later asks again.
      if (call.method === "client.runtime.open") {
        const known = knownTo(ctx, connectionId);
        for (const pending of pendingPluginApprovals.values())
          if (known(pending.target.execution.runId ?? undefined))
            notify(sendFrame, "runtime.plugin.approval.pending", pending.target.target);
        // Only at the first open: a program that reads these as events would act on one twice.
        if (attaching)
          for (const { target } of pendingMcpApprovals.values())
            if (
              target.target.selector.family === "mcp" &&
              known(target.execution.runId ?? undefined)
            )
              notify(sendFrame, "runtime.mcp.approval.pending", target.target);
      }
      return outgoing;
    }
    case "client.profile.discard": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      const profileId = params["profileId"];
      const discarded = profileCatalog.discardDraft(connectionId, profileId);
      if (discarded) {
        profileCatalog.openDraft(connectionId, profileId);
        ctx.skillSettingsGeneration++;
      }
      return response(call, {
        discarded,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.save": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      const before = profileCatalog.listProfiles();
      const result = profileCatalog.saveDraft(connectionId, params["profileId"]);
      if (result.status === "saved") {
        await persistedProfileChanged();
        ctx.skillSettingsGeneration++;
      }
      return response(call, {
        result,
        profiles: profilesAfterWrite(before, {
          saved: result.status === "saved" ? result.profile : undefined,
        }).map(profileSummary),
        ...resolvedView(
          profileCatalog,
          connectionId,
          params["profileId"],
          providers,
          selectionToken,
        ),
      });
    }
    case "client.profile.export": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile transfer request");
      const admission = profileCatalog.admit(connectionId, params["profileId"]);
      if (admission.status !== "admitted")
        return rpcError(call, -32008, "profile transfer admission unavailable");
      try {
        const exported = exportCoreProfile(
          admission.snapshot.profile,
          providers.map((item) => item.selection.apiKey),
        );
        return response(call, { status: "exported", ...exported });
      } catch {
        return rpcError(call, -32602, "invalid portable core profile");
      }
    }
    case "client.profile.import.preview":
    case "client.profile.import": {
      const importing = call.method === "client.profile.import";
      let committedImport = false;
      const params = objectParamsWithOptional(
        call.params,
        importing ? ["document", "displayName"] : ["document"],
        ["servers"],
      );
      const displayName = params?.["displayName"];
      if (
        !params ||
        (importing &&
          (typeof displayName !== "string" ||
            displayName.trim().length === 0 ||
            displayName.length > 256 ||
            displayName.includes("\0") ||
            providers.some(
              (item) =>
                item.selection.apiKey.length > 0 && displayName.includes(item.selection.apiKey),
            )))
      )
        return rpcError(call, -32602, "invalid profile transfer request");
      const before = importing ? profileCatalog.listProfiles() : [];
      try {
        const servers = params["servers"];
        if (servers !== undefined) {
          if (!Array.isArray(servers) || servers.length > 128)
            throw new TypeError("invalid import servers");
          for (const server of servers) {
            const encoded = JSON.stringify(server);
            if (
              providers.some(
                ({ selection }) =>
                  selection.apiKey.length > 0 &&
                  encoded.includes(JSON.stringify(selection.apiKey).slice(1, -1)),
              )
            )
              throw new TypeError("credential-bearing import server");
          }
        }
        const preview = previewCoreProfileImport(
          params["document"],
          providers.map((item) => item.selection.apiKey),
        );
        if (!importing) return response(call, { status: "ready", ...preview });
        if (typeof displayName !== "string")
          return rpcError(call, -32602, "invalid profile transfer request");
        // Persistence can publish the profile and still throw during cleanup, so any
        // exception from here on leaves the outcome uncertain rather than refused.
        committedImport = true;
        const result = profileCatalog.createProfile(
          randomUUID(),
          displayName,
          importedCoreProfileSections(preview.document),
        );
        if (result.status !== "created")
          return rpcError(call, -32602, "profile import unavailable");
        await sessionProfileChanged();
        generatedConversationProfiles.add(result.profile.id);
        return response(call, {
          status: "created",
          profile: result.profile,
          warnings: preview.warnings,
          profiles: profilesAfterWrite(before, { saved: result.profile }).map(profileSummary),
        });
      } catch {
        if (committedImport)
          return rpcError(
            call,
            -32010,
            "private runtime request unavailable; inspect saved status before retrying",
          );
        return rpcError(call, -32602, "invalid portable core profile");
      }
    }
    case "client.profile.starter.offer": {
      const params = objectParams(call.params, ["profileId"]);
      const profileId = params?.["profileId"];
      const starter = typeof profileId === "string" ? starterProfiles.get(profileId) : undefined;
      if (!starter || typeof profileId !== "string")
        return rpcError(call, -32602, "profile was not created from a starter");
      return response(call, await grantService.starterOffer(profileId, starter));
    }
    case "client.profile.starter.confirm": {
      const params = objectParams(call.params, ["offer", "confirmed"]);
      if (!params || params["confirmed"] !== true || !isRecord(params["offer"]))
        return rpcError(call, -32602, "explicit starter confirmation required");
      const offer = structuredClone(params["offer"]) as unknown as StarterOffer;
      if (starterProfiles.get(offer.profileId) !== offer.starter)
        return rpcError(call, -32602, "starter profile unavailable");
      return response(call, {
        profileId: offer.profileId,
        ...(await grantService.confirmStarter(offer)),
      });
    }
    case "client.profile.create": {
      const params = objectParams(
        call.params,
        isRecord(call.params) && Object.hasOwn(call.params, "starter")
          ? ["displayName", "starter"]
          : ["displayName"],
      );
      if (
        !params ||
        typeof params["displayName"] !== "string" ||
        (params["starter"] !== undefined &&
          (typeof params["starter"] !== "string" ||
            !["General", "Review", "Planning"].includes(params["starter"])))
      )
        return rpcError(call, -32602, "invalid profile name or starter");
      const before = profileCatalog.listProfiles();
      const result = profileCatalog.createProfile(
        randomUUID(),
        params["displayName"],
        params["starter"] === undefined
          ? undefined
          : importedCoreProfileSections({
              format: "sypi-core-profile",
              version: 1,
              appearance:
                params["starter"] === "Review"
                  ? { theme: "dark", contrast: "high", spacing: "compact" }
                  : params["starter"] === "Planning"
                    ? { theme: "light", spacing: "comfortable", textDisplay: "unicode" }
                    : { theme: "light", spacing: "comfortable" },
              instructions: {
                text:
                  params["starter"] === "Review"
                    ? "Review changes for correctness, security, regressions, and missing tests. Lead with actionable findings, cite affected behavior or files, and distinguish verified issues from uncertainty."
                    : params["starter"] === "Planning"
                      ? "Turn the user's goal into a short ordered plan. Note dependencies and decisions that need input, then report completed and remaining work clearly."
                      : "Work toward the user's stated goal with focused changes. State assumptions briefly, ask when important requirements are unclear, and summarize what changed.",
              },
              skills: { selectedSkillIds: [] },
            }),
      );
      if (result.status === "created") {
        await sessionProfileChanged();
        generatedConversationProfiles.add(result.profile.id);
        if (params["starter"] !== undefined)
          starterProfiles.set(
            result.profile.id,
            params["starter"] as "General" | "Review" | "Planning",
          );
      }
      return response(call, {
        result,
        profiles: profilesAfterWrite(before, {
          saved: result.status === "created" ? result.profile : undefined,
        }).map(profileSummary),
      });
    }
    case "client.profile.copy": {
      const params = objectParams(call.params, ["profileId", "displayName"]);
      if (!params || !identifier(params["profileId"]) || typeof params["displayName"] !== "string")
        return rpcError(call, -32602, "invalid profile copy request");
      const before = profileCatalog.listProfiles();
      const result = profileCatalog.saveDraftAsCopy(
        connectionId,
        params["profileId"],
        randomUUID(),
        params["displayName"],
      );
      if (result.status === "copied") {
        await copyPluginGrants(params["profileId"], result.profile.id);
        await sessionProfileChanged();
        generatedConversationProfiles.add(result.profile.id);
      }
      return response(call, {
        result,
        profiles: profilesAfterWrite(before, {
          saved: result.status === "copied" ? result.profile : undefined,
        }).map(profileSummary),
      });
    }
    case "client.profile.delete": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      let profiles = profilesAfterWrite(profileCatalog.listProfiles(), {
        deleted: params["profileId"],
      });
      profileCatalog.deleteProfile(params["profileId"]);
      await sessionProfileChanged();
      generatedConversationProfiles.delete(params["profileId"]);
      ctx.skillSettingsGeneration++;
      const deleted = params["profileId"];
      const showsDeleted = () =>
        ctx.seed.profile.id === deleted ||
        [...ctx.windows.values()].some((window) => window.session.profile.id === deleted);
      if (showsDeleted()) {
        const result = profileCatalog.createProfile(randomUUID(), "Choose a profile", {
          authReferences: { local: { credentialReference: REMOVE, modelReference: REMOVE } },
        });
        if (result.status !== "created")
          return rpcError(call, -32005, "unbound fallback profile could not be created");
        profiles = profilesAfterWrite(profiles, { saved: result.profile });
        await sessionProfileChanged();
        generatedConversationProfiles.add(result.profile.id);
        // A window that selected another profile while the fallback was being saved keeps its selection.
        if (showsDeleted()) {
          ctx.onboarding = "profile-deleted";
          const entry = profileCatalog.loadProfile(result.profile.id);
          if (entry?.status !== "available")
            return rpcError(call, -32004, "fallback profile unavailable");
          const fallbackId =
            (await ctx.journal.latestSessionOf(
              historyScope(stateDirectory),
              entry.definition.id,
            )) ?? randomUUID();
          const fallbackIdentity = sessionIdentity(stateDirectory, fallbackId);
          await ctx.loadSessionRecovery(fallbackIdentity);
          const fallback =
            sessions.get(fallbackId) ??
            (await restoredSession(ctx, entry.definition, fallbackIdentity));
          rememberSession(fallback);
          const tell = (id: string, sessionId: string, started?: true) => {
            try {
              savedNoticeChannels.get(id)?.(
                encodeRpcNotification("runtime.window.moved", {
                  reason: "profile-deleted",
                  deletedProfileId: deleted,
                  profileId: fallback.profile.id,
                  sessionId,
                  ...(started ? { started } : {}),
                }),
              );
            } catch (error) {
              // The delete is committed; a window that cannot hear it resyncs when it reconnects.
              debug("runtime.window.moved to %s failed: %s", id, String(error));
            }
          };
          // Every window on the deleted profile moves; the others keep what they show.
          const shared: string[] = [];
          const priv: string[] = [];
          for (const [id, window] of ctx.windows)
            if (window.session.profile.id === deleted) {
              if (ctx.runTools.addresses.privateConnections.has(id)) {
                priv.push(id);
                continue;
              }
              ctx.windows.set(id, {
                ...window,
                session: fallback,
                generation: ++ctx.historySelectionGeneration,
              });
              shared.push(id);
            }
          // The requester learns from its response; other moved windows must hear it to resync.
          for (const id of shared) if (id !== connectionId) tell(id, fallback.identity.sessionId);
          if (ctx.seed.profile.id === deleted) ctx.seed = fallback;
          // A private window gets a private session of its own, and has to hear that it may erase it.
          for (const id of priv) {
            const sessionId = randomUUID();
            await moveWindow(ctx, id, entry.definition, sessionId, true);
            ctx.openedSessions.get(id)?.add(sessionId);
            tell(id, sessionId, true);
          }
          await refreshAssistantWindow(fallback);
          await reconcileSessionHosts();
        }
      }
      const current = ctx.windowOf(connectionId).session;
      const outgoing = response(call, {
        deleted: true,
        profiles: profiles.map(profileSummary),
        snapshot: snapshotFor(
          current,
          profileCatalog,
          views,
          providers,
          connectionId,
          pendingApprovalSnapshot(connectionId),
          activeStopSnapshot(connectionId),
        ),
      });
      if (options.pluginRoute)
        trackSessionAttachment(
          connectionId,
          current.identity.sessionId,
          parseRpcEnvelope(outgoing),
        );
      return outgoing;
    }
    case "client.profile.select": {
      const params = objectParamsWithOptional(call.params, ["profileId"], ["whileIdle"]);
      const entry = idleProfileEntry(ctx, params);
      if ("error" in entry) return rpcError(call, entry.error.code, entry.error.message);
      // Opening the profile in use stays in its session. Another returns to the session last open in
      // it while this runtime runs, else resumes the one it worked in last, else starts one.
      return inTurn(ctx, async () => {
        const sessionId = await sessionToResume(
          ctx,
          windowFolder(ctx, connectionId),
          entry.profile.definition.id,
          ctx.windowOf(connectionId).session,
        );
        return enterSession(ctx, rpcRequest, entry.profile, sessionId);
      });
    }
    case "client.session.create": {
      const params = objectParamsWithOptional(call.params, ["profileId"], ["whileIdle"]);
      const entry = idleProfileEntry(ctx, params);
      if ("error" in entry) return rpcError(call, entry.error.code, entry.error.message);
      return enterSession(ctx, rpcRequest, entry.profile, randomUUID(), {
        owns: true,
        priv: ctx.runTools.addresses.privateConnections.has(connectionId),
      });
    }
    case "client.session.open": {
      const params = objectParamsWithOptional(call.params, ["sessionId"], ["whileIdle"]);
      if (!params || !identifier(params["sessionId"]))
        return rpcError(call, -32602, "invalid session identity");
      const { sessionId } = params;
      return inTurn(ctx, async () => {
        const elsewhere = await folderElsewhere(ctx, windowFolder(ctx, connectionId), sessionId);
        if (elsewhere !== undefined) return rpcError(call, -32004, chatElsewhere(elsewhere));
        const home = await homeOfSession(ctx, sessionId);
        const entry = idleProfileEntry(ctx, { ...params, profileId: home });
        if ("error" in entry)
          return rpcError(
            call,
            entry.error.code,
            entry.error.code === -32004 ? "session is unavailable" : entry.error.message,
          );
        return enterSession(ctx, rpcRequest, entry.profile, sessionId, { owns: true });
      });
    }
    default:
      return UNHANDLED;
  }
}

type AvailableProfile = Extract<
  ReturnType<RuntimeContext["profileCatalog"]["loadProfile"]>,
  { status: "available" }
>;

/** Checks the request names an available profile and, when asked to, that no run is active. */
function idleProfileEntry(
  ctx: RuntimeContext,
  params: Record<string, unknown> | undefined,
):
  | { readonly profile: AvailableProfile }
  | { readonly error: { readonly code: number; readonly message: string } } {
  if (
    !params ||
    !identifier(params["profileId"]) ||
    (params["whileIdle"] !== undefined && typeof params["whileIdle"] !== "boolean")
  )
    return { error: { code: -32602, message: "invalid session request" } };
  // `whileIdle` lets a client that cannot follow a mid-run switch ask the runtime to refuse it.
  if (params["whileIdle"] === true && (ctx.activeTurns.size > 0 || ctx.userShellRun !== undefined))
    return {
      error: { code: -32009, message: "a run is active; stop it before switching sessions" },
    };
  const entry = ctx.profileCatalog.loadProfile(params["profileId"]);
  if (entry?.status !== "available")
    return { error: { code: -32004, message: "profile is unavailable" } };
  return { profile: entry };
}

function windowFolder(ctx: RuntimeContext, connectionId: string): WorkspaceContext {
  return ctx.windowOf(connectionId).workspace ?? ctx.launchWorkspace;
}

/**
 * Puts a window just bound to `workspace` on the folder's remembered profile (the launch window's when
 * that is missing or unavailable) and on the chat it resumes there.
 */
async function startIn(
  ctx: RuntimeContext,
  connectionId: string,
  workspace: WorkspaceContext,
): Promise<void> {
  const remembered = selectionOf(ctx, workspace).read();
  const named = remembered === undefined ? undefined : ctx.profileCatalog.loadProfile(remembered);
  const profile =
    named?.status === "available" ? named.definition : ctx.windowOf(connectionId).session.profile;
  await moveWindow(ctx, connectionId, profile, await sessionToResume(ctx, workspace, profile.id));
}

/**
 * Whether an older client's window comes back to a folder it was in before. It names no session, so
 * it would go on in the folder's newest one, which may be another window's.
 */
async function returnsUnnamed(
  ctx: RuntimeContext,
  connectionId: string,
  directory: unknown,
): Promise<boolean> {
  const client = ctx.clientInstances.get(connectionId);
  if (
    !ctx.olderClients.has(connectionId) ||
    typeof directory !== "string" ||
    client?.startsWith(INTERFACE_CLIENT_PREFIX) !== true
  )
    return false;
  const folder = folderIdentity(directory);
  if (folder === undefined) return false;
  return (
    ctx.clientFolders.has(`${client}\n${folder}`) ||
    ctx.journal.clientWorkedIn(historyScope(ctx.stateDirectory), client, directory)
  );
}

/** Moves only this window to `sessionId`, homed on `profile`, recording the window's folder on it. */
async function moveWindow(
  ctx: RuntimeContext,
  connectionId: string,
  profile: AvailableProfile["definition"],
  sessionId: string,
  /** The session is new and its window private. */
  priv = false,
): Promise<SessionContext> {
  const identity = sessionIdentity(ctx.stateDirectory, sessionId);
  await ctx.loadSessionRecovery(identity);
  const session = ctx.sessions.get(sessionId) ?? (await restoredSession(ctx, profile, identity));
  await recordSessionCwd(ctx, session, priv, windowFolder(ctx, connectionId).directory);
  // Re-inserted last, so `sessionOfProfile` finds the session most recently open in a profile.
  ctx.sessions.delete(sessionId);
  ctx.rememberSession(session);
  // Only this window moves; in-flight submissions retain their session through persistence and
  // publication.
  ctx.enterWindow(connectionId, session);
  prewarmSession(ctx, session);
  await ctx.refreshAssistantWindow(session);
  // Plugin hosts follow the open sessions: this one gets its own, one no longer open retires.
  await ctx.reconcileSessionHosts();
  return session;
}

/** Makes `sessionId`, homed on `entry`'s profile, the selected session and answers with its snapshot. */
async function enterSession(
  ctx: RuntimeContext,
  { call, connectionId }: DispatchRequest,
  entry: AvailableProfile,
  sessionId: string,
  /** `owns` for `session.create` and `session.open`: the connection may then attach ACP MCP servers to it. */
  { owns = false, priv = false }: { readonly owns?: boolean; readonly priv?: boolean } = {},
): Promise<Uint8Array> {
  const { profileCatalog, views, providers } = ctx;
  const workspace = windowFolder(ctx, connectionId);
  // The folder remembers the profile; a window opened later there starts where this one went, and
  // in the launch folder so does the next launch.
  selectionOf(ctx, workspace).remember(entry.definition.id);
  ctx.onboarding = undefined;
  ctx.skillSettingsGeneration++;
  profileCatalog.openDraft(connectionId, entry.definition.id);
  const session = await moveWindow(ctx, connectionId, entry.definition, sessionId, priv);
  if (workspace === ctx.launchWorkspace && session.state.private !== true) ctx.seed = session;
  // Recorded only for a connection still open, so a closed one leaves nothing behind.
  if (owns && ctx.isAttached(connectionId)) {
    let opened = ctx.openedSessions.get(connectionId);
    if (!opened) ctx.openedSessions.set(connectionId, (opened = new Set()));
    opened.add(sessionId);
  }
  const outgoing = response(
    call,
    ctx.snapshotFor(
      session,
      profileCatalog,
      views,
      providers,
      connectionId,
      ctx.pendingApprovalSnapshot(connectionId),
      ctx.activeStopSnapshot(connectionId),
    ),
  );
  if (ctx.options.pluginRoute)
    ctx.trackSessionAttachment(
      connectionId,
      session.identity.sessionId,
      parseRpcEnvelope(outgoing),
    );
  return outgoing;
}

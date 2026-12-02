import type { StarterOffer } from "../../grants.ts";
import {
  exportCoreProfile,
  previewCoreProfileImport,
  importedCoreProfileSections,
} from "../../../profiles/import-export.ts";
import { randomUUID } from "node:crypto";
import { parseRpcEnvelope } from "../../../../../protocol/src/rpc-envelope.ts";
import type {
  ProfileDraftCopyResult,
  ProfileDraftCreateResult,
  ProfileDraftSaveResult,
} from "../../../profiles/drafts/types.ts";
import { REMOVE } from "../../../profiles/resolve.ts";
import {
  objectParams,
  rpcError,
  response,
  notify,
  identifier,
  objectParamsWithOptional,
  isRecord,
} from "../rpc-frames.ts";
import { resolvedView, profileSummary } from "../profile-view.ts";
import { initialSession } from "../session-state.ts";
import type { RuntimeContext } from "../context.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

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
    pendingPluginApprovals,
    modelSelection,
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
    activeTurns,
    profileSelection,
  } = ctx;
  switch (call.method) {
    case "client.runtime.open":
    case "client.profile.list": {
      if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
      await refreshRunningWindow(ctx.session);
      const outgoing = response(
        call,
        snapshotFor(
          ctx.session,
          profileCatalog,
          views,
          providers,
          connectionId,
          pendingApprovalSnapshot(),
          activeStopSnapshot(),
        ),
      );
      const encoded = parseRpcEnvelope(outgoing);
      if (
        call.method === "client.runtime.open" &&
        encoded.kind === "response" &&
        "result" in encoded &&
        savedNoticeChannels.has(connectionId)
      )
        savedSubscribers.add(connectionId);
      if (options.pluginRoute && call.method === "client.runtime.open")
        trackSessionAttachment(connectionId, ctx.session.identity.sessionId, encoded);
      // A request is pushed once, to whoever was connected: a client attaching later asks again.
      if (call.method === "client.runtime.open")
        for (const pending of pendingPluginApprovals.values())
          notify(sendFrame, "runtime.plugin.approval.pending", pending.target.target);
      return outgoing;
    }
    case "client.profile.discard": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      const profileId = params["profileId"];
      const discarded = profileCatalog.discardDraft(connectionId, profileId);
      if (discarded) {
        modelSelection.forget(profileId);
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
      const result: ProfileDraftSaveResult = profileCatalog.saveDraft(
        connectionId,
        params["profileId"],
      );
      if (result.status === "saved") {
        modelSelection.forget(params["profileId"]);
        await persistedProfileChanged();
        ctx.skillSettingsGeneration++;
      }
      return response(call, {
        result,
        profiles: profileCatalog.listProfiles().map(profileSummary),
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
          profiles: profileCatalog.listProfiles().map(profileSummary),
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
      const result: ProfileDraftCreateResult = profileCatalog.createProfile(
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
        profiles: profileCatalog.listProfiles().map(profileSummary),
      });
    }
    case "client.profile.copy": {
      const params = objectParams(call.params, ["profileId", "displayName"]);
      if (!params || !identifier(params["profileId"]) || typeof params["displayName"] !== "string")
        return rpcError(call, -32602, "invalid profile copy request");
      const result: ProfileDraftCopyResult = profileCatalog.saveDraftAsCopy(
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
        profiles: profileCatalog.listProfiles().map(profileSummary),
      });
    }
    case "client.profile.delete": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      profileCatalog.deleteProfile(params["profileId"]);
      await sessionProfileChanged();
      generatedConversationProfiles.delete(params["profileId"]);
      ctx.skillSettingsGeneration++;
      if (ctx.selectedProfileId === params["profileId"]) {
        const result = profileCatalog.createProfile(randomUUID(), "Choose a profile", {
          authReferences: { local: { credentialReference: REMOVE, modelReference: REMOVE } },
        });
        if (result.status !== "created")
          return rpcError(call, -32005, "unbound fallback profile could not be created");
        await sessionProfileChanged();
        generatedConversationProfiles.add(result.profile.id);
        // A profile selected while the fallback was being saved keeps its selection.
        if (ctx.selectedProfileId === params["profileId"]) {
          ctx.selectedProfileId = result.profile.id;
          ctx.onboarding = "profile-deleted";
          const entry = profileCatalog.loadProfile(ctx.selectedProfileId);
          if (entry?.status !== "available")
            return rpcError(call, -32004, "fallback profile unavailable");
          ctx.historySelectionGeneration++;
          ctx.session =
            sessions.get(entry.definition.id) ??
            initialSession(stateDirectory, entry.definition, providers.length > 0);
          rememberSession(ctx.session);
          await refreshAssistantWindow(ctx.session);
          await reconcileSessionHosts();
        }
      }
      const outgoing = response(call, {
        deleted: true,
        profiles: profileCatalog.listProfiles().map(profileSummary),
        snapshot: snapshotFor(
          ctx.session,
          profileCatalog,
          views,
          providers,
          connectionId,
          pendingApprovalSnapshot(),
          activeStopSnapshot(),
        ),
      });
      if (options.pluginRoute)
        trackSessionAttachment(
          connectionId,
          ctx.session.identity.sessionId,
          parseRpcEnvelope(outgoing),
        );
      return outgoing;
    }
    case "client.profile.select": {
      // `whileIdle` lets a client that cannot follow a mid-run switch ask the runtime to refuse it.
      const params = objectParamsWithOptional(call.params, ["profileId"], ["whileIdle"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      if (params["whileIdle"] !== undefined && typeof params["whileIdle"] !== "boolean")
        return rpcError(call, -32602, "invalid profile identity");
      if (params["whileIdle"] === true && (activeTurns.size > 0 || ctx.userShellRun !== undefined))
        return rpcError(call, -32009, "a run is active; stop it before switching sessions");
      const entry = profileCatalog.loadProfile(params["profileId"]);
      if (entry?.status !== "available") return rpcError(call, -32004, "profile is unavailable");
      profileSelection.remember(params["profileId"]);
      ctx.onboarding = undefined;
      ctx.selectedProfileId = params["profileId"];
      ctx.skillSettingsGeneration++;
      profileCatalog.openDraft(connectionId, ctx.selectedProfileId);
      // In-flight submissions retain their session through persistence and publication.
      const retainedSession = sessions.get(params["profileId"]);
      ctx.historySelectionGeneration++;
      ctx.session =
        retainedSession ?? initialSession(stateDirectory, entry.definition, providers.length > 0);
      rememberSession(ctx.session);
      await refreshAssistantWindow(ctx.session);
      // Plugin hosts follow the selected session: this one gets its own, the previous one's retire.
      await reconcileSessionHosts();
      const outgoing = response(
        call,
        snapshotFor(
          ctx.session,
          profileCatalog,
          views,
          providers,
          connectionId,
          pendingApprovalSnapshot(),
          activeStopSnapshot(),
        ),
      );
      if (options.pluginRoute)
        trackSessionAttachment(
          connectionId,
          ctx.session.identity.sessionId,
          parseRpcEnvelope(outgoing),
        );
      return outgoing;
    }
    default:
      return UNHANDLED;
  }
}

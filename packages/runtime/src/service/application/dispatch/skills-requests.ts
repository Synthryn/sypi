import { join } from "node:path";
import { resolveEffectiveSkillSettings, validateSkillIds } from "../../../skills/settings.ts";
import { discoverSkillMetadata } from "../../../skills/discovery.ts";
import { objectParamsWithOptional, identifier, rpcError, response } from "../rpc-frames.ts";
import type { RuntimeContext } from "../context.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

export async function handleSkillsRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call, connectionId } = rpcRequest;
  const {
    profileCatalog,
    skillSettingsStore,
    workspaceIdentity,
    cliSkillSelection,
    filePolicy,
    workspaceDirectory,
  } = ctx;
  const workspace = ctx.workspaceOf(connectionId);
  switch (call.method) {
    case "client.skills.settings.get": {
      const params = objectParamsWithOptional(call.params, ["profileId"], ["discoverSkillIds"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      if (!workspace.identityIsCurrent())
        return rpcError(call, -32004, "runtime workspace identity changed");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      const captured = skillSettingsStore.withSnapshot((settings) => ({
        settings,
        profile: profileCatalog.admitFollowingSaved(connectionId, profileId),
        generation: ctx.skillSettingsGeneration,
      }));
      if (captured.profile.status !== "admitted")
        return rpcError(call, -32008, "Skill settings or profile changed; read them again");
      const profile = captured.profile.snapshot.profile;
      const profileRevision = captured.profile.snapshot.revisions.find(
        (revision) => revision.profileId === profileId && revision.status === "available",
      );
      if (!profileRevision || profileRevision.status !== "available")
        return rpcError(call, -32004, "profile revision is unavailable");
      const projectSettings = captured.settings.projects[workspaceIdentity];
      const requestedDiscovery =
        params["discoverSkillIds"] === undefined
          ? []
          : validateSkillIds(params["discoverSkillIds"], "discoverSkillIds");
      const availabilitySkillIds = [
        ...captured.settings.global.selectedSkillIds,
        ...Object.keys(captured.settings.global.enabled),
        ...(projectSettings?.selectedSkillIds ?? []),
        ...Object.keys(projectSettings?.enabled ?? {}),
        ...requestedDiscovery,
      ];
      const effective = resolveEffectiveSkillSettings({
        snapshot: captured.settings,
        workspaceIdentity,
        profileId,
        profileRevision: profileRevision.revision,
        profileSkills: profile.sections.skills,
        availabilitySkillIds,
        ...(cliSkillSelection === undefined ? {} : { cliSelection: cliSkillSelection }),
      });
      const metadataIds = Object.entries(effective.enablement)
        .filter(([, state]) => state.enabled)
        .map(([id]) => id);
      const skillRoots = filePolicy.grants
        .filter((grant) => grant.operations.includes("read"))
        .map((grant) => join(workspaceDirectory, grant.directory));
      const metadata = await discoverSkillMetadata({
        declaredRoots: skillRoots,
        effectiveEnabledSkillIds: metadataIds,
      });
      const latestSettings = skillSettingsStore.read();
      const latestProfile = profileCatalog.admit(connectionId, profileId);
      if (
        captured.generation !== ctx.skillSettingsGeneration ||
        captured.settings.revision !== latestSettings.revision ||
        latestProfile.status !== "admitted" ||
        !workspace.identityIsCurrent() ||
        JSON.stringify(captured.profile.snapshot.revisions) !==
          JSON.stringify(latestProfile.snapshot.revisions)
      ) {
        return rpcError(call, -32008, "Skill settings changed during metadata discovery");
      }
      return response(call, {
        projectIdentity: workspaceIdentity,
        profileId,
        revision: captured.settings.revision,
        global: captured.settings.global,
        project: projectSettings ?? {},
        effective,
        skills: metadata.skills,
        diagnostics:
          skillRoots.length === 0 && metadataIds.length > 0
            ? metadataIds.map((skillId) => ({ skillId, reason: "unavailable-root" }))
            : metadata.diagnostics,
      });
    }
    case "client.skills.settings.set": {
      const params = objectParamsWithOptional(
        call.params,
        ["scope", "expectedRevision"],
        ["selectedSkillIds", "enabled"],
      );
      if (
        !params ||
        (params["scope"] !== "global" && params["scope"] !== "project") ||
        !Number.isSafeInteger(params["expectedRevision"])
      ) {
        return rpcError(call, -32602, "invalid Skill settings update");
      }
      if (!workspace.identityIsCurrent())
        return rpcError(call, -32004, "runtime workspace identity changed");
      const scope = params["scope"];
      const patch = {
        ...(params["selectedSkillIds"] === undefined
          ? {}
          : { selectedSkillIds: validateSkillIds(params["selectedSkillIds"]) }),
        ...(params["enabled"] === undefined
          ? {}
          : { enabled: params["enabled"] as Readonly<Record<string, boolean>> }),
      };
      const result = skillSettingsStore.update(
        scope,
        workspaceIdentity,
        params["expectedRevision"] as number,
        patch,
      );
      if (result.status === "updated") {
        ctx.skillSettingsGeneration++;
        ctx.portable?.changed();
      }
      return response(call, {
        status: result.status,
        revision: result.status === "conflict" ? result.revision : result.snapshot.revision,
        scope,
      });
    }
    case "client.skills.settings.clear": {
      const params = objectParamsWithOptional(
        call.params,
        ["scope", "expectedRevision"],
        ["selectedSkillIds", "enabledSkillIds"],
      );
      if (
        !params ||
        (params["scope"] !== "global" && params["scope"] !== "project") ||
        !Number.isSafeInteger(params["expectedRevision"]) ||
        (params["selectedSkillIds"] !== undefined && params["selectedSkillIds"] !== true)
      ) {
        return rpcError(call, -32602, "invalid Skill settings clear");
      }
      if (!workspace.identityIsCurrent())
        return rpcError(call, -32004, "runtime workspace identity changed");
      const scope = params["scope"];
      const result = skillSettingsStore.clear(
        scope,
        workspaceIdentity,
        params["expectedRevision"] as number,
        {
          ...(params["selectedSkillIds"] === true ? { selectedSkillIds: true } : {}),
          ...(params["enabledSkillIds"] === undefined
            ? {}
            : { enabledSkillIds: validateSkillIds(params["enabledSkillIds"]) }),
        },
      );
      if (result.status === "updated") {
        ctx.skillSettingsGeneration++;
        ctx.portable?.changed();
      }
      return response(call, {
        status: result.status,
        revision: result.status === "conflict" ? result.revision : result.snapshot.revision,
        scope,
      });
    }
    default:
      return UNHANDLED;
  }
}

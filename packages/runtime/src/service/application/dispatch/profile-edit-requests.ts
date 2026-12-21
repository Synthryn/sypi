import { isObject, toolDefinitionsWithDescriptions } from "../../../agent/file-turn.ts";
import { hostSelectionsOf } from "../../../profiles/plugin-tool-selection.ts";
import { withModelControls, providerFamily } from "../../../providers/_shared/model-controls.ts";
import {
  validateModelControls,
  type ModelControls,
} from "../../../../../protocol/src/model-controls.ts";
import { isPluginHostSelections } from "../../../../../protocol/src/plugin-customization-contract.ts";
import {
  isPluginExecutionOrder,
  resolvePluginExecutionOrder,
} from "../../../profiles/plugin-order.ts";
import { isUnattendedRuns } from "../../../profiles/unattended.ts";
import { loadConfiguredRuleFiles, withRuleFiles } from "../../../context/rule-files.ts";
import { workspaceTree, withWorkspaceTree } from "../../../context/workspace-directories.ts";
import { withDirectories } from "../../../context/added-directories.ts";
import { withAddresses } from "../../../addresses/hint.ts";
import { DEFAULT_CONTEXT_SETTINGS, contextSettings } from "../../../profiles/context-settings.ts";
import {
  profilePluginSettings,
  isProfilePluginSettings,
} from "../../../profiles/plugin-packages.ts";
import type { ControlObject } from "../../../../../protocol/src/session-contract.ts";
import { parsePrivateProfileDraftGuard } from "../../../profiles/drafts/saved-sidebar.ts";
import {
  type ProfileDraftAuthReferencesDetachResult,
  type ProfileDraftAuthReferencesFreezeResult,
  type ProfileDraftAuthReferencesFollowResult,
  type ProfileDraftAppearanceDetachResult,
  type ProfileDraftAppearanceFreezeResult,
  type ProfileDraftAppearanceFollowResult,
  type ProfileDraftPluginConfigurationDetachResult,
  type ProfileDraftPluginConfigurationFreezeResult,
  type ProfileDraftPluginConfigurationFollowResult,
  type ProfileDraftInstructionsDetachResult,
  type ProfileDraftInstructionsFreezeResult,
  type ProfileDraftInstructionsFollowResult,
  type ProfileDraftSkillsDetachResult,
  type ProfileDraftSkillsFreezeResult,
  type ProfileDraftSkillsFollowResult,
  type ProfileDraftNameResult,
} from "../../../profiles/drafts/types.ts";
import {
  APPEARANCE_COLOR_ROLES,
  parseAppearanceSettingsPatch,
} from "../../../profiles/appearance-settings.ts";
import type { PatchValue } from "../../../profiles/resolve.ts";
import { resolveEffectiveSkillSettings, validateSkillIds } from "../../../skills/settings.ts";
import { composeInstructions } from "../../../context/request-context.ts";
import {
  objectParams,
  identifier,
  rpcError,
  response,
  objectParamsWithOptional,
  isRecord,
  controlValue,
} from "../rpc-frames.ts";
import { resolvedView } from "../profile-view.ts";
import { providerBindingForReferences } from "../provider-binding.ts";
import type { RuntimeContext } from "../context.ts";
import { ownersOf } from "../folder-owners.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

/** A tool definition costs about one token per four bytes. */
const estimateTokens = (text: string): number => Math.ceil(Buffer.byteLength(text) / 4);

export async function handleProfileEditRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call, connectionId } = rpcRequest;
  const {
    profileCatalog,
    providers,
    selectionToken,
    applyBinding,
    options,
    skillSettingsStore,
    cliSkillSelection,
    persistedProfileChanged,
  } = ctx;
  const workspace = ctx.workspaceOf(connectionId);
  switch (call.method) {
    case "client.profile.open": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      const profileId = params["profileId"];
      const entry = profileCatalog.loadProfile(profileId);
      if (entry?.status !== "available") return rpcError(call, -32004, "profile is unavailable");
      profileCatalog.openDraft(connectionId, profileId);
      return response(
        call,
        resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      );
    }
    case "client.profile.authReferences.select": {
      const params = objectParamsWithOptional(
        call.params,
        ["profileId", "credentialReference", "modelReference"],
        ["controls"],
      );
      if (
        !params ||
        !identifier(params["profileId"]) ||
        !identifier(params["credentialReference"]) ||
        !identifier(params["modelReference"])
      )
        return rpcError(call, -32602, "invalid provider binding selection");
      const binding = providerBindingForReferences(
        params["credentialReference"],
        params["modelReference"],
        providers,
      );
      if (!binding) return rpcError(call, -32004, "provider binding is unavailable");
      let controls: ModelControls;
      try {
        controls = validateModelControls(
          providerFamily(binding),
          binding.selection.model,
          params["controls"] ?? {},
          binding.modelReasoning?.(binding.selection.model),
        );
        withModelControls(binding, controls);
      } catch {
        return rpcError(call, -32602, "Unsupported effort/thinking controls for selected model");
      }
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      profileCatalog.openDraft(connectionId, profileId);
      if (
        !applyBinding(
          connectionId,
          profileId,
          params["credentialReference"],
          params["modelReference"],
          binding,
          controls,
        )
      )
        return rpcError(call, -32004, "profile draft is unavailable");
      return response(
        call,
        resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      );
    }
    case "client.profile.name.set": {
      const params = objectParams(call.params, ["profileId", "displayName"]);
      if (!params || !identifier(params["profileId"]) || typeof params["displayName"] !== "string")
        return rpcError(call, -32602, "invalid profile name");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      profileCatalog.openDraft(connectionId, profileId);
      const result: ProfileDraftNameResult = profileCatalog.updateDraftName(
        connectionId,
        profileId,
        params["displayName"],
      );
      return response(call, {
        result,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.theme.set": {
      const params = objectParams(call.params, ["profileId", "theme"]);
      if (
        !params ||
        !identifier(params["profileId"]) ||
        (params["theme"] !== "light" && params["theme"] !== "dark")
      )
        return rpcError(call, -32602, "invalid profile theme");
      const profileId = params["profileId"];
      profileCatalog.openDraft(connectionId, profileId);
      const draft = profileCatalog.getDraft(connectionId, profileId);
      if (!draft) return rpcError(call, -32004, "profile is unavailable");
      const appearance = draft.sections.appearance ?? {};
      profileCatalog.updateDraft(connectionId, profileId, {
        ...draft.sections,
        appearance: {
          ...appearance,
          local: { ...appearance.local, theme: params["theme"] },
        },
      });
      return response(
        call,
        resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      );
    }
    case "client.profile.context.follow":
    case "client.profile.context.freeze":
    case "client.profile.context.detach": {
      const follow = call.method === "client.profile.context.follow";
      const params = objectParams(
        call.params,
        follow ? ["profileId", "sourceProfileId"] : ["profileId"],
      );
      if (
        !params ||
        !identifier(params["profileId"]) ||
        (follow && !identifier(params["sourceProfileId"]))
      )
        return rpcError(call, -32602, "invalid Context source");
      const profileId = params["profileId"];
      profileCatalog.openDraft(connectionId, profileId);
      const result = follow
        ? profileCatalog.setContextFollowSource(
            connectionId,
            profileId,
            params["sourceProfileId"] as string,
          )
        : call.method === "client.profile.context.freeze"
          ? profileCatalog.freezeFollowedContext(connectionId, profileId)
          : profileCatalog.detachContextSource(connectionId, profileId);
      return response(call, {
        result,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.context.settings.set": {
      const params =
        isRecord(call.params) &&
        Object.keys(call.params).every((key) => ["profileId", "updates", "clear"].includes(key))
          ? call.params
          : undefined;
      if (
        !params ||
        !identifier(params["profileId"]) ||
        (params["updates"] !== undefined && !isRecord(params["updates"])) ||
        (params["clear"] !== undefined &&
          (!Array.isArray(params["clear"]) ||
            !params["clear"].every(
              (key) => typeof key === "string" && Object.hasOwn(DEFAULT_CONTEXT_SETTINGS, key),
            )))
      )
        return rpcError(call, -32602, "invalid Context settings");
      const profileId = params["profileId"];
      profileCatalog.openDraft(connectionId, profileId);
      const draft = profileCatalog.getDraft(connectionId, profileId);
      if (!draft) return rpcError(call, -32004, "profile is unavailable");
      const section = draft.sections.context ?? {};
      const local = {
        ...section.local,
        ...(params["updates"] as Record<string, PatchValue> | undefined),
      };
      for (const key of (params["clear"] ?? []) as string[]) Reflect.deleteProperty(local, key);
      try {
        contextSettings(local as ControlObject);
      } catch {
        return rpcError(call, -32602, "invalid Context settings");
      }
      profileCatalog.updateDraft(connectionId, profileId, {
        ...draft.sections,
        context: { ...section, local },
      });
      return response(
        call,
        resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      );
    }
    case "client.profile.appearance.settings.set": {
      const patch = parseAppearanceSettingsPatch(call.params);
      if (!patch) return rpcError(call, -32602, "invalid appearance settings");
      const profileId = patch.profileId;
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      profileCatalog.openDraft(connectionId, profileId);
      const draft = profileCatalog.getDraft(connectionId, profileId);
      if (!draft) return rpcError(call, -32004, "profile is unavailable");

      const appearance = draft.sections.appearance ?? {};
      const local: Record<string, PatchValue | undefined> = { ...appearance.local };
      const updates = patch.updates;
      const colorsTouched =
        updates?.colors !== undefined ||
        patch.clear?.some((name) => name.startsWith("colors.")) === true;
      if (colorsTouched) {
        const colors: Record<string, PatchValue> = {};
        const existingColors = appearance.local?.["colors"];
        if (existingColors !== undefined) {
          if (!isRecord(existingColors))
            return rpcError(call, -32602, "invalid saved appearance colors");
          for (const role of APPEARANCE_COLOR_ROLES) {
            if (!Object.hasOwn(existingColors, role)) continue;
            const color = existingColors[role];
            if (typeof color !== "string")
              return rpcError(call, -32602, "invalid saved appearance color");
            colors[role] = color;
          }
        }
        for (const role of APPEARANCE_COLOR_ROLES) {
          const color = updates?.colors?.[role];
          if (color !== undefined) colors[role] = color;
        }
        for (const name of patch.clear ?? []) {
          if (!name.startsWith("colors.")) continue;
          Reflect.deleteProperty(colors, name.slice("colors.".length));
        }
        if (Object.keys(colors).length === 0) Reflect.deleteProperty(local, "colors");
        else local["colors"] = colors;
      }
      for (const name of [
        "contrast",
        "spacing",
        "textDisplay",
        "contextUsage",
        "subscriptionUsage",
      ] as const) {
        const value = updates?.[name];
        if (value !== undefined) local[name] = value;
        if (patch.clear?.includes(name)) Reflect.deleteProperty(local, name);
      }
      if (updates?.hostLayout !== undefined)
        local["hostLayout"] = updates.hostLayout as unknown as PatchValue;
      const nextAppearance = { ...appearance };
      if (Object.keys(local).length === 0) Reflect.deleteProperty(nextAppearance, "local");
      else nextAppearance.local = local;
      profileCatalog.updateDraft(connectionId, profileId, {
        ...draft.sections,
        appearance: nextAppearance,
      });
      return response(
        call,
        resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      );
    }
    case "client.profile.authReferences.follow": {
      const params = objectParams(call.params, ["profileId", "sourceProfileId"]);
      if (!params || !identifier(params["profileId"]) || !identifier(params["sourceProfileId"]))
        return rpcError(call, -32602, "invalid auth reference source");
      const profileId = params["profileId"];
      profileCatalog.openDraft(connectionId, profileId);
      const result: ProfileDraftAuthReferencesFollowResult =
        profileCatalog.setAuthReferencesFollowSource(
          connectionId,
          profileId,
          params["sourceProfileId"],
        );
      return response(call, {
        result,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.authReferences.freeze": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      const profileId = params["profileId"];
      const result: ProfileDraftAuthReferencesFreezeResult =
        profileCatalog.freezeFollowedAuthReferences(connectionId, profileId);
      return response(call, {
        result,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.authReferences.detach": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      const profileId = params["profileId"];
      const result: ProfileDraftAuthReferencesDetachResult =
        profileCatalog.detachAuthReferencesSource(connectionId, profileId);
      return response(call, {
        result,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.appearance.follow": {
      const params = objectParams(call.params, ["profileId", "sourceProfileId"]);
      if (!params || !identifier(params["profileId"]) || !identifier(params["sourceProfileId"]))
        return rpcError(call, -32602, "invalid appearance source");
      const profileId = params["profileId"];
      profileCatalog.openDraft(connectionId, profileId);
      const result: ProfileDraftAppearanceFollowResult = profileCatalog.setAppearanceFollowSource(
        connectionId,
        profileId,
        params["sourceProfileId"],
      );
      return response(call, {
        result,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.appearance.freeze": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      const profileId = params["profileId"];
      const result: ProfileDraftAppearanceFreezeResult = profileCatalog.freezeFollowedAppearance(
        connectionId,
        profileId,
      );
      return response(call, {
        result,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.appearance.detach": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      const profileId = params["profileId"];
      const result: ProfileDraftAppearanceDetachResult = profileCatalog.detachAppearanceSource(
        connectionId,
        profileId,
      );
      return response(call, {
        result,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.pluginConfiguration.follow": {
      const params = objectParams(call.params, ["profileId", "sourceProfileId"]);
      if (!params || !identifier(params["profileId"]) || !identifier(params["sourceProfileId"]))
        return rpcError(call, -32602, "invalid plugin configuration source");
      const profileId = params["profileId"];
      profileCatalog.openDraft(connectionId, profileId);
      const result: ProfileDraftPluginConfigurationFollowResult =
        profileCatalog.setPluginConfigurationFollowSource(
          connectionId,
          profileId,
          params["sourceProfileId"],
        );
      return response(call, {
        result,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.pluginConfiguration.freeze": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      const profileId = params["profileId"];
      const result: ProfileDraftPluginConfigurationFreezeResult =
        profileCatalog.freezeFollowedPluginConfiguration(connectionId, profileId);
      return response(call, {
        result,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.pluginConfiguration.detach": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      const profileId = params["profileId"];
      const result: ProfileDraftPluginConfigurationDetachResult =
        profileCatalog.detachPluginConfigurationSource(connectionId, profileId);
      return response(call, {
        result,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.pluginSettings.get":
    case "client.profile.pluginSettings.set": {
      const setting = call.method === "client.profile.pluginSettings.set";
      const params = setting
        ? objectParams(call.params, ["profileId", "settings", "expectedGuard"])
        : objectParamsWithOptional(call.params, ["profileId"], ["saved"]);
      if (
        !params ||
        !identifier(params["profileId"]) ||
        (setting && !isProfilePluginSettings(params["settings"]))
      )
        return rpcError(call, -32602, "invalid plugin settings");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      if (!setting && params["saved"] === true)
        return response(call, {
          settings: profilePluginSettings(profileCatalog.resolveSaved(profileId)),
        });
      if (setting) {
        const guard = parsePrivateProfileDraftGuard(params["expectedGuard"]);
        if (
          !guard ||
          guard.profileId !== profileId ||
          profileCatalog.checkDraftGuard(connectionId, profileId, guard).status !== "ready"
        )
          return rpcError(call, -32008, "plugin settings draft changed; read back before editing");
        const draft = profileCatalog.getDraft(connectionId, profileId);
        if (!draft) return rpcError(call, -32004, "profile draft is unavailable");
        const section = draft.sections.pluginConfiguration;
        profileCatalog.updateDraft(connectionId, profileId, {
          ...draft.sections,
          pluginConfiguration: {
            ...section,
            local: { ...section?.local, hostSettings: controlValue(params["settings"]) },
          },
        });
      } else profileCatalog.openDraft(connectionId, profileId);
      return response(call, {
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
        settings: profilePluginSettings(profileCatalog.resolve(connectionId, profileId)),
      });
    }
    case "client.profile.pluginOrder.get":
    case "client.profile.pluginOrder.set": {
      const setting = call.method === "client.profile.pluginOrder.set";
      const params = objectParams(call.params, setting ? ["profileId", "order"] : ["profileId"]);
      if (
        !params ||
        !identifier(params["profileId"]) ||
        (setting && !isPluginExecutionOrder(params["order"]))
      )
        return rpcError(call, -32602, "invalid plugin execution order");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      profileCatalog.openDraft(connectionId, profileId);
      if (setting) {
        const draft = profileCatalog.getDraft(connectionId, profileId);
        if (!draft) return rpcError(call, -32004, "profile is unavailable");
        const section = draft.sections.pluginConfiguration;
        profileCatalog.updateDraft(connectionId, profileId, {
          ...draft.sections,
          pluginConfiguration: {
            ...section,
            local: { ...section?.local, hostExecutionOrder: controlValue(params["order"]) },
          },
        });
      }
      const profile = profileCatalog.resolve(connectionId, profileId);
      const requested = profile.sections.pluginConfiguration.values["hostExecutionOrder"] ?? [];
      if (!isPluginExecutionOrder(requested))
        return rpcError(call, -32602, "invalid plugin execution order");
      return response(call, {
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
        executionOrder: resolvePluginExecutionOrder(
          requested,
          options.pluginRoute?.dispatcher.discover({
            profileId,
            workspaceIdentity: workspace.identity,
          }) ?? [],
        ),
      });
    }
    case "client.profile.unattended.set": {
      // Only the person's client sets this; a package or a model has no route to it.
      const params = objectParams(call.params, ["profileId", "unattended"]);
      if (!params || !identifier(params["profileId"]) || !isUnattendedRuns(params["unattended"]))
        return rpcError(call, -32602, "invalid unattended run settings");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      profileCatalog.openDraft(connectionId, profileId);
      // Saved on its own: the person's other unsaved edits to this profile stay unsaved.
      const saved = profileCatalog.saveLocalSetting(
        profileId,
        "hostUnattended",
        controlValue(params["unattended"]),
      );
      if (saved.status !== "saved")
        return rpcError(
          call,
          -32004,
          saved.status === "invalid" ? saved.error : "the profile changed elsewhere",
        );
      await persistedProfileChanged();
      return response(
        call,
        resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      );
    }
    case "client.profile.pluginTools.set": {
      const params = objectParams(call.params, ["profileId", "tools"]);
      if (
        !params ||
        !identifier(params["profileId"]) ||
        !isPluginHostSelections({ loop: { kind: "core" }, tools: params["tools"] })
      )
        return rpcError(call, -32602, "invalid plugin tool selection");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      profileCatalog.openDraft(connectionId, profileId);
      const draft = profileCatalog.getDraft(connectionId, profileId);
      if (!draft) return rpcError(call, -32004, "profile is unavailable");
      const section = draft.sections.pluginConfiguration;
      profileCatalog.updateDraft(connectionId, profileId, {
        ...draft.sections,
        pluginConfiguration: {
          ...section,
          local: {
            ...section?.local,
            hostSelections: controlValue({
              ...hostSelectionsOf(section?.local?.["hostSelections"]),
              tools: params["tools"],
            }),
          },
        },
      });
      return response(
        call,
        resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      );
    }
    case "client.profile.instructions.set": {
      const params = objectParams(call.params, ["profileId", "text"]);
      if (!params || !identifier(params["profileId"]) || typeof params["text"] !== "string")
        return rpcError(call, -32602, "invalid profile instructions");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      profileCatalog.openDraft(connectionId, profileId);
      const draft = profileCatalog.getDraft(connectionId, profileId);
      if (!draft) return rpcError(call, -32004, "profile is unavailable");
      profileCatalog.updateDraft(connectionId, profileId, {
        ...draft.sections,
        instructions: {
          ...draft.sections.instructions,
          local: { ...draft.sections.instructions?.local, text: params["text"] },
        },
      });
      return response(
        call,
        resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      );
    }
    case "client.profile.instructions.preview": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      const unavailable = () => response(call, { status: "unavailable" });
      try {
        if (
          !workspace.identityIsCurrent() ||
          profileCatalog.loadProfile(params["profileId"])?.status !== "available"
        )
          return unavailable();
        // Capture private credential values before any asynchronous file capture.
        const credentials = providers.map((binding) => binding.selection.apiKey);
        const captured = skillSettingsStore.withSnapshot((settings) => ({
          settings,
          profile: profileCatalog.admit(connectionId, params["profileId"] as string),
        }));
        if (captured.profile.status !== "admitted") return unavailable();
        const snapshot = captured.profile.snapshot;
        const profileId = snapshot.profile.profileId;
        const revision = snapshot.revisions.find(
          (item) => item.profileId === profileId && item.status === "available",
        );
        const text = snapshot.profile.sections.instructions.values["text"];
        if (!revision || revision.status !== "available" || typeof text !== "string")
          return unavailable();
        const effective = resolveEffectiveSkillSettings({
          snapshot: captured.settings,
          workspaceIdentity: workspace.identity,
          profileId,
          profileRevision: revision.revision,
          profileSkills: snapshot.profile.sections.skills,
          ...(cliSkillSelection === undefined ? {} : { cliSelection: cliSkillSelection }),
        });
        if (effective.disabledSkillIds.length > 0) return unavailable();
        // The folder's own owners, so the preview reads skills and addresses as a run there would.
        const folder = await ownersOf(ctx, workspace);
        const skills = await folder.files.capturePreviewSkills(effective.enabledSkillIds);
        if (
          skills.status !== "ready" ||
          !skills.hasCurrentAuthority() ||
          !(await skills.isCurrent()) ||
          !skills.hasCurrentAuthority() ||
          !workspace.identityIsCurrent()
        )
          return unavailable();
        if (
          credentials.some(
            (credential) =>
              credential.length > 0 &&
              (text.includes(credential) ||
                skills.skills.some((skill) => skill.instructions.includes(credential))),
          )
        )
          return unavailable();
        const context = contextSettings(snapshot.profile.sections.context.values);
        const rules = await loadConfiguredRuleFiles(workspace.directory, context);
        const layout =
          context.workspaceTree === "off"
            ? ""
            : await workspaceTree(workspace.directory, context.workspaceTree);
        const instructions = composeInstructions(
          withAddresses(
            withWorkspaceTree(
              withDirectories(withRuleFiles(text, rules), await folder.addedRoots()),
              layout,
            ),
            folder.files.previewAddressInstructions(snapshot, skills.skills),
          ),
          skills.skills,
          skills.skills.length > 0,
        );
        const preview = {
          status: "ready",
          scope: "current-draft-configuration-snapshot",
          profileId,
          revisions: snapshot.revisions,
          settingsRevision: captured.settings.revision,
          sources: [
            { kind: "profile-instructions", id: profileId },
            ...rules.sources,
            ...skills.skills.map((skill) => ({
              kind: "skill-instructions",
              id: skill.skillId,
            })),
          ],
          skillCount: skills.skills.length,
          instructions,
        };
        if (
          credentials.some(
            (credential) =>
              credential.length > 0 &&
              JSON.stringify(preview).includes(JSON.stringify(credential).slice(1, -1)),
          )
        )
          return unavailable();
        return response(call, preview);
      } catch {
        return unavailable();
      }
    }
    case "client.profile.tools.preview": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      if (
        !workspace.identityIsCurrent() ||
        profileCatalog.loadProfile(params["profileId"])?.status !== "available"
      )
        return response(call, { status: "unavailable" });
      const admitted = profileCatalog.admit(connectionId, params["profileId"]);
      if (admitted.status !== "admitted") return response(call, { status: "unavailable" });
      // The profile cannot see a plugin's manifest here, so a selected plugin tool is sized by its name.
      const selected = hostSelectionsOf(
        admitted.snapshot.profile.sections.pluginConfiguration.values["hostSelections"],
      ).tools;
      return response(call, {
        status: "ready",
        profileId: params["profileId"],
        tools: [
          ...toolDefinitionsWithDescriptions({}, true, true, true, "openai").flatMap((tool) =>
            isObject(tool) && typeof tool["name"] === "string"
              ? [
                  {
                    name: tool["name"],
                    source: "builtin",
                    basis: "definition",
                    tokens: estimateTokens(JSON.stringify(tool)),
                  },
                ]
              : [],
          ),
          ...selected.map((tool) => ({
            name: tool.contributionId,
            source: "plugin",
            basis: "name",
            tokens: estimateTokens(tool.contributionId),
          })),
        ],
      });
    }
    case "client.profile.skills.set": {
      const params = objectParams(call.params, ["profileId", "selectedSkillIds"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile Skill selection");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      const selectedSkillIds = validateSkillIds(params["selectedSkillIds"]);
      profileCatalog.openDraft(connectionId, profileId);
      const draft = profileCatalog.getDraft(connectionId, profileId);
      if (!draft) return rpcError(call, -32004, "profile draft is unavailable");
      profileCatalog.updateDraft(connectionId, profileId, {
        ...draft.sections,
        skills: {
          ...draft.sections.skills,
          local: { ...draft.sections.skills?.local, selectedSkillIds },
        },
      });
      ctx.skillSettingsGeneration++;
      return response(
        call,
        resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      );
    }
    case "client.profile.skills.clear": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      profileCatalog.openDraft(connectionId, profileId);
      const draft = profileCatalog.getDraft(connectionId, profileId);
      if (!draft) return rpcError(call, -32004, "profile draft is unavailable");
      const previous = draft.sections.skills ?? {};
      if (!Object.hasOwn(previous.local ?? {}, "selectedSkillIds"))
        return response(
          call,
          resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
        );
      const local = { ...previous.local };
      Reflect.deleteProperty(local, "selectedSkillIds");
      const skills = { ...previous };
      if (Object.keys(local).length === 0) Reflect.deleteProperty(skills, "local");
      else skills.local = local;
      profileCatalog.updateDraft(connectionId, profileId, {
        ...draft.sections,
        skills,
      });
      ctx.skillSettingsGeneration++;
      return response(
        call,
        resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      );
    }
    case "client.profile.skills.follow": {
      const params = objectParams(call.params, ["profileId", "sourceProfileId"]);
      if (!params || !identifier(params["profileId"]) || !identifier(params["sourceProfileId"]))
        return rpcError(call, -32602, "invalid Skills profile source");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      profileCatalog.openDraft(connectionId, profileId);
      const result: ProfileDraftSkillsFollowResult = profileCatalog.setSkillsFollowSource(
        connectionId,
        profileId,
        params["sourceProfileId"],
      );
      if (result.status === "updated") ctx.skillSettingsGeneration++;
      return response(call, {
        result,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.skills.freeze": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      profileCatalog.openDraft(connectionId, profileId);
      const result: ProfileDraftSkillsFreezeResult = profileCatalog.freezeFollowedSkills(
        connectionId,
        profileId,
      );
      if (result.status === "frozen") ctx.skillSettingsGeneration++;
      return response(call, {
        result,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.skills.detach": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      const profileId = params["profileId"];
      if (profileCatalog.loadProfile(profileId)?.status !== "available")
        return rpcError(call, -32004, "profile is unavailable");
      profileCatalog.openDraft(connectionId, profileId);
      const result: ProfileDraftSkillsDetachResult = profileCatalog.detachSkillsSource(
        connectionId,
        profileId,
      );
      if (result.status === "detached") ctx.skillSettingsGeneration++;
      return response(call, {
        result,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.instructions.follow": {
      const params = objectParams(call.params, ["profileId", "sourceProfileId"]);
      if (!params || !identifier(params["profileId"]) || !identifier(params["sourceProfileId"]))
        return rpcError(call, -32602, "invalid instructions source");
      const profileId = params["profileId"];
      profileCatalog.openDraft(connectionId, profileId);
      const result: ProfileDraftInstructionsFollowResult =
        profileCatalog.setInstructionsFollowSource(
          connectionId,
          profileId,
          params["sourceProfileId"],
        );
      return response(call, {
        result,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.instructions.freeze": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      const profileId = params["profileId"];
      const result: ProfileDraftInstructionsFreezeResult =
        profileCatalog.freezeFollowedInstructions(connectionId, profileId);
      return response(call, {
        result,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.instructions.detach": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      const profileId = params["profileId"];
      const result: ProfileDraftInstructionsDetachResult = profileCatalog.detachInstructionsSource(
        connectionId,
        profileId,
      );
      return response(call, {
        result,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    case "client.profile.theme.revert": {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid profile identity");
      const profileId = params["profileId"];
      const draft =
        profileCatalog.getDraft(connectionId, profileId) ??
        profileCatalog.openDraft(connectionId, profileId);
      const appearance = draft.sections.appearance;
      const local = appearance?.local;
      let changed = false;
      if (local && Object.hasOwn(local, "theme")) {
        const nextLocal = { ...local };
        Reflect.deleteProperty(nextLocal, "theme");
        const next = { ...appearance, local: nextLocal };
        if (Object.keys(nextLocal).length === 0) Reflect.deleteProperty(next, "local");
        profileCatalog.updateDraft(connectionId, profileId, {
          ...draft.sections,
          appearance: next,
        });
        changed = true;
      }
      return response(call, {
        changed,
        ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
      });
    }
    default:
      return UNHANDLED;
  }
}

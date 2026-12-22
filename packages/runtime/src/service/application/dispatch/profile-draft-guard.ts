import { isRecord } from "../../../../../protocol/src/value-guards.ts";
import { parsePrivateProfileDraftGuard } from "../../../profiles/drafts/saved-sidebar.ts";
import { type ProfileDraftSaveResult } from "../../../profiles/drafts/types.ts";
import {
  parseAppearanceSettingsPatch,
  validateSidebarLayout,
} from "../../../profiles/appearance-settings.ts";
import type { PatchValue } from "../../../profiles/resolve.ts";
import { profilesAfterWrite } from "../../../profiles/private-store.ts";
import { rpcError, identifier, response, objectParamsWithOptional } from "../rpc-frames.ts";
import { resolvedView, profileSummary } from "../profile-view.ts";
import type { RuntimeContext } from "../context.ts";
import type { DispatchRequest } from "./request.ts";

export async function guardProfileDraft(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<Uint8Array | undefined> {
  const { call, connectionId } = rpcRequest;
  const { profileCatalog, persistedProfileChanged, providers, selectionToken } = ctx;

  if (
    [
      "client.profile.save",
      "client.profile.create",
      "client.profile.copy",
      "client.profile.import",
      "client.profile.delete",
    ].includes(call.method) &&
    ctx.savedSequence > Number.MAX_SAFE_INTEGER - (call.method === "client.profile.delete" ? 2 : 1)
  )
    return rpcError(call, -32010, "private runtime saved publication unavailable");
  if (
    [
      "client.profile.open",
      "client.profile.save",
      "client.profile.discard",
      "client.profile.appearance.settings.set",
    ].includes(call.method) &&
    isRecord(call.params)
  ) {
    const raw = call.params;
    const hasGuard = Object.hasOwn(raw, "expectedGuard");
    const clean = Object.fromEntries(
      Object.entries(raw).filter(([key]) => key !== "expectedGuard"),
    );
    const patch =
      call.method === "client.profile.appearance.settings.set"
        ? parseAppearanceSettingsPatch(clean)
        : undefined;
    const sidebarTouched =
      (isRecord(raw["updates"]) && Object.hasOwn(raw["updates"], "sidebar")) ||
      (Array.isArray(raw["clear"]) && raw["clear"].includes("sidebar"));
    if (hasGuard || sidebarTouched) {
      const profileId = raw["profileId"];
      const guard = parsePrivateProfileDraftGuard(raw["expectedGuard"]);
      if (
        identifier(profileId) &&
        guard?.profileId === profileId &&
        isRecord(raw["updates"]) &&
        Object.hasOwn(raw["updates"], "sidebar")
      ) {
        const checked = validateSidebarLayout(raw["updates"]["sidebar"]);
        if (checked.status === "invalid")
          return response(call, {
            result: {
              status: "invalid",
              reason: checked.reason,
              editorState: profileCatalog.getEditorState(connectionId, profileId),
            },
          });
      }
      if (
        !identifier(profileId) ||
        !guard ||
        guard.profileId !== profileId ||
        (call.method === "client.profile.appearance.settings.set"
          ? patch === undefined
          : Object.keys(clean).length !== 1)
      )
        return response(call, {
          result: {
            status: "invalid",
            reason: "invalid-input",
            editorState: identifier(profileId)
              ? profileCatalog.getEditorState(connectionId, profileId)
              : null,
          },
        });
      const check = profileCatalog.checkDraftGuard(connectionId, profileId, guard);
      if (check.status !== "ready") return response(call, { result: check });
      let status: "opened" | "updated" | "saved" | "discarded" = "opened";
      let savedResult: ProfileDraftSaveResult | undefined;
      let before: ReturnType<typeof profileCatalog.listProfiles> = [];
      if (call.method === "client.profile.save") {
        before = profileCatalog.listProfiles();
        savedResult = profileCatalog.saveDraft(connectionId, profileId);
        if (savedResult.status !== "saved")
          return response(call, {
            result:
              savedResult.status === "conflict"
                ? {
                    status: "conflict",
                    reason: "dependency-changed",
                    editorState: profileCatalog.getEditorState(connectionId, profileId),
                  }
                : {
                    status: "invalid",
                    reason: ["unsupported-sidebar-version", "invalid-sidebar"].includes(
                      savedResult.error,
                    )
                      ? savedResult.error
                      : "invalid-input",
                    editorState: profileCatalog.getEditorState(connectionId, profileId),
                  },
          });
        status = "saved";
        await persistedProfileChanged();
        ctx.skillSettingsGeneration++;
      } else if (call.method === "client.profile.discard") {
        profileCatalog.discardDraft(connectionId, profileId);
        status = "discarded";
        ctx.skillSettingsGeneration++;
      } else if (patch) {
        const draft = profileCatalog.getDraft(connectionId, profileId);
        if (!draft) throw new TypeError("guarded draft disappeared");
        const appearance = draft.sections.appearance ?? {};
        const local: Record<string, PatchValue | undefined> = { ...appearance.local };
        for (const [key, value] of Object.entries(patch.updates ?? {})) {
          if (key === "colors")
            local[key] = {
              ...(isRecord(local[key]) ? local[key] : {}),
              ...(value as Record<string, string>),
            };
          else local[key] = value as PatchValue;
        }
        for (const key of patch.clear ?? []) {
          if (key.startsWith("colors.")) {
            const colors = { ...(isRecord(local["colors"]) ? local["colors"] : {}) };
            Reflect.deleteProperty(colors, key.slice(7));
            if (Object.keys(colors).length === 0) Reflect.deleteProperty(local, "colors");
            else local["colors"] = colors;
          } else Reflect.deleteProperty(local, key);
        }
        try {
          profileCatalog.updateDraft(connectionId, profileId, {
            ...draft.sections,
            appearance: { ...appearance, local },
          });
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          return response(call, {
            result: {
              status: "invalid",
              reason: ["unsupported-sidebar-version", "invalid-sidebar"].includes(error.message)
                ? error.message
                : "invalid-input",
              editorState: profileCatalog.getEditorState(connectionId, profileId),
            },
          });
        }
        status = "updated";
      }
      return response(call, {
        result: { status, editorState: profileCatalog.getEditorState(connectionId, profileId) },
        view: {
          ...resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
          ...(savedResult
            ? {
                result: savedResult,
                profiles: profilesAfterWrite(before, {
                  saved: savedResult.status === "saved" ? savedResult.profile : undefined,
                }).map(profileSummary),
              }
            : {}),
        },
      });
    }
  }
  if (
    ["client.profile.save", "client.profile.name.set", "client.profile.theme.set"].includes(
      call.method,
    )
  ) {
    const params = objectParamsWithOptional(
      call.params,
      ["profileId"],
      call.method === "client.profile.name.set"
        ? ["displayName"]
        : call.method === "client.profile.theme.set"
          ? ["theme"]
          : [],
    );
    if (
      params &&
      identifier(params["profileId"]) &&
      profileCatalog.getEditorState(connectionId, params["profileId"])?.sidebar.status === "invalid"
    )
      return response(
        call,
        resolvedView(profileCatalog, connectionId, params["profileId"], providers, selectionToken),
      );
  }
  return undefined;
}

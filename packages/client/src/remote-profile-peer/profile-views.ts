import { parsePrivateNextDestination } from "../../../protocol/src/provider-destination.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { parsePrivateProfileDraftGuard } from "../../../runtime/src/profiles/drafts/saved-sidebar.ts";
import {
  type GuardedReply,
  type PrivateProfileEditorState,
} from "../../../runtime/src/profiles/drafts/types.ts";
import { validateSidebarLayout } from "../../../runtime/src/profiles/appearance-settings.ts";
import { checkedAs, resultObject, text } from "./wire.ts";
import { StaleProfileReply, type CachedProfileView } from "./peer-state.ts";
import { resolvedProfile, profileSummaries } from "./profile-wire.ts";
import { stopIdentifier } from "./queue-wire.ts";
import { skillIds } from "./skills-wire.ts";
import type { PeerContext } from "./peer-context.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

export function editorState(value: unknown, profileId?: string): PrivateProfileEditorState {
  const state = resultObject(value);
  const sidebar = resultObject(state["sidebar"]);
  const guard = state["guard"];
  if (
    !text(state["profileId"]) ||
    (profileId !== undefined && state["profileId"] !== profileId) ||
    !text(state["savedRevision"]) ||
    typeof state["nameChanged"] !== "boolean" ||
    !Array.isArray(state["changedSections"]) ||
    state["changedSections"].some(
      (section: unknown) =>
        ![
          "appearance",
          "authReferences",
          "permissionRequests",
          "pluginConfiguration",
          "instructions",
          "skills",
          "context",
        ].includes(String(section)),
    ) ||
    (guard !== null &&
      (parsePrivateProfileDraftGuard(guard) === undefined ||
        !isRecord(guard) ||
        guard["profileId"] !== state["profileId"])) ||
    (sidebar["status"] === "ready"
      ? typeof sidebar["localOverridePresent"] !== "boolean" ||
        !isRecord(sidebar["provenance"]) ||
        (sidebar["value"] !== null && validateSidebarLayout(sidebar["value"]).status !== "valid")
      : sidebar["status"] !== "invalid" ||
        !["invalid-sidebar", "unsupported-sidebar-version"].includes(String(sidebar["reason"])))
  )
    throw new Error("private runtime returned invalid profile editor state");
  // The envelope is checked above; the nested sidebar and guard are checked by helpers that return a status, not a predicate.
  return checkedAs<PrivateProfileEditorState>(state);
}

export function installProfileViews(ctx: PeerContext): void {
  ctx.guardedCall = guardedCall;
  ctx.cacheView = cacheView;
  ctx.skillProfileMutation = skillProfileMutation;
  ctx.updateProfiles = updateProfiles;

  async function guardedCall(
    method: string,
    profileId: string,
    params: Record<string, unknown>,
  ): Promise<GuardedReply<ControlObject> | { readonly status: "stale" }> {
    try {
      const value = resultObject(await ctx.call(method, { profileId, ...params }));
      ctx.assertReplyFence(value);
      const result = isRecord(value["result"])
        ? value["result"]
        : { status: "opened", editorState: value["editorState"] };
      const status = result["status"];
      if (
        !["opened", "updated", "saved", "discarded", "conflict", "invalid", "unavailable"].includes(
          String(status),
        )
      )
        throw new Error("invalid guarded profile result");
      const reasons =
        status === "conflict"
          ? ["draft-replaced", "draft-changed", "saved-base-changed", "dependency-changed"]
          : status === "invalid"
            ? ["invalid-input", "invalid-sidebar", "unsupported-sidebar-version"]
            : status === "unavailable"
              ? ["profile-unavailable", "draft-missing"]
              : undefined;
      if (reasons ? !reasons.includes(String(result["reason"])) : result["editorState"] === null)
        throw new Error("invalid guarded profile outcome");
      if (result["editorState"] !== null) {
        const checked = editorState(result["editorState"], profileId);
        ctx.editorStates.set(profileId, checked);
      }
      const view = value["view"] ?? (value["profile"] === undefined ? undefined : value);
      if (view !== undefined && isRecord(view) && view["profile"] !== undefined) {
        cacheView(view);
        if (view["profiles"] !== undefined) updateProfiles(view["profiles"]);
      } else if (status === "invalid") ctx.views.delete(profileId);
      // `result` is checked against the status/reason table above, not field by field.
      return checkedAs<GuardedReply<ControlObject>>({
        result,
        ...(view === undefined ? {} : { view }),
      });
    } catch (error) {
      if (error instanceof StaleProfileReply) return { status: "stale" };
      throw error;
    }
  }

  function cacheView(value: unknown): CachedProfileView {
    ctx.assertReplyFence(value);
    const view = resultObject(value);
    const resolved = resolvedProfile(view["profile"]);
    const authReferencesSourceKind = view["authReferencesSourceKind"];
    const authReferencesSourceId = view["authReferencesFollowSourceId"];
    const sourceKind = view["appearanceSourceKind"];
    const sourceId = view["appearanceFollowSourceId"];
    const pluginConfigurationSourceKind = view["pluginConfigurationSourceKind"];
    const pluginConfigurationSourceId = view["pluginConfigurationFollowSourceId"];
    const instructionsSourceKind = view["instructionsSourceKind"];
    const instructionsSourceId = view["instructionsFollowSourceId"];
    if (
      (authReferencesSourceKind !== "follow" &&
        authReferencesSourceKind !== "snapshot" &&
        authReferencesSourceKind !== "none") ||
      (authReferencesSourceId !== null && typeof authReferencesSourceId !== "string") ||
      (sourceKind !== "follow" && sourceKind !== "snapshot" && sourceKind !== "none") ||
      (sourceId !== null && typeof sourceId !== "string") ||
      (pluginConfigurationSourceKind !== "follow" &&
        pluginConfigurationSourceKind !== "snapshot" &&
        pluginConfigurationSourceKind !== "none") ||
      (pluginConfigurationSourceId !== null && typeof pluginConfigurationSourceId !== "string") ||
      (instructionsSourceKind !== "follow" &&
        instructionsSourceKind !== "snapshot" &&
        instructionsSourceKind !== "none") ||
      (instructionsSourceId !== null && typeof instructionsSourceId !== "string") ||
      !text(view["draftName"]) ||
      typeof view["hasUnsavedChanges"] !== "boolean"
    ) {
      throw new Error("private runtime returned an invalid profile editor projection");
    }
    const contextSourceKind = view["contextSourceKind"];
    const contextFollowSourceId = view["contextFollowSourceId"];
    if (
      (contextSourceKind !== undefined || contextFollowSourceId !== undefined) &&
      !(
        (contextSourceKind === "follow" && stopIdentifier(contextFollowSourceId)) ||
        ((contextSourceKind === "snapshot" || contextSourceKind === "none") &&
          contextFollowSourceId === null)
      )
    )
      throw new Error("private runtime returned invalid Context provenance");
    const skillsSourceKind = view["skillsSourceKind"];
    const skillsFollowSourceId = view["skillsFollowSourceId"];
    if (
      skillsSourceKind !== undefined &&
      ((skillsSourceKind !== "follow" &&
        skillsSourceKind !== "snapshot" &&
        skillsSourceKind !== "none") ||
        (skillsFollowSourceId !== null && !stopIdentifier(skillsFollowSourceId)))
    ) {
      throw new Error("private runtime returned invalid Skills provenance");
    }
    if (text(view["selectionRevision"]))
      ctx.selectionTokens.set(resolved.profileId, view["selectionRevision"]);
    else ctx.selectionTokens.delete(resolved.profileId);
    const cached = Object.freeze({
      resolved,
      authReferencesSourceKind,
      authReferencesFollowSourceId:
        typeof authReferencesSourceId === "string" ? authReferencesSourceId : undefined,
      sourceKind,
      followSourceId: typeof sourceId === "string" ? sourceId : undefined,
      pluginConfigurationSourceKind,
      pluginConfigurationFollowSourceId:
        typeof pluginConfigurationSourceId === "string" ? pluginConfigurationSourceId : undefined,
      instructionsSourceKind,
      instructionsFollowSourceId:
        typeof instructionsSourceId === "string" ? instructionsSourceId : undefined,
      ...(contextSourceKind === "follow" ||
      contextSourceKind === "snapshot" ||
      contextSourceKind === "none"
        ? { contextSourceKind }
        : {}),
      ...(typeof contextFollowSourceId === "string" ? { contextFollowSourceId } : {}),
      ...(skillsSourceKind === "follow" ||
      skillsSourceKind === "snapshot" ||
      skillsSourceKind === "none"
        ? { skillsSourceKind }
        : {}),
      ...(typeof skillsFollowSourceId === "string" ? { skillsFollowSourceId } : {}),
      draftName: view["draftName"],
      hasUnsavedChanges: view["hasUnsavedChanges"],
      nextDestination:
        parsePrivateNextDestination(view["nextDestination"], resolved.profileId) ?? null,
    });
    ctx.views.set(resolved.profileId, cached);
    return cached;
  }

  async function skillProfileMutation(
    action: string,
    profileId: string,
    params: Record<string, unknown> = {},
  ): Promise<unknown> {
    if (
      !stopIdentifier(profileId) ||
      (action === "follow" && !stopIdentifier(params["sourceProfileId"]))
    )
      throw new Error("invalid Skills profile identity");
    const generation = (ctx.skillsWriteGenerations.get(profileId) ?? 0) + 1;
    ctx.skillsWriteGenerations.set(profileId, generation);
    const value = resultObject(
      await ctx.call(`client.profile.skills.${action}`, { profileId, ...params }),
    );
    if (ctx.skillsWriteGenerations.get(profileId) !== generation)
      throw new Error("superseded Skills profile response");
    const projected = resolvedProfile(value["profile"]);
    skillIds(projected.sections.skills?.values["selectedSkillIds"] ?? []);
    if (projected.profileId !== profileId)
      throw new Error("private runtime returned mismatched Skills profile");
    if (action !== "set" && action !== "clear") {
      const result = resultObject(value["result"]);
      const allowed =
        action === "follow"
          ? ["updated", "conflict", "invalid"]
          : action === "freeze"
            ? ["frozen", "not-followed", "conflict", "invalid"]
            : ["detached", "not-attached", "conflict", "invalid"];
      if (
        !allowed.includes(String(result["status"])) ||
        (result["status"] === "invalid" && !text(result["error"])) ||
        (result["status"] === "conflict" &&
          (!Array.isArray(result["changedProfileIds"]) ||
            !result["changedProfileIds"].every(stopIdentifier)))
      )
        throw new Error("private runtime returned invalid Skills mutation");
    }
    cacheView(value);
    return value["result"];
  }

  function updateProfiles(value: unknown): void {
    const incoming = profileSummaries(value);
    const cut =
      value !== null && typeof value === "object" ? ctx.summaryCuts.get(value) : undefined;
    if (!cut) {
      ctx.profiles = incoming;
      return;
    }
    if (cut.epoch !== ctx.peerEpoch) throw new StaleProfileReply();
    const protectedEntry = (id: string): boolean =>
      ctx.issued.get(id) !== cut.issued.get(id) ||
      (ctx.summaryVersions.get(id) ?? 0) > cut.sequence;
    const next = incoming.filter((profile) => !protectedEntry(profile.id));
    for (const profile of ctx.profiles) if (protectedEntry(profile.id)) next.push(profile);
    for (const profile of next)
      if (!protectedEntry(profile.id)) ctx.summaryVersions.set(profile.id, cut.sequence);
    ctx.profiles = Object.freeze(next);
  }
}

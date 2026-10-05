import { randomUUID } from "node:crypto";
import { encodeRpcRequest, parseRpcEnvelope } from "../../protocol/src/rpc-envelope.ts";
import {
  replayEventProjection,
  type EventHistoryIdentity,
} from "../../protocol/src/event-contract.ts";
import {
  parsePrivateNextDestination,
  type PrivateNextDestination,
} from "../../protocol/src/provider-destination.ts";
import { parseControlFrame, type ControlObject } from "../../protocol/src/session-contract.ts";
import type {
  PrivateRuntimeApproval,
  PrivateRuntimeProfileSummary,
} from "../../runtime/src/service/application.ts";
import type { ExecutionIdentity } from "../../protocol/src/handshake-contract.ts";
import type {
  ProfileDraftAuthReferencesDetachResult,
  ProfileDraftAuthReferencesFreezeResult,
  ProfileDraftAuthReferencesFollowResult,
  ProfileDraftAppearanceDetachResult,
  ProfileDraftAppearanceFreezeResult,
  ProfileDraftAppearanceFollowResult,
  ProfileDraftCopyResult,
  ProfileDraftCreateResult,
  ProfileDraftNameResult,
  ProfileDraftPluginConfigurationDetachResult,
  ProfileDraftPluginConfigurationFollowResult,
  ProfileDraftPluginConfigurationFreezeResult,
  ProfileDraftInstructionsDetachResult,
  ProfileDraftInstructionsFollowResult,
  ProfileDraftInstructionsFreezeResult,
  ProfileDraftSaveResult,
} from "../../runtime/src/profiles/drafts.ts";
import type {
  AppearanceSettingName,
  OptionalAppearanceSettings,
} from "../../runtime/src/profiles/appearance-settings.ts";
import type { ProfileDefinition, ResolvedProfile } from "../../runtime/src/profiles/resolve.ts";
import type { PrivateLocalConnection } from "./local-connection.ts";
import type { RuntimeClientSnapshot } from "../../../apps/tui/src/shell/shell.tsx";

export interface RemoteWorkspaceSnapshot {
  readonly snapshotFrame: Uint8Array;
  readonly runtime: RuntimeClientSnapshot;
  readonly profiles: readonly PrivateRuntimeProfileSummary[];
  readonly providerLabel: string;
  readonly nextDestination?: PrivateNextDestination;
  readonly activeStop?: RemoteActiveStopTarget;
  readonly pendingApproval?: PrivateRuntimeApproval;
}

export interface RemoteActiveStopTarget {
  readonly identity: EventHistoryIdentity;
  readonly submissionId: string;
  readonly execution: ExecutionIdentity;
  readonly status: "active" | "stopping";
}

interface CachedProfileView {
  readonly resolved: ResolvedProfile;
  readonly authReferencesSourceKind: "follow" | "snapshot" | "none";
  readonly authReferencesFollowSourceId: string | undefined;
  readonly sourceKind: "follow" | "snapshot" | "none";
  readonly followSourceId: string | undefined;
  readonly pluginConfigurationSourceKind: "follow" | "snapshot" | "none";
  readonly pluginConfigurationFollowSourceId: string | undefined;
  readonly instructionsSourceKind: "follow" | "snapshot" | "none";
  readonly instructionsFollowSourceId: string | undefined;
  readonly draftName: string;
  readonly hasUnsavedChanges: boolean;
  readonly nextDestination: PrivateNextDestination | null;
}

export interface RemoteProfilePeer {
  openWorkspace(): Promise<RemoteWorkspaceSnapshot>;
  selectProfile(profileId: string): Promise<RemoteWorkspaceSnapshot>;
  listProfiles(): readonly PrivateRuntimeProfileSummary[];
  profileCommandId(profileId: string): string;
  getNextDestination(profileId: string): PrivateNextDestination | null | undefined;
  loadDraft(profileId: string): Promise<ResolvedProfile>;
  openDraft(profileId: string): Promise<void>;
  resolveDraft(profileId: string): ResolvedProfile;
  getDraftName(profileId: string): string | undefined;
  updateDraftName(profileId: string, displayName: string): Promise<ProfileDraftNameResult>;
  hasUnsavedChanges(profileId: string): boolean;
  setAppearanceTheme(profileId: string, theme: "light" | "dark"): Promise<void>;
  setAppearanceSettings(
    profileId: string,
    patch: {
      readonly updates?: OptionalAppearanceSettings;
      readonly clear?: readonly AppearanceSettingName[];
    },
  ): Promise<ResolvedProfile>;
  getAuthReferencesSourceKind(
    profileId: string,
  ): CachedProfileView["authReferencesSourceKind"] | undefined;
  getAuthReferencesFollowSourceId(profileId: string): string | undefined;
  setAuthReferencesFollowSource(
    profileId: string,
    sourceProfileId: string,
  ): Promise<ProfileDraftAuthReferencesFollowResult>;
  freezeFollowedAuthReferences(profileId: string): Promise<ProfileDraftAuthReferencesFreezeResult>;
  detachAuthReferencesSource(profileId: string): Promise<ProfileDraftAuthReferencesDetachResult>;
  getAppearanceSourceKind(profileId: string): CachedProfileView["sourceKind"] | undefined;
  getAppearanceFollowSourceId(profileId: string): string | undefined;
  setAppearanceFollowSource(
    profileId: string,
    sourceProfileId: string,
  ): Promise<ProfileDraftAppearanceFollowResult>;
  freezeFollowedAppearance(profileId: string): Promise<ProfileDraftAppearanceFreezeResult>;
  detachAppearanceSource(profileId: string): Promise<ProfileDraftAppearanceDetachResult>;
  getPluginConfigurationSourceKind(
    profileId: string,
  ): CachedProfileView["pluginConfigurationSourceKind"] | undefined;
  getPluginConfigurationFollowSourceId(profileId: string): string | undefined;
  setPluginConfigurationFollowSource(
    profileId: string,
    sourceProfileId: string,
  ): Promise<ProfileDraftPluginConfigurationFollowResult>;
  freezeFollowedPluginConfiguration(
    profileId: string,
  ): Promise<ProfileDraftPluginConfigurationFreezeResult>;
  detachPluginConfigurationSource(
    profileId: string,
  ): Promise<ProfileDraftPluginConfigurationDetachResult>;
  getInstructionsSourceKind(
    profileId: string,
  ): CachedProfileView["instructionsSourceKind"] | undefined;
  getInstructionsFollowSourceId(profileId: string): string | undefined;
  setInstructionsText(profileId: string, text: string): Promise<void>;
  setInstructionsFollowSource(
    profileId: string,
    sourceProfileId: string,
  ): Promise<ProfileDraftInstructionsFollowResult>;
  freezeFollowedInstructions(profileId: string): Promise<ProfileDraftInstructionsFreezeResult>;
  detachInstructionsSource(profileId: string): Promise<ProfileDraftInstructionsDetachResult>;
  revertAppearanceTheme(profileId: string): Promise<boolean>;
  discardDraft(profileId: string): Promise<boolean>;
  saveDraft(profileId: string): Promise<ProfileDraftSaveResult>;
  createProfile(displayName: string): Promise<ProfileDraftCreateResult>;
  deleteProfile(profileId: string): Promise<RemoteWorkspaceSnapshot>;
  saveDraftAsCopy(sourceProfileId: string, displayName: string): Promise<ProfileDraftCopyResult>;
  decideApproval(approval: PrivateRuntimeApproval, decision: "approve" | "deny"): Promise<void>;
  stopSession(
    identity: EventHistoryIdentity,
    submissionId: string,
    execution: ExecutionIdentity,
  ): Promise<void>;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 1_048_576;
}

function stopIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= 256 &&
    !value.includes("\0")
  );
}

export function privateRuntimeActiveStop(value: unknown): RemoteActiveStopTarget | undefined {
  if (value === undefined) return undefined;
  if (
    !record(value) ||
    Object.keys(value).length !== 4 ||
    (value["status"] !== "active" && value["status"] !== "stopping") ||
    !stopIdentifier(value["submissionId"]) ||
    !record(value["identity"]) ||
    Object.keys(value["identity"]).length !== 3 ||
    !record(value["execution"]) ||
    Object.keys(value["execution"]).length !== 4
  )
    throw new Error("private runtime returned an invalid active stop target");
  const identity = value["identity"];
  const execution = value["execution"];
  if (
    !stopIdentifier(identity["runtimeId"]) ||
    !stopIdentifier(identity["historyId"]) ||
    !stopIdentifier(identity["sessionId"]) ||
    !stopIdentifier(execution["profileId"]) ||
    !stopIdentifier(execution["runId"]) ||
    !stopIdentifier(execution["generation"]) ||
    !stopIdentifier(execution["configRevision"])
  )
    throw new Error("private runtime returned an invalid active stop target");
  return {
    identity: {
      runtimeId: identity["runtimeId"],
      historyId: identity["historyId"],
      sessionId: identity["sessionId"],
    },
    submissionId: value["submissionId"],
    execution: {
      profileId: execution["profileId"],
      runId: execution["runId"],
      generation: execution["generation"],
      configRevision: execution["configRevision"],
    },
    status: value["status"],
  };
}

function profileSummary(value: unknown): PrivateRuntimeProfileSummary {
  if (!record(value) || !text(value["id"]) || !text(value["label"]) || !text(value["revision"])) {
    throw new Error("private runtime returned an invalid profile summary");
  }
  return { id: value["id"], label: value["label"], revision: value["revision"] };
}

function profileSummaries(value: unknown): readonly PrivateRuntimeProfileSummary[] {
  if (!Array.isArray(value) || value.length > 128)
    throw new Error("private runtime returned an invalid profile list");
  return Object.freeze(value.map(profileSummary));
}

function transcriptEntries(value: unknown): RuntimeClientSnapshot["transcript"] {
  if (!Array.isArray(value) || value.length > 32)
    throw new Error("private runtime returned an invalid transcript");
  return Object.freeze(
    value.map((entry) => {
      if (
        !record(entry) ||
        !text(entry["id"]) ||
        entry["kind"] !== "assistant" ||
        !text(entry["title"]) ||
        typeof entry["content"] !== "string"
      ) {
        throw new Error("private runtime returned an invalid transcript entry");
      }
      const status = entry["status"];
      if (status !== "completed" && status !== "failed")
        throw new Error("private runtime returned an invalid transcript status");
      return {
        id: entry["id"],
        kind: "assistant" as const,
        status: status as "completed" | "failed",
        title: entry["title"],
        content: entry["content"],
      };
    }),
  );
}

function privateRuntimeApproval(value: unknown): PrivateRuntimeApproval | undefined {
  if (value === undefined) return undefined;
  const legacyKeys = [
    "approvalId",
    "approvalBinding",
    "grantId",
    "execution",
    "path",
    "resourcePath",
    "expectedRevision",
    "replacementDigest",
    "replacement",
  ];
  const currentKeys = [...legacyKeys.slice(0, 2), "operation", "principal", ...legacyKeys.slice(2)];
  if (
    !record(value) ||
    !(
      (Object.keys(value).length === legacyKeys.length &&
        legacyKeys.every((key) => Object.hasOwn(value, key))) ||
      (Object.keys(value).length === currentKeys.length &&
        currentKeys.every((key) => Object.hasOwn(value, key)))
    ) ||
    !record(value["execution"]) ||
    Object.keys(value["execution"]).length !== 4
  ) {
    throw new Error("private runtime returned an invalid pending approval");
  }
  const execution = value["execution"];
  if (
    !text(value["approvalId"]) ||
    !text(value["approvalBinding"]) ||
    !text(value["grantId"]) ||
    !text(value["path"]) ||
    !text(value["resourcePath"]) ||
    !text(value["expectedRevision"]) ||
    !text(value["replacementDigest"]) ||
    typeof value["replacement"] !== "string" ||
    value["replacement"].length > 1_048_576 ||
    !text(execution["profileId"]) ||
    !text(execution["runId"]) ||
    !text(execution["generation"]) ||
    !text(execution["configRevision"])
  ) {
    throw new Error("private runtime returned an invalid pending approval");
  }
  if (Object.hasOwn(value, "operation")) {
    const principal = value["principal"];
    if (
      (value["operation"] !== "edit" &&
        value["operation"] !== "create" &&
        value["operation"] !== "replace") ||
      !record(principal) ||
      Object.keys(principal).length !== 3 ||
      principal["kind"] !== "model" ||
      (principal["provider"] !== "responses" &&
        principal["provider"] !== "messages" &&
        principal["provider"] !== "generate-content") ||
      !text(principal["model"])
    ) {
      throw new Error("private runtime returned an invalid approval operation or principal");
    }
  }
  return value as unknown as PrivateRuntimeApproval;
}

function resolvedProfile(value: unknown): ResolvedProfile {
  if (!record(value) || !text(value["profileId"]) || !record(value["sections"]))
    throw new Error("private runtime returned an invalid profile projection");
  const sections = value["sections"];
  for (const section of [
    "authReferences",
    "appearance",
    "permissionRequests",
    "pluginConfiguration",
    "instructions",
  ] as const) {
    const candidate = sections[section];
    if (!record(candidate) || !record(candidate["values"]) || !record(candidate["provenance"]))
      throw new Error("private runtime returned an invalid profile section");
  }
  if (
    !Array.isArray(value["warnings"]) ||
    (value["draftError"] !== undefined && typeof value["draftError"] !== "string")
  ) {
    throw new Error("private runtime returned invalid profile diagnostics");
  }
  return value as unknown as ResolvedProfile;
}

function definition(value: unknown): ProfileDefinition {
  if (
    !record(value) ||
    !text(value["id"]) ||
    !text(value["displayName"]) ||
    !text(value["revision"]) ||
    !record(value["sections"])
  ) {
    throw new Error("private runtime returned an invalid profile definition");
  }
  return value as unknown as ProfileDefinition;
}

function resultObject(value: unknown): Record<string, unknown> {
  if (!record(value)) throw new Error("private runtime returned an invalid response");
  return value;
}

function wireParams(value: unknown): ControlObject {
  const json = JSON.stringify(value);
  if (json === undefined) throw new Error("private runtime request is not JSON-compatible");
  const parsed = parseControlFrame(new TextEncoder().encode(`${json}\n`)).value;
  if (!record(parsed) || Array.isArray(parsed))
    throw new Error("private runtime request must be an object");
  return parsed;
}

function stopAcknowledged(
  value: unknown,
  identity: EventHistoryIdentity,
  submissionId: string,
  execution: ExecutionIdentity,
): boolean {
  if (
    !record(value) ||
    Object.keys(value).length !== 4 ||
    value["status"] !== "pending" ||
    value["submissionId"] !== submissionId ||
    !record(value["identity"]) ||
    Object.keys(value["identity"]).length !== 3 ||
    !record(value["execution"]) ||
    Object.keys(value["execution"]).length !== 4
  )
    return false;
  const receivedIdentity = value["identity"];
  const receivedExecution = value["execution"];
  return (
    receivedIdentity["runtimeId"] === identity.runtimeId &&
    receivedIdentity["historyId"] === identity.historyId &&
    receivedIdentity["sessionId"] === identity.sessionId &&
    receivedExecution["profileId"] === execution.profileId &&
    receivedExecution["runId"] === execution.runId &&
    receivedExecution["generation"] === execution.generation &&
    receivedExecution["configRevision"] === execution.configRevision
  );
}

export function createRemoteProfilePeer(connection: PrivateLocalConnection): RemoteProfilePeer {
  const views = new Map<string, CachedProfileView>();
  const commandIds = new Map<string, string>();
  let profiles: readonly PrivateRuntimeProfileSummary[] = Object.freeze([]);
  let requestNumber = 0;

  async function call(method: string, params: Record<string, unknown>): Promise<unknown> {
    const frame = await connection.sendFrame(
      encodeRpcRequest(method, `profile-${++requestNumber}`, wireParams(params)),
    );
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind !== "response") throw new Error("private runtime omitted an RPC response");
    if ("error" in envelope) throw new Error(envelope.error.message);
    return envelope.result;
  }

  function cacheView(value: unknown): CachedProfileView {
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
      draftName: view["draftName"],
      hasUnsavedChanges: view["hasUnsavedChanges"],
      nextDestination:
        parsePrivateNextDestination(view["nextDestination"], resolved.profileId) ?? null,
    });
    views.set(resolved.profileId, cached);
    return cached;
  }

  function updateProfiles(value: unknown): void {
    profiles = profileSummaries(value);
  }

  function workspace(value: unknown): RemoteWorkspaceSnapshot {
    const snapshot = resultObject(value);
    const profile = resultObject(snapshot["profile"]);
    if (
      !text(snapshot["frame"]) ||
      !text(profile["id"]) ||
      !text(profile["label"]) ||
      !text(snapshot["providerLabel"])
    )
      throw new Error("private runtime returned an invalid session snapshot");
    const snapshotFrame = new TextEncoder().encode(snapshot["frame"]);
    const replay = replayEventProjection(snapshotFrame, []);
    if (replay.status !== "applied" || replay.projection.identity.sessionId !== profile["id"])
      throw new Error("private runtime returned an invalid session projection");
    const runtime: RuntimeClientSnapshot = {
      connection: "connected",
      profile: { id: profile["id"], label: profile["label"] },
      projection: replay.projection,
      transcript: transcriptEntries(snapshot["transcript"]),
    };
    const pendingApproval = privateRuntimeApproval(snapshot["pendingApproval"]);
    const activeStop = privateRuntimeActiveStop(snapshot["activeStop"]);
    const nextDestination = parsePrivateNextDestination(snapshot["nextDestination"], profile["id"]);
    const cached = views.get(profile["id"]);
    if (cached) {
      views.set(
        profile["id"],
        Object.freeze({ ...cached, nextDestination: nextDestination ?? null }),
      );
    }
    updateProfiles(snapshot["profiles"]);
    return {
      snapshotFrame,
      runtime,
      profiles,
      providerLabel: snapshot["providerLabel"],
      ...(nextDestination === undefined ? {} : { nextDestination }),
      ...(activeStop === undefined ? {} : { activeStop }),
      ...(pendingApproval === undefined ? {} : { pendingApproval }),
    };
  }

  function current(profileId: string): CachedProfileView {
    const view = views.get(profileId);
    if (!view) throw new Error("profile projection is not loaded");
    return view;
  }

  return {
    async openWorkspace(): Promise<RemoteWorkspaceSnapshot> {
      return workspace(await call("client.runtime.open", {}));
    },
    async selectProfile(profileId): Promise<RemoteWorkspaceSnapshot> {
      return workspace(await call("client.profile.select", { profileId }));
    },
    listProfiles: () => profiles,
    getNextDestination: (profileId) => views.get(profileId)?.nextDestination,
    profileCommandId(profileId): string {
      let commandId = commandIds.get(profileId);
      if (!commandId) {
        commandId = `profile.select.${randomUUID()}`;
        commandIds.set(profileId, commandId);
      }
      return commandId;
    },
    async loadDraft(profileId): Promise<ResolvedProfile> {
      return cacheView(await call("client.profile.open", { profileId })).resolved;
    },
    async openDraft(profileId): Promise<void> {
      await this.loadDraft(profileId);
    },
    resolveDraft: (profileId) => current(profileId).resolved,
    getDraftName: (profileId) => views.get(profileId)?.draftName,
    async updateDraftName(profileId, displayName): Promise<ProfileDraftNameResult> {
      const value = resultObject(await call("client.profile.name.set", { profileId, displayName }));
      cacheView(value);
      const result = resultObject(value["result"]);
      if (result["status"] === "updated") return { status: "updated" };
      if (result["status"] === "invalid" && typeof result["error"] === "string")
        return { status: "invalid", error: result["error"] };
      throw new Error("private runtime returned an invalid profile name result");
    },
    hasUnsavedChanges: (profileId) => current(profileId).hasUnsavedChanges,
    async setAppearanceTheme(profileId, theme): Promise<void> {
      cacheView(await call("client.profile.theme.set", { profileId, theme }));
    },
    async setAppearanceSettings(profileId, patch): Promise<ResolvedProfile> {
      return cacheView(
        await call("client.profile.appearance.settings.set", { profileId, ...patch }),
      ).resolved;
    },
    getAuthReferencesSourceKind: (profileId) => views.get(profileId)?.authReferencesSourceKind,
    getAuthReferencesFollowSourceId: (profileId) =>
      views.get(profileId)?.authReferencesFollowSourceId,
    async setAuthReferencesFollowSource(
      profileId,
      sourceProfileId,
    ): Promise<ProfileDraftAuthReferencesFollowResult> {
      const value = resultObject(
        await call("client.profile.authReferences.follow", { profileId, sourceProfileId }),
      );
      cacheView(value);
      return value["result"] as ProfileDraftAuthReferencesFollowResult;
    },
    async freezeFollowedAuthReferences(profileId): Promise<ProfileDraftAuthReferencesFreezeResult> {
      const value = resultObject(await call("client.profile.authReferences.freeze", { profileId }));
      cacheView(value);
      return value["result"] as ProfileDraftAuthReferencesFreezeResult;
    },
    async detachAuthReferencesSource(profileId): Promise<ProfileDraftAuthReferencesDetachResult> {
      const value = resultObject(await call("client.profile.authReferences.detach", { profileId }));
      cacheView(value);
      return value["result"] as ProfileDraftAuthReferencesDetachResult;
    },
    getAppearanceSourceKind: (profileId) => views.get(profileId)?.sourceKind,
    getAppearanceFollowSourceId: (profileId) => views.get(profileId)?.followSourceId,
    async setAppearanceFollowSource(
      profileId,
      sourceProfileId,
    ): Promise<ProfileDraftAppearanceFollowResult> {
      const value = resultObject(
        await call("client.profile.appearance.follow", { profileId, sourceProfileId }),
      );
      cacheView(value);
      return value["result"] as ProfileDraftAppearanceFollowResult;
    },
    async freezeFollowedAppearance(profileId): Promise<ProfileDraftAppearanceFreezeResult> {
      const value = resultObject(await call("client.profile.appearance.freeze", { profileId }));
      cacheView(value);
      return value["result"] as ProfileDraftAppearanceFreezeResult;
    },
    async detachAppearanceSource(profileId): Promise<ProfileDraftAppearanceDetachResult> {
      const value = resultObject(await call("client.profile.appearance.detach", { profileId }));
      cacheView(value);
      return value["result"] as ProfileDraftAppearanceDetachResult;
    },
    getPluginConfigurationSourceKind: (profileId) =>
      views.get(profileId)?.pluginConfigurationSourceKind,
    getPluginConfigurationFollowSourceId: (profileId) =>
      views.get(profileId)?.pluginConfigurationFollowSourceId,
    async setPluginConfigurationFollowSource(
      profileId,
      sourceProfileId,
    ): Promise<ProfileDraftPluginConfigurationFollowResult> {
      const value = resultObject(
        await call("client.profile.pluginConfiguration.follow", { profileId, sourceProfileId }),
      );
      cacheView(value);
      return value["result"] as ProfileDraftPluginConfigurationFollowResult;
    },
    async freezeFollowedPluginConfiguration(
      profileId,
    ): Promise<ProfileDraftPluginConfigurationFreezeResult> {
      const value = resultObject(
        await call("client.profile.pluginConfiguration.freeze", { profileId }),
      );
      cacheView(value);
      return value["result"] as ProfileDraftPluginConfigurationFreezeResult;
    },
    async detachPluginConfigurationSource(
      profileId,
    ): Promise<ProfileDraftPluginConfigurationDetachResult> {
      const value = resultObject(
        await call("client.profile.pluginConfiguration.detach", { profileId }),
      );
      cacheView(value);
      return value["result"] as ProfileDraftPluginConfigurationDetachResult;
    },
    getInstructionsSourceKind: (profileId) => views.get(profileId)?.instructionsSourceKind,
    getInstructionsFollowSourceId: (profileId) => views.get(profileId)?.instructionsFollowSourceId,
    async setInstructionsText(profileId, instructionText): Promise<void> {
      cacheView(
        await call("client.profile.instructions.set", { profileId, text: instructionText }),
      );
    },
    async setInstructionsFollowSource(
      profileId,
      sourceProfileId,
    ): Promise<ProfileDraftInstructionsFollowResult> {
      const value = resultObject(
        await call("client.profile.instructions.follow", { profileId, sourceProfileId }),
      );
      cacheView(value);
      return value["result"] as ProfileDraftInstructionsFollowResult;
    },
    async freezeFollowedInstructions(profileId): Promise<ProfileDraftInstructionsFreezeResult> {
      const value = resultObject(await call("client.profile.instructions.freeze", { profileId }));
      cacheView(value);
      return value["result"] as ProfileDraftInstructionsFreezeResult;
    },
    async detachInstructionsSource(profileId): Promise<ProfileDraftInstructionsDetachResult> {
      const value = resultObject(await call("client.profile.instructions.detach", { profileId }));
      cacheView(value);
      return value["result"] as ProfileDraftInstructionsDetachResult;
    },
    async revertAppearanceTheme(profileId): Promise<boolean> {
      const value = resultObject(await call("client.profile.theme.revert", { profileId }));
      cacheView(value);
      return value["changed"] === true;
    },
    async discardDraft(profileId): Promise<boolean> {
      const value = resultObject(await call("client.profile.discard", { profileId }));
      cacheView(value);
      return value["discarded"] === true;
    },
    async saveDraft(profileId): Promise<ProfileDraftSaveResult> {
      const value = resultObject(await call("client.profile.save", { profileId }));
      cacheView(value);
      updateProfiles(value["profiles"]);
      const result = resultObject(value["result"]);
      if (result["status"] === "saved")
        return { status: "saved", profile: definition(result["profile"]) };
      if (result["status"] === "conflict" && Array.isArray(result["changedProfileIds"]))
        return { status: "conflict", changedProfileIds: result["changedProfileIds"] as string[] };
      if (result["status"] === "invalid" && typeof result["error"] === "string")
        return { status: "invalid", error: result["error"] };
      throw new Error("private runtime returned an invalid profile save result");
    },
    async createProfile(displayName): Promise<ProfileDraftCreateResult> {
      const value = resultObject(await call("client.profile.create", { displayName }));
      updateProfiles(value["profiles"]);
      const result = resultObject(value["result"]);
      if (result["status"] === "created")
        return { status: "created", profile: definition(result["profile"]) };
      if (result["status"] === "invalid" && typeof result["error"] === "string")
        return { status: "invalid", error: result["error"] };
      throw new Error("private runtime returned an invalid profile create result");
    },
    async deleteProfile(profileId): Promise<RemoteWorkspaceSnapshot> {
      const value = resultObject(await call("client.profile.delete", { profileId }));
      if (value["deleted"] !== true) throw new Error("profile deletion was not acknowledged");
      const snapshot = workspace(value["snapshot"]);
      views.delete(profileId);
      return snapshot;
    },
    async saveDraftAsCopy(sourceProfileId, displayName): Promise<ProfileDraftCopyResult> {
      const value = resultObject(
        await call("client.profile.copy", { profileId: sourceProfileId, displayName }),
      );
      updateProfiles(value["profiles"]);
      const result = resultObject(value["result"]);
      if (result["status"] === "copied")
        return { status: "copied", profile: definition(result["profile"]) };
      if (result["status"] === "conflict" && Array.isArray(result["changedProfileIds"]))
        return { status: "conflict", changedProfileIds: result["changedProfileIds"] as string[] };
      if (result["status"] === "invalid" && typeof result["error"] === "string")
        return { status: "invalid", error: result["error"] };
      throw new Error("private runtime returned an invalid profile copy result");
    },
    async decideApproval(
      approval: PrivateRuntimeApproval,
      decision: "approve" | "deny",
    ): Promise<void> {
      await call("client.approval.decide", { approval, decision });
    },
    async stopSession(
      identity: EventHistoryIdentity,
      submissionId: string,
      execution: ExecutionIdentity,
    ): Promise<void> {
      const result = await call("client.session.stop", { identity, submissionId, execution });
      if (!stopAcknowledged(result, identity, submissionId, execution))
        throw new Error("private runtime returned an invalid stop acknowledgement");
    },
  };
}

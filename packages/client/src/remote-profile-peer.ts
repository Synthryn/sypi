import {
  historyIdentifier,
  historyMessageIdentifier,
  parseSessionHistoryPage,
  type SessionHistoryPage,
} from "../../runtime/src/sessions/history-page.ts";
import {
  catalogIdentifier,
  catalogSequence,
  compareSessionCatalogRows,
  parseSessionCatalogPage,
  parseSessionMetadata,
  type SessionMetadata,
  parseSessionMetadataResult,
  prepareSessionCatalogQuery,
  prepareSessionMetadataValues,
  sessionTitleKey,
  type SessionCatalogPage,
  type SessionCatalogQuery,
  type SessionMetadataResult,
  type SessionMetadataValues,
} from "../../protocol/src/session-catalog.ts";
import {
  parseSessionForkLinks,
  parseSessionForkResult,
  type SessionForkLink,
  type SessionForkResult,
} from "../../protocol/src/session-fork.ts";
import type { McpConnectionStatus } from "../../runtime/src/mcp/connection-runtime.ts";
import type { McpOAuthChallenge, McpOAuthView } from "../../runtime/src/mcp/oauth.ts";
import { parseMcpOAuthChallenge, parseMcpOAuthView } from "./mcp-oauth.ts";
import type { ModelControls } from "../../protocol/src/model-controls.ts";
import type { PluginSelector } from "../../protocol/src/plugin-customization-contract.ts";
import { parseSubscriptionUsage } from "../../protocol/src/subscription-usage.ts";
import { isChildWorkStatus } from "../../protocol/src/child-work-contract.ts";
import {
  parseProviderAuthResult,
  type ProviderAuthRequest,
  type ProviderAuthResult,
} from "../../protocol/src/provider-auth-contract.ts";
import {
  isPluginExecutionOrder,
  type PluginOrderEntry,
} from "../../runtime/src/profiles/plugin-order.ts";
import {
  isProfilePluginSettings,
  type ProfilePluginSettings,
} from "../../runtime/src/profiles/plugin-packages.ts";
import { parseContextReadback } from "./context.ts";
import type { ContextReadback, CompactionChoice } from "../../runtime/src/context/compaction.ts";
import type { SideAnswer, SideUsage } from "../../runtime/src/service/side-question.ts";
import type { ContextDecisionTarget } from "../../runtime/src/service/context-control.ts";
import { modelContextLimits } from "../../runtime/src/context/capacity.ts";
import {
  contextSettings,
  type ContextSettings,
} from "../../runtime/src/profiles/context-settings.ts";
import { isDeepStrictEqual } from "node:util";
import {
  validateGrantSelector,
  type AuthoritySnapshot,
  type GrantRecord,
  type GrantScope,
  type GrantSelector,
} from "../../runtime/src/permissions/grants.ts";
import type {
  ApprovalOffers,
  GrantDecision,
  GrantDecisionReceipt,
  Starter,
  StarterOffer,
} from "../../runtime/src/service/grants.ts";
import type { PluginConsentTarget } from "../../runtime/src/plugins/dispatch.ts";

import type { McpConsentTarget } from "../../runtime/src/mcp/tool-consent.ts";
import type { McpContextApproval } from "../../runtime/src/mcp/context-consent.ts";
import {
  parseMcpContextPage,
  parseMcpContextRequest,
  parseMcpContextResult,
  parseMcpContextOriginal,
  type McpContextPage,
  type McpContextRequest,
  type McpContextResult,
  type McpContextReference,
  type McpContextOriginal,
} from "../../protocol/src/mcp-context.ts";

import {
  parseRecordedAdmissionPage,
  type RecordedAdmissionPage,
} from "../../runtime/src/sessions/recorded-admissions.ts";
import {
  parseRecordedMessagePage,
  type RecordedMessagePage,
} from "../../runtime/src/sessions/recorded-messages.ts";
import {
  parseRecordedMessageSearchPage,
  type RecordedMessageSearchPage,
} from "../../runtime/src/sessions/recorded-message-search.ts";
import {
  parseRecordedSessionFilterPage,
  type RecordedSessionFilterPage,
} from "../../runtime/src/sessions/recorded-session-filters.ts";
import { isConversationSearchQuery } from "../../runtime/src/storage/conversation-search.ts";
import {
  parseSessionFilter,
  type SessionFilter,
} from "../../runtime/src/storage/session-filter-pages.ts";
import {
  parseRecordedReplyPreview,
  type RecordedReplyPreview,
} from "../../runtime/src/sessions/recorded-reply.ts";
import {
  parseContributorReadback,
  type ContributorReadback,
} from "../../runtime/src/usage/contributors.ts";
import { parseUsageReadback, type UsageReadback } from "../../runtime/src/usage/reported.ts";
import {
  parseSavedSessionRequests,
  parseSavedSessionRequestPage,
  type SavedSessionRequestPage,
  type SavedSessionRequests,
} from "../../runtime/src/usage/saved-requests.ts";
import {
  parsePortableCoreProfile,
  parseProfileTransferWarnings,
  importedCoreProfileSections,
  type PortableCoreProfile,
  type ProfileTransferPreview,
  type ProfileTransferWarning,
} from "../../runtime/src/profiles/import-export.ts";
import { isAbsolute } from "node:path";
import {
  isMcpServerProtocolVersion,
  parseMcpDiscoverySetting,
  type EffectiveMcpSettings,
  type McpServerSetting,
  type McpSettingsMutation,
  type McpSettingsScope,
} from "../../runtime/src/mcp/settings.ts";
import { randomUUID } from "node:crypto";
import { encodeRpcRequest, parseRpcEnvelope } from "../../protocol/src/rpc-envelope.ts";
import {
  replayEventProjection,
  type EventHistoryIdentity,
  parseTodoPhases,
  parseAskRequest,
} from "../../protocol/src/event-contract.ts";
import {
  isDisplayableProviderModelIdentifier,
  parsePrivateNextDestination,
  type PrivateNextDestination,
} from "../../protocol/src/provider-destination.ts";
import {
  parseControlValue,
  type ControlObject,
  type ControlValue,
} from "../../protocol/src/session-contract.ts";
import type {
  PrivateRuntimeApproval,
  PrivateRuntimeCommandApproval,
  PrivateRuntimeCommandApprovalTarget,
  PrivateRuntimeCommandState,
  PrivateRuntimeProfileSummary,
  PrivateRuntimeProviderBindingSummary,
} from "../../runtime/src/service/application.ts";
import type {
  CommandApprovalMode,
  RuntimeCommandResultProjection,
  RuntimeCommandSettingsSummary,
} from "../../runtime/src/sessions/command-execution.ts";
import type { ExecutionIdentity } from "../../protocol/src/handshake-contract.ts";
import {
  parsePrivateProfileDraftGuard,
  parsePrivateSavedSidebarRead,
  parseSavedSidebarProducer,
  type PrivateSavedSidebarRead,
  type ProfileDraftAuthReferencesDetachResult,
  type GuardedReply,
  type PrivateProfileDraftGuard,
  type PrivateProfileEditorState,
  type ProfileDraftAuthReferencesFreezeResult,
  type ProfileDraftAuthReferencesFollowResult,
  type ProfileDraftAppearanceDetachResult,
  type ProfileDraftAppearanceFreezeResult,
  type ProfileDraftAppearanceFollowResult,
  type ProfileDraftCopyResult,
  type ProfileDraftCreateResult,
  type ProfileDraftNameResult,
  type ProfileDraftPluginConfigurationDetachResult,
  type ProfileDraftPluginConfigurationFollowResult,
  type ProfileDraftPluginConfigurationFreezeResult,
  type ProfileDraftInstructionsDetachResult,
  type ProfileDraftInstructionsFollowResult,
  type ProfileDraftInstructionsFreezeResult,
  type ProfileDraftSkillsFollowResult,
  type ProfileDraftSkillsFreezeResult,
  type ProfileDraftSkillsDetachResult,
  type ProfileDraftSaveResult,
} from "../../runtime/src/profiles/drafts.ts";
import {
  validateSidebarLayout,
  type AppearanceSettingName,
  type OptionalAppearanceSettings,
  type SidebarLayoutV1,
} from "../../runtime/src/profiles/appearance-settings.ts";
import type { ProfileDefinition, ResolvedProfile } from "../../runtime/src/profiles/resolve.ts";
import type { PrivateLocalConnection } from "./local-connection.ts";
import type { RuntimeClientSnapshot } from "./snapshot.ts";
import { pluginManagementMethods, type PluginManagementPeer } from "./plugins.ts";
export type McpApproval = McpConsentTarget["target"];
export function parseMcpApprovalPending(value: unknown): McpApproval {
  if (
    !record(value) ||
    Object.keys(value).length !== 6 ||
    !text(value["approvalId"]) ||
    !text(value["binding"]) ||
    !text(value["tool"]) ||
    !record(value["execution"]) ||
    Object.keys(value["execution"]).length !== 4 ||
    !["profileId", "runId", "generation", "configRevision"].every((key) =>
      text((value["execution"] as Record<string, unknown>)[key]),
    ) ||
    !record(value["arguments"]) ||
    !record(value["selector"])
  )
    throw new Error("invalid MCP approval");
  parseControlValue(new TextEncoder().encode(`${JSON.stringify(value["arguments"])}\n`));
  validateGrantSelector(value["selector"] as unknown as GrantSelector, {
    kind: "workspace",
    workspaceId: "validation",
  });
  if (value["selector"]["family"] !== "mcp" || value["selector"]["tool"] !== value["tool"])
    throw new Error("invalid MCP approval selector");
  return structuredClone(value) as unknown as McpApproval;
}
export function parseMcpContextApprovalPending(value: unknown): McpContextApproval {
  if (
    !record(value) ||
    Object.keys(value).length !== 11 ||
    !text(value["approvalId"]) ||
    !text(value["operationId"]) ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(value["operationId"]) ||
    !text(value["reference"]) ||
    !/^[a-f0-9]{64}$/u.test(value["reference"]) ||
    !text(value["grantId"]) ||
    !text(value["binding"]) ||
    !text(value["serverId"]) ||
    !text(value["target"]) ||
    (value["operation"] !== "resource.read" && value["operation"] !== "prompt.get") ||
    !record(value["execution"]) ||
    Object.keys(value["execution"]).length !== 4 ||
    !text(value["execution"]["profileId"]) ||
    !text(value["execution"]["runId"]) ||
    !text(value["execution"]["generation"]) ||
    !text(value["execution"]["configRevision"]) ||
    !record(value["arguments"]) ||
    Object.values(value["arguments"]).some((argument) => typeof argument !== "string") ||
    !record(value["selector"])
  )
    throw new Error("invalid MCP context approval");
  validateGrantSelector(value["selector"] as unknown as GrantSelector, { kind: "all-workspaces" });
  if (
    value["selector"]["family"] !== "mcp-context" ||
    value["selector"]["operation"] !== value["operation"] ||
    value["selector"]["target"] !== value["target"]
  )
    throw new Error("invalid MCP context approval selector");
  return structuredClone(value) as unknown as McpContextApproval;
}

export type PluginApproval = PluginConsentTarget["target"];
export function parsePluginApproval(value: unknown): PluginApproval {
  if (
    !record(value) ||
    Object.keys(value).length !== 8 ||
    !["approvalId", "binding", "occurrenceId", "actionId", "actionRevision", "operation"].every(
      (key) => text(value[key]),
    ) ||
    !record(value["execution"]) ||
    Object.keys(value["execution"]).length !== 4 ||
    !record(value["selector"]) ||
    value["selector"]["family"] !== "plugin"
  )
    throw new Error("invalid plugin approval");
  const execution = value["execution"];
  if (
    !["profileId", "generation", "configRevision"].every((key) => text(execution[key])) ||
    !(execution["runId"] === null || text(execution["runId"]))
  )
    throw new Error("invalid plugin execution");
  validateGrantSelector(value["selector"] as unknown as GrantSelector, { kind: "all-workspaces" });
  return structuredClone(value) as unknown as PluginApproval;
}
export interface DisplayedGrantChoice {
  displayed: ApprovalOffers;
  offerId: string;
  highRiskConfirmed: boolean;
}
export interface ProfileGrants extends AuthoritySnapshot {
  profileId: string;
}

function parseApprovalOffers(
  value: unknown,
  approvalId: string,
  profileId: string,
  family: GrantSelector["family"],
): ApprovalOffers {
  if (
    !record(value) ||
    Object.keys(value).length !== 9 ||
    value["approvalId"] !== approvalId ||
    value["profileId"] !== profileId ||
    !text(value["workspaceId"]) ||
    !text(value["incarnation"]) ||
    !Number.isSafeInteger(value["epoch"]) ||
    (value["epoch"] as number) < 0 ||
    !text(value["revision"]) ||
    !text(value["defaultOfferId"]) ||
    !Array.isArray(value["offers"]) ||
    value["offers"].length === 0 ||
    value["offers"].length > 520
  )
    throw new Error("invalid approval offers");
  const ids = new Set<string>();
  if (value["persistentUnavailableReason"] !== null && !text(value["persistentUnavailableReason"]))
    throw new Error("invalid persistence disclosure");
  for (const offer of value["offers"]) {
    if (
      !record(offer) ||
      Object.keys(offer).length !== 5 ||
      !text(offer["id"]) ||
      ids.has(offer["id"]) ||
      !text(offer["risk"]) ||
      typeof offer["highRisk"] !== "boolean" ||
      !record(offer["selector"]) ||
      !record(offer["scope"])
    )
      throw new Error("invalid selector offer");
    validateGrantSelector(
      offer["selector"] as unknown as GrantSelector,
      offer["scope"] as unknown as GrantScope,
    );
    if (
      (offer["scope"]["kind"] === "workspace" &&
        offer["scope"]["workspaceId"] !== value["workspaceId"]) ||
      ((offer["scope"]["kind"] === "all-workspaces" ||
        (offer["selector"]["family"] === "command" && offer["selector"]["mode"] !== "exact")) &&
        !offer["highRisk"])
    )
      throw new Error("invalid offer scope or risk");
    if (offer["selector"]["family"] !== family) throw new Error("invalid offer family");
    ids.add(offer["id"]);
  }
  const defaultOffer = value["offers"].find(
    (offer: unknown) => record(offer) && offer["id"] === value["defaultOfferId"],
  );
  if (
    !record(defaultOffer) ||
    !record(defaultOffer["scope"]) ||
    defaultOffer["scope"]["kind"] !== "workspace"
  )
    throw new Error("invalid default offer");
  return value as unknown as ApprovalOffers;
}

function parseProfileGrants(value: unknown, profileId: string): ProfileGrants {
  if (
    !record(value) ||
    Object.keys(value).length !== (Object.hasOwn(value, "commandApprovalMode") ? 6 : 5) ||
    (Object.hasOwn(value, "commandApprovalMode") &&
      !["always-ask", "auto-approve", "approve-all"].includes(
        String(value["commandApprovalMode"]),
      )) ||
    value["profileId"] !== profileId ||
    !text(value["incarnation"]) ||
    !Number.isSafeInteger(value["epoch"]) ||
    (value["epoch"] as number) < 0 ||
    !Array.isArray(value["grants"]) ||
    !Array.isArray(value["legacySources"])
  )
    throw new Error("invalid profile grants");
  const ids = new Set<string>();
  for (const grant of value["grants"]) {
    if (
      !record(grant) ||
      Object.keys(grant).length !== (grant["status"] === "revoked" ? 12 : 11) ||
      grant["profileId"] !== profileId ||
      !text(grant["id"]) ||
      ids.has(grant["id"]) ||
      grant["schemaVersion"] !== 1 ||
      !Number.isSafeInteger(grant["revision"]) ||
      (grant["revision"] as number) < 1 ||
      !text(grant["createdByConsentId"]) ||
      !text(grant["createdAt"]) ||
      !["manual", "starter", "legacy-migrated"].includes(String(grant["source"])) ||
      (grant["status"] !== "active" && grant["status"] !== "revoked") ||
      (grant["status"] === "revoked" && !text(grant["revokedAt"])) ||
      !record(grant["selector"]) ||
      grant["family"] !== grant["selector"]["family"] ||
      !record(grant["scope"])
    )
      throw new Error("invalid profile grant");
    validateGrantSelector(
      grant["selector"] as unknown as GrantSelector,
      grant["scope"] as unknown as GrantScope,
    );
    ids.add(grant["id"]);
  }
  for (const source of value["legacySources"]) {
    if (
      !record(source) ||
      Object.keys(source).length !== 5 ||
      !text(source["sourceId"]) ||
      !text(source["executable"]) ||
      !text(source["directory"]) ||
      typeof source["requireUserApproval"] !== "boolean" ||
      !["configured", "revoked", "migrated"].includes(String(source["status"]))
    )
      throw new Error("invalid legacy authority");
  }
  return value as unknown as ProfileGrants;
}

function parseGrantDecision(
  value: unknown,
  decision: GrantDecision,
  choice: DisplayedGrantChoice,
): GrantDecisionReceipt {
  const displayed = choice.displayed;
  const offer = displayed.offers.find((item) => item.id === choice.offerId);
  const expectedChoice = {
    deny: "deny",
    "allow-once": "once",
    "always-workspace": "workspace",
    "always-all": "all-workspaces",
  }[decision];
  if (
    !offer ||
    !record(value) ||
    Object.keys(value).length !== 5 ||
    value["approvalId"] !== displayed.approvalId ||
    value["decision"] !== decision ||
    value["offerId"] !== offer.id ||
    value["revision"] !== displayed.revision ||
    !record(value["receipt"])
  )
    throw new Error("invalid consent receipt");
  const receipt = value["receipt"];
  const persistent = decision === "always-workspace" || decision === "always-all";
  if (
    Object.keys(receipt).length !== (persistent ? 5 : 4) ||
    receipt["choice"] !== expectedChoice ||
    receipt["epoch"] !== displayed.epoch + (persistent ? 1 : 0) ||
    !text(receipt["createdAt"]) ||
    !record(receipt["offer"])
  )
    throw new Error("invalid consent epoch");
  const accepted = receipt["offer"];
  if (
    Object.keys(accepted).length !== 15 ||
    accepted["approvalId"] !== displayed.approvalId ||
    accepted["profileId"] !== displayed.profileId ||
    accepted["workspaceId"] !== displayed.workspaceId ||
    accepted["incarnation"] !== displayed.incarnation ||
    accepted["expectedEpoch"] !== displayed.epoch ||
    accepted["riskRevision"] !== displayed.revision ||
    accepted["highRiskConfirmed"] !== offer.highRisk ||
    ![
      "consentId",
      "userOrigin",
      "executionId",
      "configRevision",
      "operationDigest",
      "grantId",
    ].every((key) => text(accepted[key])) ||
    !isDeepStrictEqual(accepted["selector"], offer.selector) ||
    !isDeepStrictEqual(accepted["scope"], offer.scope)
  )
    throw new Error("consent offer identity changed");
  if (persistent) {
    const snapshot = parseProfileGrants(
      {
        profileId: displayed.profileId,
        incarnation: displayed.incarnation,
        epoch: receipt["epoch"],
        grants: [receipt["grant"]],
        legacySources: [],
      },
      displayed.profileId,
    );
    const grant = snapshot.grants[0];
    if (
      !grant ||
      grant.id !== accepted["grantId"] ||
      grant.createdByConsentId !== accepted["consentId"] ||
      grant.revision !== 1 ||
      grant.status !== "active" ||
      !isDeepStrictEqual(grant.selector, offer.selector) ||
      !isDeepStrictEqual(grant.scope, offer.scope)
    )
      throw new Error("consent grant identity changed");
  }
  return value as unknown as GrantDecisionReceipt;
}

export interface RemoteSkillSettings {
  readonly projectIdentity: string;
  readonly profileId: string;
  readonly revision: number;
  readonly global: RemoteSkillSettingsLayer;
  readonly project: RemoteSkillSettingsLayer;
  readonly effective: {
    readonly selectedSkillIds: readonly string[];
    readonly enabledSkillIds: readonly string[];
    readonly disabledSkillIds: readonly string[];
    readonly selectionSource: {
      readonly kind: "cli" | "profile" | "project" | "global";
      readonly profileId?: string;
      readonly revision?: string;
    };
    readonly enablement: Readonly<
      Record<
        string,
        { readonly enabled: boolean; readonly source: "project" | "global" | "default" }
      >
    >;
  };
  readonly availableSkillIds: readonly string[];
}
export interface RemoteSkillSettingsLayer {
  readonly selectedSkillIds?: readonly string[];
  readonly enabled?: Readonly<Record<string, boolean>>;
}
export interface RemoteSkillSettingsMutation {
  readonly status: "updated" | "unchanged" | "conflict";
  readonly revision: number;
  readonly scope: "global" | "project";
}

export interface RemoteWorkspaceSnapshot {
  readonly onboarding?: "first-run" | "profile-deleted";
  readonly savedSidebar:
    | PrivateSavedSidebarRead
    | {
        readonly status: "unavailable";
        readonly reason:
          | "producer-unavailable"
          | "invalid-producer-response"
          | "transport-unavailable";
      };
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
  readonly contextSourceKind?: "follow" | "snapshot" | "none";
  readonly contextFollowSourceId?: string;
  readonly skillsSourceKind?: "follow" | "snapshot" | "none";
  readonly skillsFollowSourceId?: string;
  readonly draftName: string;
  readonly hasUnsavedChanges: boolean;
  readonly nextDestination: PrivateNextDestination | null;
}

export interface RemoteProfilePeer extends Partial<PluginManagementPeer> {
  providerAuth?(request: ProviderAuthRequest): Promise<ProviderAuthResult>;
  followQueue?(
    queue: NonNullable<RuntimeClientSnapshot["queue"]>,
  ): Promise<NonNullable<RuntimeClientSnapshot["queue"]>>;
  mutateQueue?(
    action: "remove" | "resume",
    row: NonNullable<RuntimeClientSnapshot["queue"]>["rows"][number],
  ): Promise<NonNullable<RuntimeClientSnapshot["queue"]>>;
  /** Releases one session's held messages, or every session's when no identity is given. */
  continueQueue?(
    identity?: EventHistoryIdentity,
  ): Promise<NonNullable<RuntimeClientSnapshot["queue"]>>;
  stopAndContinue?(
    identity: EventHistoryIdentity,
    submissionId: string,
    execution: ExecutionIdentity,
  ): Promise<void>;
  getSavedSidebar?(profileId: string): PrivateSavedSidebarRead | undefined;
  refreshSavedSidebar?(
    owner: Readonly<{ runtimeId: string; profileId: string }>,
    signal?: AbortSignal,
  ): Promise<void>;
  subscribeSavedSidebarChanges?(listener: () => void): () => void;
  pageSessionHistory?(
    identity: EventHistoryIdentity,
    profileId: string,
    cursor?: string,
    limit?: number,
    beforeMessageId?: string,
  ): Promise<SessionHistoryPage>;
  pageRecordedAdmissions?(
    identity: EventHistoryIdentity,
    cursor?: string,
  ): Promise<RecordedAdmissionPage>;
  getAdmissionMetadata?(submissionId: string): Promise<ControlObject>;
  pageSessionCatalog?(query: SessionCatalogQuery, cursor?: string): Promise<SessionCatalogPage>;
  getSessionMetadata?(sessionId: string): Promise<SessionMetadata | null>;
  updateSessionMetadata?(
    sessionId: string,
    expectedRevision: string,
    values: SessionMetadataValues,
  ): Promise<SessionMetadataResult>;
  pageRecordedSessions?(cursor?: string): Promise<RemoteRecordedSessionPage>;
  /**
   * Private user-only metadata, at most 64 identities per page. Membership uses the
   * existing identity cursor; admission/completion metadata is current at read,
   * not frozen by that cursor. Missing exact conversation evidence is unavailable.
   * Never reads message bodies or runs providers; callers cannot supply a namespace.
   */
  pageRecordedSummaries?(cursor?: string): Promise<RemoteRecordedSummaryPage>;
  previewRecordedReply?(identity: EventHistoryIdentity): Promise<RecordedReplyPreview>;
  pageRecordedMessages?(
    identity: EventHistoryIdentity,
    selection?: { readonly submissionId: string; readonly cursor?: string },
  ): Promise<RecordedMessagePage>;
  searchRecordedMessages?(query: string, cursor?: string): Promise<RecordedMessageSearchPage>;
  pageFilteredRecordedSessions?(
    filter: SessionFilter,
    cursor?: string,
  ): Promise<RecordedSessionFilterPage>;
  getSessionOriginal?(submissionId: string, effectId: string): Promise<ControlObject>;
  pinSessionOriginal?(
    submissionId: string,
    effectId: string,
    pinned: boolean,
  ): Promise<ControlObject>;
  getSessionOriginalLifetime?(submissionId: string, effectId: string): Promise<ControlObject>;
  getOriginalRetentionSettings?(): Promise<{
    readonly revision: number;
    readonly retentionDays: number;
  }>;
  setOriginalRetentionSettings?(
    expectedRevision: number,
    retentionDays: number,
  ): Promise<ControlObject>;
  getSessionOriginalRange?(
    submissionId: string,
    effectId: string,
    offset: number,
    length: number,
  ): Promise<ControlObject>;
  getSkillSettings?(profileId: string, projectIdentity: string): Promise<RemoteSkillSettings>;
  setSkillSettings?(
    scope: "global" | "project",
    expectedRevision: number,
    patch: RemoteSkillSettingsLayer,
  ): Promise<RemoteSkillSettingsMutation>;
  clearSkillSettings?(
    scope: "global" | "project",
    expectedRevision: number,
    clear: { readonly selectedSkillIds?: true; readonly enabledSkillIds?: readonly string[] },
  ): Promise<RemoteSkillSettingsMutation>;
  pageMcpContexts?(profileId: string, serverId: string, cursor?: string): Promise<McpContextPage>;
  invokeMcpContext?(request: McpContextRequest): Promise<McpContextResult>;
  cancelMcpContext?(reference: McpContextReference): Promise<void>;
  getMcpContextOriginal?(
    reference: McpContextReference,
    offset?: number,
  ): Promise<McpContextOriginal>;
  onMcpContextApproval?(listener: (approval: McpContextApproval) => void): () => void;
  getMcpContextApprovalOffers?(approval: McpContextApproval): Promise<ApprovalOffers>;
  decideMcpContextApproval?(
    approval: McpContextApproval,
    decision: GrantDecision,
    choice?: DisplayedGrantChoice,
  ): Promise<void>;
  listMcpConnections(profileId: string): Promise<readonly McpConnectionStatus[]>;
  connectMcpServer(profileId: string, serverId: string): Promise<readonly McpConnectionStatus[]>;
  disconnectMcpServer(profileId: string, serverId: string): Promise<readonly McpConnectionStatus[]>;
  refreshMcpTools(profileId: string, serverId: string): Promise<readonly McpConnectionStatus[]>;
  getMcpSettings(profileId: string): Promise<EffectiveMcpSettings>;
  setMcpSettings(
    profileId: string,
    scope: McpSettingsScope,
    expectedRevision: number,
    server: McpServerSetting,
  ): Promise<McpSettingsMutation>;
  clearMcpSettings(
    profileId: string,
    scope: McpSettingsScope,
    expectedRevision: number,
    serverId: string,
  ): Promise<McpSettingsMutation>;
  setMcpBearerToken(
    profileId: string,
    serverId: string,
    token: string,
    expectedOrigin: string,
  ): Promise<void>;
  clearMcpCredential(profileId: string, serverId: string): Promise<void>;
  getMcpCredentialStatus(profileId: string, serverId: string): Promise<boolean>;
  /** OAuth sign-in to a remote MCP server: what to open, then the pasted code if the browser cannot call back. */
  beginMcpOAuth(profileId: string, serverId: string): Promise<McpOAuthChallenge>;
  completeMcpOAuth(profileId: string, serverId: string, pasted: string): Promise<McpOAuthView>;
  getMcpOAuthStatus(profileId: string, serverId: string): Promise<McpOAuthView>;
  cancelMcpOAuth(profileId: string, serverId: string): Promise<McpOAuthView>;
  signOutMcpOAuth(profileId: string, serverId: string): Promise<McpOAuthView>;
  /** Values of a stdio server's declared environment variables; the runtime never returns them. */
  setMcpEnvValue(profileId: string, serverId: string, name: string, value: string): Promise<void>;
  clearMcpEnvValue(profileId: string, serverId: string, name: string): Promise<void>;
  getMcpEnvStatus(profileId: string, serverId: string, name: string): Promise<boolean>;
  openWorkspace(): Promise<RemoteWorkspaceSnapshot>;
  /** With `whileIdle` the runtime refuses the switch while a run or shell command is active. */
  selectProfile(
    profileId: string,
    options?: { whileIdle?: boolean },
  ): Promise<RemoteWorkspaceSnapshot>;
  listProfiles(): readonly PrivateRuntimeProfileSummary[];
  profileCommandId(profileId: string): string;
  getNextDestination(profileId: string): PrivateNextDestination | null | undefined;
  getSelectionRevision?(profileId: string): string | undefined;
  loadDraft(profileId: string): Promise<ResolvedProfile>;
  openDraft(profileId: string): Promise<void>;
  resolveDraft(profileId: string): ResolvedProfile;
  getDraftName(profileId: string): string | undefined;
  updateDraftName(profileId: string, displayName: string): Promise<ProfileDraftNameResult>;
  hasUnsavedChanges(profileId: string): boolean;
  setAppearanceTheme(profileId: string, theme: "light" | "dark"): Promise<void>;
  setContextSettings(
    profileId: string,
    patch: {
      readonly updates?: Partial<ContextSettings>;
      readonly clear?: readonly (keyof ContextSettings)[];
    },
  ): Promise<ResolvedProfile>;
  setContextSource(
    profileId: string,
    action: "follow" | "freeze" | "detach",
    sourceProfileId?: string,
  ): Promise<ResolvedProfile>;
  getContextState(profileId: string): Promise<ContextReadback | null>;
  decideContextConsent(target: ContextDecisionTarget, choice: CompactionChoice): Promise<void>;
  /**
   * Compact the profile's conversation before its next request, following `instructions`; the
   * person's explicit ask, so no consent prompt follows. `cancel` withdraws a request not yet used.
   */
  requestCompaction(
    profileId: string,
    request: { readonly instructions?: string; readonly cancel?: boolean },
  ): Promise<boolean>;
  /**
   * One question to the profile's selected model on a thread of its own: nothing is read from or
   * written to the conversation. Resolves once answered, refused or cancelled with `cancelSide`.
   */
  askSide(profileId: string, askId: string, question: string): Promise<SideAnswer>;
  cancelSide(askId: string): Promise<boolean>;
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
  getContextSourceKind?(profileId: string): "follow" | "snapshot" | "none" | undefined;
  getContextFollowSourceId?(profileId: string): string | undefined;
  getSkillsSourceKind?(profileId: string): "follow" | "snapshot" | "none" | undefined;
  getSkillsFollowSourceId?(profileId: string): string | undefined;
  setSkillsSelection?(profileId: string, selectedSkillIds: readonly string[]): Promise<void>;
  clearSkillsSelection?(profileId: string): Promise<void>;
  setSkillsFollowSource?(
    profileId: string,
    sourceProfileId: string,
  ): Promise<ProfileDraftSkillsFollowResult>;
  freezeFollowedSkills?(profileId: string): Promise<ProfileDraftSkillsFreezeResult>;
  detachSkillsSource?(profileId: string): Promise<ProfileDraftSkillsDetachResult>;
  previewInstructions?(profileId: string): Promise<ControlObject>;
  getPluginSettings?(profileId: string): Promise<readonly ProfilePluginSettings[]>;
  setPluginSettings?(
    profileId: string,
    settings: readonly ProfilePluginSettings[],
    expectedGuard: PrivateProfileDraftGuard,
  ): Promise<void>;
  getPluginExecutionOrder?(profileId: string): Promise<{
    readonly order: readonly PluginOrderEntry[];
    readonly conflicts: readonly string[];
  }>;
  setPluginExecutionOrder?(profileId: string, order: readonly PluginOrderEntry[]): Promise<void>;
  /** Replace the model tools the draft offers; each call still asks for consent. */
  setPluginTools?(profileId: string, tools: readonly PluginSelector[]): Promise<void>;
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
  createProfile(displayName: string, starter?: Starter): Promise<ProfileDraftCreateResult>;
  getStarterOffer(profileId: string): Promise<StarterOffer>;
  confirmStarter(offer: StarterOffer): Promise<ProfileGrants>;
  deleteProfile(profileId: string): Promise<RemoteWorkspaceSnapshot>;
  saveDraftAsCopy(sourceProfileId: string, displayName: string): Promise<ProfileDraftCopyResult>;
  /**
   * Copies the served session's history through `messageId` (the last finished reply when absent)
   * into the session `targetProfileId`, which must have no history; see `client.session.fork`.
   */
  forkSession(request: {
    readonly targetProfileId: string;
    readonly excerptChars: number;
    readonly messageId?: string;
    /** The library title of the new session. */
    readonly title?: string;
  }): Promise<SessionForkResult>;
  /** Where every forked session came from. */
  listSessionForks(): Promise<readonly SessionForkLink[]>;
  /**
   * Lists, adds (an absolute path) or removes the extra directories of the workspace, which every
   * session there shares; see `client.workspace.directories`. A refusal comes back as `ok: false`
   * with its reason; `warnings` names the broad roots among the directories.
   */
  workspaceDirectories(
    action: "list" | "add" | "remove",
    path?: string,
  ): Promise<
    | {
        readonly ok: true;
        readonly directories: readonly string[];
        readonly warnings: readonly { readonly path: string; readonly reason: string }[];
      }
    | { readonly ok: false; readonly reason: string }
  >;
  /** One model request that turns `material` into a handoff summary under `instructions`; see `client.handoff.summarize`. */
  summarizeHandoff(
    profileId: string,
    askId: string,
    request: { instructions: string; material: string; role: string },
  ): Promise<SideAnswer>;
  /** Records the session `targetProfileId` as a handoff from the active one. */
  linkHandoff(request: { targetProfileId: string; excerpt: string }): Promise<void>;
  getApprovalOffers(approval: PrivateRuntimeApproval): Promise<ApprovalOffers>;
  getCommandApprovalOffers(target: PrivateRuntimeCommandApprovalTarget): Promise<ApprovalOffers>;
  getMcpApprovalOffers(approval: McpApproval): Promise<ApprovalOffers>;
  decideMcpApproval(
    approval: McpApproval,
    decision: GrantDecision,
    choice?: DisplayedGrantChoice,
  ): Promise<void>;
  onPluginApproval(listener: (approval: PluginApproval) => void): () => void;
  getPluginApprovalOffers(approval: PluginApproval): Promise<ApprovalOffers>;
  decidePluginApproval(
    approval: PluginApproval,
    decision: GrantDecision,
    choice?: DisplayedGrantChoice,
  ): Promise<void>;
  /**
   * Keeps some hunks of the waiting edit (and the text a person typed for some); the digest it
   * returns must travel with the allow-once decision, which then writes exactly that selection.
   */
  reviewApproval(
    approval: PrivateRuntimeApproval,
    selection: {
      readonly accepted: readonly number[];
      readonly edits: readonly { readonly hunk: number; readonly text: string }[];
    },
  ): Promise<{ readonly digest: string; readonly review: string }>;
  decideApproval(
    approval: PrivateRuntimeApproval,
    decision: GrantDecision,
    choice?: DisplayedGrantChoice,
    selectionDigest?: string,
  ): Promise<void>;
  decideCommandApproval(
    target: PrivateRuntimeCommandApprovalTarget,
    decision: GrantDecision,
    choice?: DisplayedGrantChoice,
  ): Promise<void>;
  /** Allows the exact waiting command, and the same command again, for the rest of the session. */
  allowCommandForSession(target: PrivateRuntimeCommandApprovalTarget): Promise<void>;
  listProfileGrants(profileId: string): Promise<ProfileGrants>;
  revokeProfileGrant(displayed: ProfileGrants, grant: GrantRecord): Promise<ProfileGrants>;
  migrateLegacyCommandGrant(
    displayed: ProfileGrants,
    sourceId: string,
    selector: Extract<GrantSelector, { family: "command" }>,
    scope: GrantScope,
    highRiskConfirmed: boolean,
  ): Promise<ProfileGrants>;
  setCommandApprovalMode(mode: CommandApprovalMode): Promise<RuntimeCommandSettingsSummary>;
  revokeCommandGrant(grantId: string): Promise<RuntimeCommandSettingsSummary>;
  getCommandState(): Promise<PrivateRuntimeCommandState>;
  getSessionUsage(profileId: string, submissionId: string): Promise<UsageReadback>;
  getSavedSessionRequests?(profileId: string): Promise<SavedSessionRequests>;
  pageSavedSessionRequests?(
    identity: EventHistoryIdentity,
    cursor?: string,
  ): Promise<SavedSessionRequestPage>;
  getSessionContributors(profileId: string, submissionId: string): Promise<ContributorReadback>;
  stopSession(
    identity: EventHistoryIdentity,
    submissionId: string,
    execution: ExecutionIdentity,
  ): Promise<void>;
}

/** Identity membership is cursor-stable; summary metadata is current at each read. */
export interface RemoteRecordedSummaryPage {
  readonly summaries: readonly {
    readonly identity: EventHistoryIdentity;
    readonly submissionId: string;
    readonly admissionSequence: string;
    readonly completion: "completed" | "incomplete" | "unavailable";
  }[];
  readonly nextCursor: string | null;
  readonly truncated: boolean;
  readonly metadataTiming: "current-records";
}

export interface RemoteRecordedSessionPage {
  readonly sessions: readonly EventHistoryIdentity[];
  readonly nextCursor: string | null;
  readonly truncated: boolean;
}

export interface RemoteProfilePeerWithTransfer extends RemoteProfilePeerWithProviderBindings {
  openProfileEditor(
    profileId: string,
    expectedGuard?: PrivateProfileDraftGuard,
  ): Promise<GuardedReply<ControlObject> | { readonly status: "stale" }>;
  setSidebarLayout(
    profileId: string,
    guard: PrivateProfileDraftGuard,
    sidebar: SidebarLayoutV1 | null,
  ): Promise<GuardedReply<ControlObject> | { readonly status: "stale" }>;
  saveProfileEditor(
    profileId: string,
    guard: PrivateProfileDraftGuard,
  ): Promise<GuardedReply<ControlObject> | { readonly status: "stale" }>;
  discardProfileEditor(
    profileId: string,
    guard: PrivateProfileDraftGuard,
  ): Promise<GuardedReply<ControlObject> | { readonly status: "stale" }>;
  getProfileEditorState(profileId: string): PrivateProfileEditorState | undefined;
  exportProfile(profileId: string): Promise<ProfileTransferPreview>;
  previewProfileImport(
    document: PortableCoreProfile,
    servers?: readonly McpServerSetting[],
  ): Promise<ProfileTransferPreview>;
  importProfile(
    document: PortableCoreProfile,
    displayName: string,
    servers?: readonly McpServerSetting[],
  ): Promise<{
    readonly profile: ProfileDefinition;
    readonly warnings: readonly ProfileTransferWarning[];
  }>;
}

export type RemoteReportedModelCatalogue = {
  readonly credentialReference: string;
  readonly modelReference: string;
} & (
  | {
      readonly status: "reported";
      readonly modelIds: readonly string[];
      readonly capabilities: "unknown";
    }
  | { readonly status: "unavailable" }
);

export interface RemoteProfilePeerWithProviderBindings extends RemoteProfilePeer {
  listReportedModels?(
    credentialReference: string,
    modelReference: string,
  ): Promise<RemoteReportedModelCatalogue>;
  listProviderBindings(): Promise<readonly PrivateRuntimeProviderBindingSummary[]>;
  selectProviderBinding(
    profileId: string,
    credentialReference: string,
    modelReference: string,
    controls?: ModelControls,
  ): Promise<ResolvedProfile>;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The runtime answered with a JSON-RPC error, so the request's outcome is not a lost reply. */
export class PrivateRuntimeRpcError extends Error {
  readonly code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

export function privateRuntimeQueue(value: unknown): NonNullable<RuntimeClientSnapshot["queue"]> {
  if (
    !record(value) ||
    !text(value["epoch"]) ||
    typeof value["cursor"] !== "string" ||
    !/^(0|[1-9]\d*)$/u.test(value["cursor"]) ||
    value["providerCapacity"] !== 1 ||
    !Array.isArray(value["pausedSessions"]) ||
    value["pausedSessions"].some((identity: unknown) => {
      return (
        !record(identity) ||
        !["runtimeId", "historyId", "sessionId"].every((key) => text(identity[key]))
      );
    }) ||
    !["fifo", "single-controller"].includes(String(value["mode"])) ||
    (value["controller"] !== null && !text(value["controller"])) ||
    !Array.isArray(value["rows"]) ||
    !Array.isArray(value["approvals"]) ||
    !Array.isArray(value["waitingApprovals"]) ||
    (value["children"] !== undefined &&
      (!Array.isArray(value["children"]) || !value["children"].every(isChildWorkStatus))) ||
    value["rows"].some((row: unknown) => {
      if (!record(row) || !record(row["scope"]) || !record(row["scope"]["identity"])) return true;
      const identity = row["scope"]["identity"];
      return (
        !["runtimeId", "historyId", "sessionId"].every((key) => text(identity[key])) ||
        !text(row["scope"]["clientId"]) ||
        !text(row["scope"]["submissionId"]) ||
        !text(row["version"]) ||
        !text(row["profileId"]) ||
        typeof row["text"] !== "string" ||
        row["text"].length > 200 ||
        typeof row["admissionSequence"] !== "string" ||
        !/^[1-9]\d*$/u.test(row["admissionSequence"]) ||
        !["queued", "running", "suspended", "removed", "completed", "failed", "cancelled"].includes(
          String(row["state"]),
        )
      );
    })
  )
    throw new Error("private runtime returned an invalid queue");
  return value as unknown as NonNullable<RuntimeClientSnapshot["queue"]>;
}

function privateOmissions(value: unknown): readonly "appearance.sidebar"[] {
  if (
    !Array.isArray(value) ||
    value.length > 1 ||
    value.some((item) => item !== "appearance.sidebar")
  )
    throw new Error("invalid private profile omissions");
  return value as "appearance.sidebar"[];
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
  if (!Array.isArray(value)) throw new Error("private runtime returned an invalid profile list");
  return Object.freeze(value.map(profileSummary));
}

function providerBindingSummaries(value: unknown): readonly PrivateRuntimeProviderBindingSummary[] {
  if (!Array.isArray(value) || value.length > 128)
    throw new Error("private runtime returned an invalid provider binding list");
  return Object.freeze(
    value.map((candidate) => {
      if (
        !record(candidate) ||
        Object.keys(candidate).some(
          (key) =>
            ![
              "label",
              "credentialReference",
              "modelReference",
              "contextLimits",
              "family",
              "model",
              "subscriptionUsage",
            ].includes(key),
        ) ||
        (candidate["family"] !== undefined && !text(candidate["family"])) ||
        (candidate["model"] !== undefined && !text(candidate["model"])) ||
        (candidate["subscriptionUsage"] !== undefined &&
          !parseSubscriptionUsage(candidate["subscriptionUsage"])) ||
        !text(candidate["label"]) ||
        !text(candidate["credentialReference"]) ||
        !text(candidate["modelReference"])
      ) {
        throw new Error("private runtime returned an invalid provider binding");
      }
      const subscriptionUsage = parseSubscriptionUsage(candidate["subscriptionUsage"]);
      return Object.freeze({
        label: candidate["label"],
        credentialReference: candidate["credentialReference"],
        modelReference: candidate["modelReference"],
        contextLimits: modelContextLimits(candidate["contextLimits"]),
        ...(typeof candidate["family"] === "string" ? { family: candidate["family"] } : {}),
        ...(typeof candidate["model"] === "string" ? { model: candidate["model"] } : {}),
        ...(subscriptionUsage ? { subscriptionUsage } : {}),
      });
    }),
  );
}

function transcriptEntries(value: unknown): RuntimeClientSnapshot["transcript"] {
  // The runtime sends up to 32 saved plugin publications plus a 32-entry conversation window.
  if (!Array.isArray(value) || value.length > 64)
    throw new Error("private runtime returned an invalid transcript");
  return Object.freeze(
    value.map((entry) => {
      if (
        !record(entry) ||
        !text(entry["id"]) ||
        (entry["kind"] !== "assistant" &&
          entry["kind"] !== "user" &&
          entry["kind"] !== "tool" &&
          entry["kind"] !== "system") ||
        !text(entry["title"]) ||
        typeof entry["content"] !== "string"
      ) {
        throw new Error("private runtime returned an invalid transcript entry");
      }
      const status = entry["status"];
      if (
        status !== "completed" &&
        status !== "failed" &&
        status !== "cancelled" &&
        status !== "unknown" &&
        status !== "running"
      )
        throw new Error("private runtime returned an invalid transcript status");
      const tool = entry["tool"];
      const input = entry["input"];
      const exitCode = entry["exitCode"];
      const durationMs = entry["durationMs"];
      if (
        (status === "running" && entry["kind"] !== "tool") ||
        (tool !== undefined && (!text(tool) || entry["kind"] !== "tool")) ||
        (input !== undefined && (typeof input !== "string" || entry["kind"] !== "tool")) ||
        (exitCode !== undefined && (!Number.isSafeInteger(exitCode) || entry["kind"] !== "tool")) ||
        (durationMs !== undefined &&
          (!Number.isSafeInteger(durationMs) ||
            (durationMs as number) < 0 ||
            entry["kind"] !== "tool"))
      )
        throw new Error("private runtime returned invalid transcript tool details");
      const replaced = entry["replaced"];
      if (
        replaced !== undefined &&
        (entry["kind"] !== "system" || !Number.isSafeInteger(replaced) || (replaced as number) < 0)
      )
        throw new Error("private runtime returned an invalid compaction marker");
      const original = entry["original"];
      if (
        original !== undefined &&
        (!record(original) || !text(original["submissionId"]) || !text(original["effectId"]))
      )
        throw new Error("private runtime returned an invalid original reference");
      const canonicalMessage = entry["canonicalMessage"];
      if (canonicalMessage !== undefined && canonicalMessage !== true)
        throw new Error("private runtime returned invalid canonical message metadata");
      if (entry["kind"] === "user") {
        if (status !== "completed")
          throw new Error("private runtime returned an invalid transcript status");
        return {
          id: entry["id"],
          kind: "user" as const,
          status: "completed" as const,
          title: entry["title"],
          content: entry["content"],
          ...(canonicalMessage === true ? { canonicalMessage: true as const } : {}),
        };
      }
      return {
        id: entry["id"],
        kind: entry["kind"] as "assistant" | "tool" | "system",
        status: status as "completed" | "failed" | "cancelled" | "unknown" | "running",
        title: entry["title"],
        content: entry["content"],
        ...(replaced === undefined ? {} : { replaced: replaced as number }),
        ...(canonicalMessage === true ? { canonicalMessage: true as const } : {}),
        ...(tool === undefined ? {} : { tool: tool as string }),
        ...(input === undefined ? {} : { input: input as string }),
        ...(exitCode === undefined ? {} : { exitCode: exitCode as number }),
        ...(durationMs === undefined ? {} : { durationMs: durationMs as number }),
        ...(record(original)
          ? {
              original: {
                submissionId: original["submissionId"] as string,
                effectId: original["effectId"] as string,
              },
            }
          : {}),
      };
    }),
  );
}

/** Indices of the hunks a redaction changed: at most one per hunk, each in range. */
function maskedShape(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length <= 4096 &&
    value.every((index) => Number.isSafeInteger(index) && index >= 0 && index < 4096)
  );
}

function approvalPreviewShape(value: unknown): boolean {
  if (!record(value)) return false;
  const masked = Object.hasOwn(value, "masked");
  return (
    Object.keys(value).length === (masked ? 5 : 4) &&
    (!masked || maskedShape(value["masked"])) &&
    typeof value["patch"] === "string" &&
    value["patch"].length <= 1_048_576 &&
    Number.isSafeInteger(value["added"]) &&
    Number.isSafeInteger(value["removed"]) &&
    typeof value["truncated"] === "boolean"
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
  const extra = record(value) && Object.hasOwn(value, "preview") ? 1 : 0;
  if (
    !record(value) ||
    !(
      (Object.keys(value).length === legacyKeys.length + extra &&
        legacyKeys.every((key) => Object.hasOwn(value, key))) ||
      (Object.keys(value).length === currentKeys.length + extra &&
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
      (value["operation"] !== "read" &&
        value["operation"] !== "edit" &&
        value["operation"] !== "create" &&
        value["operation"] !== "replace") ||
      !record(principal) ||
      Object.keys(principal).length !== 3 ||
      principal["kind"] !== "model" ||
      (principal["provider"] !== "responses" &&
        principal["provider"] !== "messages" &&
        principal["provider"] !== "generate-content" &&
        principal["provider"] !== "chat-completions" &&
        principal["provider"] !== "bedrock-converse") ||
      !text(principal["model"])
    ) {
      throw new Error("private runtime returned an invalid approval operation or principal");
    }
  }
  if (extra === 1 && !approvalPreviewShape(value["preview"])) {
    throw new Error("private runtime returned an invalid approval preview");
  }
  return value as unknown as PrivateRuntimeApproval;
}

export function privateRuntimeCommandApproval(
  value: unknown,
): PrivateRuntimeCommandApproval | undefined {
  if (value === undefined) return undefined;
  if (
    !record(value) ||
    Object.keys(value).length !== 9 ||
    ![
      "approvalId",
      "callId",
      "execution",
      "mode",
      "reason",
      "action",
      "bindings",
      "rationale",
      "grantId",
    ].every((key) => Object.hasOwn(value, key))
  ) {
    throw new Error("private runtime returned an invalid pending command approval");
  }
  const execution = value["execution"];
  const bindings = value["bindings"];
  const action = value["action"];
  let actionBytes = 0;
  try {
    actionBytes = Buffer.byteLength(JSON.stringify(action) ?? "", "utf8");
  } catch {
    throw new Error("private runtime returned an invalid command action projection");
  }
  if (
    !text(value["approvalId"]) ||
    !text(value["callId"]) ||
    !text(value["grantId"]) ||
    (value["mode"] !== "always-ask" &&
      value["mode"] !== "auto-approve" &&
      value["mode"] !== "approve-all") ||
    !text(value["reason"]) ||
    !record(action) ||
    actionBytes > 48 * 1024 ||
    typeof value["rationale"] !== "string" ||
    Buffer.byteLength(value["rationale"], "utf8") > 16 * 1024 ||
    !record(bindings) ||
    Object.keys(bindings).length !== 4 ||
    !["action", "context", "policy", "decision"].every((key) => text(bindings[key])) ||
    !record(execution) ||
    Object.keys(execution).length !== 4 ||
    !text(execution["profileId"]) ||
    !text(execution["runId"]) ||
    !text(execution["generation"]) ||
    !text(execution["configRevision"])
  ) {
    throw new Error("private runtime returned an invalid pending command approval");
  }
  return value as unknown as PrivateRuntimeCommandApproval;
}

export function privateRuntimeCommandSettings(value: unknown): RuntimeCommandSettingsSummary {
  if (
    !record(value) ||
    (Object.keys(value).length !== 2 && Object.keys(value).length !== 3) ||
    !Object.hasOwn(value, "mode") ||
    !Object.hasOwn(value, "grants")
  ) {
    throw new Error("private runtime returned invalid command settings");
  }
  if (
    value["mode"] !== "always-ask" &&
    value["mode"] !== "auto-approve" &&
    value["mode"] !== "approve-all"
  ) {
    throw new Error("private runtime returned invalid command approval mode");
  }
  const reviewer = value["reviewer"];
  let normalizedReviewer: RuntimeCommandSettingsSummary["reviewer"];
  if (reviewer !== undefined) {
    if (
      !record(reviewer) ||
      Object.keys(reviewer).length !== 2 ||
      !["anthropic-messages", "google-generate-content", "openai-responses"].includes(
        String(reviewer["provider"]),
      ) ||
      !text(reviewer["model"])
    ) {
      throw new Error("private runtime returned invalid command reviewer selection");
    }
    normalizedReviewer = {
      provider: reviewer["provider"] as NonNullable<
        RuntimeCommandSettingsSummary["reviewer"]
      >["provider"],
      model: reviewer["model"],
    };
  }
  const grants = value["grants"];
  if (!Array.isArray(grants) || grants.length > 128) {
    throw new Error("private runtime returned invalid command grant list");
  }
  const normalizedGrants = grants.map((grant) => {
    if (
      !record(grant) ||
      Object.keys(grant).length !== 5 ||
      !text(grant["id"]) ||
      !text(grant["executable"]) ||
      !text(grant["directory"]) ||
      typeof grant["requireUserApproval"] !== "boolean" ||
      typeof grant["revoked"] !== "boolean"
    ) {
      throw new Error("private runtime returned an invalid command grant");
    }
    return Object.freeze({
      id: grant["id"],
      executable: grant["executable"],
      directory: grant["directory"],
      requireUserApproval: grant["requireUserApproval"],
      revoked: grant["revoked"],
    });
  });
  return Object.freeze({
    mode: value["mode"],
    ...(normalizedReviewer === undefined ? {} : { reviewer: Object.freeze(normalizedReviewer) }),
    grants: Object.freeze(normalizedGrants),
  });
}

export function privateRuntimeCommandState(value: unknown): PrivateRuntimeCommandState {
  if (
    !record(value) ||
    Object.keys(value).length < 1 ||
    Object.keys(value).length > 3 ||
    !Object.hasOwn(value, "settings") ||
    Object.keys(value).some(
      (key) => !["settings", "pendingApproval", "activeStop"].includes(key),
    ) ||
    (Object.hasOwn(value, "pendingApproval") && value["pendingApproval"] === null) ||
    (Object.hasOwn(value, "activeStop") && value["activeStop"] === undefined)
  ) {
    throw new Error("private runtime returned invalid command state");
  }
  const settings = privateRuntimeCommandSettings(value["settings"]);
  const pendingApproval = privateRuntimeCommandApproval(value["pendingApproval"]);
  const activeStop =
    value["activeStop"] === null || value["activeStop"] === undefined
      ? undefined
      : privateRuntimeActiveStop(value["activeStop"]);
  return Object.freeze({
    settings,
    ...(pendingApproval === undefined ? {} : { pendingApproval }),
    ...(activeStop === undefined ? {} : { activeStop }),
  });
}

function commandResultOutput(value: unknown): RuntimeCommandResultProjection["stdout"] | undefined {
  if (value === undefined) return undefined;
  if (
    !record(value) ||
    Object.keys(value).length !== 4 ||
    typeof value["text"] !== "string" ||
    Buffer.byteLength(value["text"], "utf8") > 384 ||
    typeof value["redacted"] !== "boolean" ||
    typeof value["transformed"] !== "boolean" ||
    typeof value["truncated"] !== "boolean"
  ) {
    throw new Error("private runtime returned an invalid command output preview");
  }
  return Object.freeze({
    text: value["text"],
    redacted: value["redacted"],
    transformed: value["transformed"],
    truncated: value["truncated"],
  });
}

function commandResultCleanup(value: unknown): RuntimeCommandResultProjection["cleanup"] {
  if (!record(value)) throw new Error("private runtime returned invalid command cleanup");
  const signalSent = value["signalSent"];
  if (
    signalSent !== undefined &&
    signalSent !== null &&
    signalSent !== "SIGTERM" &&
    signalSent !== "SIGKILL"
  ) {
    throw new Error("private runtime returned invalid command cleanup signal");
  }
  if (value["status"] === "not_started" && value["scope"] === "none") {
    if (Object.keys(value).length === 2)
      return Object.freeze({ status: "not_started", scope: "none" });
    if (
      Object.keys(value).length === 6 &&
      value["groupEmpty"] === null &&
      value["stdioClosed"] === true &&
      value["detachedDescendants"] === "not_certified" &&
      signalSent === null
    ) {
      return value as unknown as NonNullable<RuntimeCommandResultProjection["cleanup"]>;
    }
  }
  if (
    Object.keys(value).length === 6 &&
    value["scope"] === "posix-process-group-only" &&
    value["detachedDescendants"] === "not_certified" &&
    (value["status"] === "complete" ||
      value["status"] === "incomplete" ||
      value["status"] === "unknown") &&
    typeof value["stdioClosed"] === "boolean" &&
    ((value["status"] === "complete" && value["groupEmpty"] === true) ||
      (value["status"] === "incomplete" && typeof value["groupEmpty"] === "boolean") ||
      (value["status"] === "unknown" && value["groupEmpty"] === null))
  ) {
    return value as unknown as NonNullable<RuntimeCommandResultProjection["cleanup"]>;
  }
  throw new Error("private runtime returned invalid command cleanup");
}

export function privateRuntimeCommandResult(value: unknown): RuntimeCommandResultProjection {
  const required = ["identity", "submissionId", "callId", "execution", "status", "action"];
  const optional = ["reason", "stdout", "stderr", "exitCode", "signal", "cleanup", "decision"];
  if (
    !record(value) ||
    !required.every((key) => Object.hasOwn(value, key)) ||
    Object.keys(value).length < required.length ||
    Object.keys(value).length > required.length + optional.length ||
    Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key)) ||
    (value["status"] !== "completed" &&
      value["status"] !== "failed" &&
      value["status"] !== "denied" &&
      value["status"] !== "reconcile")
  ) {
    throw new Error("private runtime returned an invalid command result");
  }
  const identity = value["identity"];
  const execution = value["execution"];
  const action = value["action"];
  if (
    !record(identity) ||
    Object.keys(identity).length !== 3 ||
    !stopIdentifier(identity["runtimeId"]) ||
    !stopIdentifier(identity["historyId"]) ||
    !stopIdentifier(identity["sessionId"]) ||
    !record(execution) ||
    Object.keys(execution).length !== 4 ||
    !stopIdentifier(execution["profileId"]) ||
    !stopIdentifier(execution["runId"]) ||
    !stopIdentifier(execution["generation"]) ||
    !stopIdentifier(execution["configRevision"]) ||
    !stopIdentifier(value["submissionId"]) ||
    !stopIdentifier(value["callId"]) ||
    !record(action) ||
    Object.keys(action).length !== 6 ||
    !text(action["executable"]) ||
    !text(action["cwd"]) ||
    typeof action["redacted"] !== "boolean" ||
    typeof action["truncated"] !== "boolean" ||
    !Array.isArray(action["argv"]) ||
    action["argv"].length > 256 ||
    !action["argv"].every((argument) => typeof argument === "string") ||
    !Array.isArray(action["environment"]) ||
    action["environment"].length > 128 ||
    !action["environment"].every(
      (entry) =>
        record(entry) &&
        Object.keys(entry).length === 2 &&
        text(entry["key"]) &&
        typeof entry["value"] === "string" &&
        Buffer.byteLength(entry["value"], "utf8") <= 8 * 1024,
    ) ||
    Buffer.byteLength(JSON.stringify(action) ?? "", "utf8") > 48 * 1024
  ) {
    throw new Error("private runtime returned an invalid command result target");
  }
  const stdout = commandResultOutput(value["stdout"]);
  const stderr = commandResultOutput(value["stderr"]);
  const cleanup =
    value["cleanup"] === undefined ? undefined : commandResultCleanup(value["cleanup"]);
  const exitCode = value["exitCode"];
  const signal = value["signal"];
  if (
    (exitCode !== undefined &&
      exitCode !== null &&
      (typeof exitCode !== "number" || !Number.isSafeInteger(exitCode))) ||
    (signal !== undefined && signal !== null && !stopIdentifier(signal))
  ) {
    throw new Error("private runtime returned invalid command result status fields");
  }
  const reason = value["reason"];
  if (
    reason !== undefined &&
    reason !== "policy" &&
    reason !== "revoked" &&
    reason !== "spawn-error" &&
    reason !== "runner-rejected" &&
    reason !== "result-unavailable" &&
    reason !== "prior-effect" &&
    reason !== "outcome-unknown"
  ) {
    throw new Error("private runtime returned an invalid command result reason");
  }
  const decision = value["decision"];
  let normalizedDecision: RuntimeCommandResultProjection["decision"];
  if (decision !== undefined) {
    if (
      !record(decision) ||
      (decision["mode"] !== "always-ask" &&
        decision["mode"] !== "auto-approve" &&
        decision["mode"] !== "approve-all") ||
      (decision["source"] !== "mode" &&
        decision["source"] !== "user" &&
        decision["source"] !== "review")
    ) {
      throw new Error("private runtime returned an invalid command decision");
    }
    const bindingKeys = ["binding", "actionBinding", "contextBinding", "policyBinding"];
    if (
      Object.keys(decision).some(
        (key) => !["mode", "source", ...bindingKeys, "reviewer"].includes(key),
      ) ||
      (Object.keys(decision).length !== 2 &&
        Object.keys(decision).length !== 6 &&
        Object.keys(decision).length !== 7) ||
      (Object.keys(decision).length >= 6 &&
        !bindingKeys.every((key) => stopIdentifier(decision[key])))
    ) {
      throw new Error("private runtime returned invalid command decision bindings");
    }
    const reviewer = decision["reviewer"];
    if (
      reviewer !== undefined &&
      (!record(reviewer) ||
        Object.keys(reviewer).length !== 3 ||
        !text(reviewer["provider"]) ||
        !text(reviewer["model"]) ||
        (reviewer["decision"] !== "allow" && reviewer["decision"] !== "deny"))
    ) {
      throw new Error("private runtime returned an invalid command reviewer receipt");
    }
    normalizedDecision = decision as RuntimeCommandResultProjection["decision"];
  }
  if (
    (value["status"] === "completed" &&
      (stdout === undefined ||
        stderr === undefined ||
        exitCode === undefined ||
        signal === undefined ||
        cleanup === undefined ||
        decision === undefined)) ||
    (value["status"] === "failed" && reason !== "spawn-error" && reason !== "runner-rejected") ||
    (value["status"] === "denied" && reason !== "policy" && reason !== "revoked") ||
    (value["status"] === "reconcile" && reason === undefined)
  ) {
    throw new Error("private runtime returned inconsistent command result fields");
  }
  return Object.freeze({
    identity: Object.freeze({
      runtimeId: identity["runtimeId"],
      historyId: identity["historyId"],
      sessionId: identity["sessionId"],
    }),
    submissionId: value["submissionId"],
    callId: value["callId"],
    execution: Object.freeze({
      profileId: execution["profileId"],
      runId: execution["runId"],
      generation: execution["generation"],
      configRevision: execution["configRevision"],
    }),
    status: value["status"],
    action: Object.freeze(action),
    ...(reason === undefined ? {} : { reason }),
    ...(stdout === undefined ? {} : { stdout }),
    ...(stderr === undefined ? {} : { stderr }),
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(signal === undefined ? {} : { signal }),
    ...(cleanup === undefined ? {} : { cleanup }),
    ...(normalizedDecision === undefined ? {} : { decision: normalizedDecision }),
  });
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
  if (Object.hasOwn(sections, "skills")) {
    const skills = sections["skills"];
    if (!record(skills) || !record(skills["values"]) || !record(skills["provenance"]))
      throw new Error("private runtime returned an invalid Skills profile section");
    if (Object.hasOwn(skills["values"], "selectedSkillIds"))
      skillIds(skills["values"]["selectedSkillIds"]);
  }
  if (Object.hasOwn(sections, "context")) {
    const context = sections["context"];
    if (!record(context) || !record(context["values"]) || !record(context["provenance"]))
      throw new Error("private runtime returned an invalid Context profile section");
    contextSettings(context["values"] as ControlObject);
  }
  if (
    !Array.isArray(value["warnings"]) ||
    (value["draftError"] !== undefined && typeof value["draftError"] !== "string")
  ) {
    throw new Error("private runtime returned invalid profile diagnostics");
  }
  return value as unknown as ResolvedProfile;
}

function importedDefinition(value: unknown): ProfileDefinition {
  const profile = resultObject(value);
  if (
    Object.keys(profile).length !== 4 ||
    !stopIdentifier(profile["id"]) ||
    !stopIdentifier(profile["displayName"]) ||
    !stopIdentifier(profile["revision"])
  )
    throw new Error("invalid imported profile identity");
  const sections = resultObject(profile["sections"]);
  const names = [
    "appearance",
    "instructions",
    "skills",
    "context",
    "authReferences",
    "permissionRequests",
    "pluginConfiguration",
  ];
  if (Object.keys(sections).length !== names.length)
    throw new Error("invalid imported profile sections");
  const values: Record<string, unknown> = {};
  for (const name of names) {
    const section = resultObject(sections[name]);
    const source = resultObject(section["source"]);
    const snapshot = resultObject(source["section"]);
    const portable = ["appearance", "instructions", "skills", "context"].includes(name);
    if (
      Object.keys(section).length !== (portable ? 2 : 1) ||
      Object.keys(source).length !== 2 ||
      source["kind"] !== "snapshot" ||
      Object.keys(snapshot).length !== 2 ||
      Object.keys(resultObject(snapshot["provenance"])).length !== 0 ||
      Object.keys(resultObject(snapshot["values"])).length !== 0
    )
      throw new Error("invalid imported profile snapshot");
    values[name] = portable ? resultObject(section["local"]) : {};
  }
  const document = parsePortableCoreProfile({
    format: "sypi-core-profile",
    version: 1,
    appearance: values["appearance"],
    instructions: values["instructions"],
    skills: values["skills"],
    context: values["context"],
  });
  if (document.skills.selectedSkillIds?.length !== 0)
    throw new Error("invalid imported Skill bindings");
  return {
    id: profile["id"],
    displayName: profile["displayName"],
    revision: profile["revision"],
    sections: importedCoreProfileSections(document),
  };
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

function mcpObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const input = resultObject(value);
  if (Object.keys(input).length !== keys.length || keys.some((key) => !Object.hasOwn(input, key)))
    throw new Error("private runtime returned invalid MCP settings");
  return input;
}
function mcpString(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 4096 && !value.includes("\0")
  );
}
function mcpRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function mcpMutation(value: unknown): McpSettingsMutation {
  const input = mcpObject(value, ["status", "revision"]);
  const status = input["status"];
  const revision = input["revision"];
  if (
    (status !== "updated" && status !== "unchanged" && status !== "conflict") ||
    !mcpRevision(revision)
  )
    throw new Error("private runtime returned an invalid MCP mutation");
  return Object.freeze({ status, revision });
}
function mcpServer(value: unknown): McpServerSetting {
  const rawSetting = resultObject(value);
  const input = mcpObject(value, [
    "id",
    "name",
    "enabled",
    "transport",
    ...(Object.hasOwn(rawSetting, "promptCommands") ? ["promptCommands"] : []),
    ...(Object.hasOwn(rawSetting, "discovery") ? ["discovery"] : []),
  ]);
  const discovery = Object.hasOwn(input, "discovery")
    ? parseMcpDiscoverySetting(input["discovery"])
    : undefined;
  let promptCommands: Readonly<Record<string, string>> | undefined;
  if (Object.hasOwn(input, "promptCommands")) {
    const commands = resultObject(input["promptCommands"]);
    if (
      Object.keys(commands).length > 32 ||
      Object.entries(commands).some(
        ([command, prompt]) => !/^[a-z][a-z0-9_-]{0,63}$/u.test(command) || !mcpString(prompt),
      )
    )
      throw new Error("private runtime returned invalid MCP prompt commands");
    promptCommands = Object.freeze({ ...commands }) as Readonly<Record<string, string>>;
  }
  const id = input["id"];
  const name = input["name"];
  const enabled = input["enabled"];
  if (
    typeof id !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id) ||
    !mcpString(name) ||
    typeof enabled !== "boolean"
  )
    throw new Error("private runtime returned an invalid MCP server");
  const raw = resultObject(input["transport"]);
  const protocolVersion = raw["protocolVersion"];
  if (protocolVersion !== undefined && !isMcpServerProtocolVersion(protocolVersion))
    throw new Error("private runtime returned an unsupported MCP revision");
  if (raw["kind"] === "stdio") {
    const transport = mcpObject(raw, [
      "kind",
      "command",
      "argv",
      ...(raw["env"] === undefined ? [] : ["env"]),
      ...(protocolVersion === undefined ? [] : ["protocolVersion"]),
    ]);
    const command = transport["command"];
    const argv = transport["argv"];
    const env = transport["env"];
    if (
      !mcpString(command) ||
      !isAbsolute(command) ||
      !Array.isArray(argv) ||
      argv.length > 128 ||
      argv.some((arg: unknown) => arg !== "" && !mcpString(arg)) ||
      (env !== undefined &&
        (!Array.isArray(env) ||
          env.length > 64 ||
          env.some(
            (each: unknown) =>
              typeof each !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(each),
          )))
    )
      throw new Error("private runtime returned an invalid MCP command");
    return Object.freeze({
      id,
      name,
      enabled,
      ...(promptCommands === undefined ? {} : { promptCommands }),
      ...(discovery === undefined ? {} : { discovery }),
      transport: Object.freeze({
        kind: "stdio",
        command,
        argv: Object.freeze(argv as string[]),
        ...(env === undefined ? {} : { env: Object.freeze(env as string[]) }),
        ...(protocolVersion === undefined ? {} : { protocolVersion }),
      }),
    });
  }
  const transport = mcpObject(
    raw,
    protocolVersion === undefined ? ["kind", "url"] : ["kind", "url", "protocolVersion"],
  );
  const url = transport["url"];
  if (transport["kind"] !== "remote" || !mcpString(url))
    throw new Error("private runtime returned an invalid MCP endpoint");
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password)
    throw new Error("private runtime returned an invalid MCP endpoint");
  return Object.freeze({
    id,
    name,
    enabled,
    ...(promptCommands === undefined ? {} : { promptCommands }),
    ...(discovery === undefined ? {} : { discovery }),
    transport: Object.freeze({
      kind: "remote",
      url,
      ...(protocolVersion === undefined ? {} : { protocolVersion }),
    }),
  });
}
function mcpConnections(value: unknown, profileId: string): readonly McpConnectionStatus[] {
  if (!Array.isArray(value) || value.length > 384)
    throw new Error("private runtime returned invalid MCP connections");
  const ids = new Set<string>();
  return Object.freeze(
    value.map((row: unknown) => {
      // `toolNames` is additive: a runtime that predates it simply lists none.
      const { toolNames: offered, ...rest } = resultObject(row);
      const entry = mcpObject(rest, [
        "profileId",
        "serverId",
        "status",
        "tools",
        "protocolVersion",
        "commandOutcome",
        "excludedTools",
        "stalePinnedTools",
      ]);
      const toolNames = offered ?? [];
      const serverId = entry["serverId"];
      const status = entry["status"];
      const tools = entry["tools"];
      const commandOutcome = entry["commandOutcome"];
      const excludedTools = entry["excludedTools"];
      const stalePinnedTools = entry["stalePinnedTools"];
      if (
        entry["profileId"] !== profileId ||
        !mcpString(serverId) ||
        ids.has(serverId) ||
        (status !== "connecting" &&
          status !== "connected" &&
          status !== "disconnected" &&
          status !== "unavailable") ||
        (commandOutcome !== "not-applicable" &&
          commandOutcome !== "not-started" &&
          commandOutcome !== "running" &&
          commandOutcome !== "completed" &&
          commandOutcome !== "unknown") ||
        !Array.isArray(toolNames) ||
        toolNames.length > 500 ||
        toolNames.some((name: unknown) => !mcpString(name)) ||
        !Array.isArray(excludedTools) ||
        excludedTools.length > 500 ||
        excludedTools.some((name: unknown) => !mcpString(name)) ||
        (stalePinnedTools !== null &&
          (!Array.isArray(stalePinnedTools) ||
            stalePinnedTools.length > 500 ||
            stalePinnedTools.some((name: unknown) => !mcpString(name)) ||
            new Set(stalePinnedTools).size !== stalePinnedTools.length)) ||
        typeof tools !== "number" ||
        !Number.isSafeInteger(tools) ||
        tools < 0 ||
        tools > 500 ||
        !isMcpServerProtocolVersion(entry["protocolVersion"])
      )
        throw new Error("private runtime returned invalid MCP connection identity or state");
      ids.add(serverId);
      return Object.freeze({
        profileId,
        serverId,
        status,
        tools,
        toolNames: Object.freeze([...toolNames] as string[]),
        commandOutcome,
        excludedTools: Object.freeze([...excludedTools] as string[]),
        stalePinnedTools:
          stalePinnedTools === null ? null : Object.freeze([...stalePinnedTools] as string[]),
        protocolVersion: entry["protocolVersion"],
      });
    }),
  );
}

function mcpSettings(value: unknown): EffectiveMcpSettings {
  const input = mcpObject(value, ["revision", "servers"]);
  const revision = input["revision"];
  const entries = Object.entries(resultObject(input["servers"]));
  if (!mcpRevision(revision) || entries.length > 384)
    throw new Error("private runtime returned invalid MCP settings");
  const servers: Record<string, { definition: McpServerSetting; source: McpSettingsScope }> =
    Object.create(null);
  for (const [id, serverValue] of entries) {
    const entry = mcpObject(serverValue, ["definition", "source"]);
    const serverDefinition = mcpServer(entry["definition"]);
    const source = entry["source"];
    if (
      serverDefinition.id !== id ||
      (source !== "global" && source !== "project" && source !== "profile")
    )
      throw new Error("private runtime returned an invalid MCP source");
    servers[id] = Object.freeze({ definition: serverDefinition, source });
  }
  return Object.freeze({ revision, servers: Object.freeze(servers) });
}

function skillId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Array.from(value).length <= 64 &&
    value === value.toLowerCase() &&
    /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(value)
  );
}
function skillIds(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.length > 256 ||
    value.some((id) => !skillId(id)) ||
    new Set(value).size !== value.length
  )
    throw new Error("private runtime returned invalid Skill IDs");
  return Object.freeze([...value] as string[]);
}
function skillLayer(value: unknown, global = false): RemoteSkillSettingsLayer {
  const input = resultObject(value);
  if (
    Object.keys(input).some((key) => key !== "selectedSkillIds" && key !== "enabled") ||
    (global && (!Object.hasOwn(input, "selectedSkillIds") || !Object.hasOwn(input, "enabled")))
  )
    throw new Error("private runtime returned invalid Skill preferences");
  const enabled: Record<string, boolean> = Object.create(null);
  if (input["enabled"] !== undefined) {
    const entries = Object.entries(resultObject(input["enabled"]));
    if (entries.length > 256)
      throw new Error("private runtime returned too many Skill preferences");
    for (const [id, state] of entries) {
      if (!skillId(id) || typeof state !== "boolean")
        throw new Error("private runtime returned invalid Skill enablement");
      enabled[id] = state;
    }
  }
  return Object.freeze({
    ...(input["selectedSkillIds"] === undefined
      ? {}
      : { selectedSkillIds: skillIds(input["selectedSkillIds"]) }),
    ...(input["enabled"] === undefined ? {} : { enabled: Object.freeze(enabled) }),
  });
}
function skillSettings(
  value: unknown,
  profileId: string,
  projectIdentity: string,
): RemoteSkillSettings {
  const input = resultObject(value);
  if (
    input["profileId"] !== profileId ||
    input["projectIdentity"] !== projectIdentity ||
    !isAbsolute(projectIdentity) ||
    !mcpRevision(input["revision"])
  )
    throw new Error("private runtime returned mismatched Skill settings");
  const effective = resultObject(input["effective"]);
  const selectedSkillIds = skillIds(effective["selectedSkillIds"]);
  const enabledSkillIds = skillIds(effective["enabledSkillIds"]);
  const disabledSkillIds = skillIds(effective["disabledSkillIds"]);
  const selection = resultObject(effective["selectionSource"]);
  const kind = selection["kind"];
  if (kind !== "cli" && kind !== "profile" && kind !== "project" && kind !== "global")
    throw new Error("private runtime returned invalid Skill selection source");
  if (kind === "profile" && (!text(selection["profileId"]) || !text(selection["revision"])))
    throw new Error("private runtime returned mismatched Skill selection source");
  const enablement: Record<
    string,
    { readonly enabled: boolean; readonly source: "project" | "global" | "default" }
  > = Object.create(null);
  const entries = Object.entries(resultObject(effective["enablement"]));
  if (entries.length > 1536) throw new Error("private runtime returned too many Skill states");
  for (const [id, raw] of entries) {
    const state = resultObject(raw),
      enabled = state["enabled"],
      source = state["source"];
    if (
      !skillId(id) ||
      typeof enabled !== "boolean" ||
      (source !== "project" && source !== "global" && source !== "default")
    )
      throw new Error("private runtime returned invalid Skill state");
    enablement[id] = Object.freeze({ enabled, source });
  }
  if (
    enabledSkillIds.some((id) => enablement[id]?.enabled !== true) ||
    disabledSkillIds.some((id) => enablement[id]?.enabled !== false) ||
    selectedSkillIds.some(
      (id) => !(enablement[id]?.enabled ? enabledSkillIds : disabledSkillIds).includes(id),
    ) ||
    [...enabledSkillIds, ...disabledSkillIds].some((id) => !selectedSkillIds.includes(id))
  )
    throw new Error("private runtime returned inconsistent Skill state");
  const skills = input["skills"],
    diagnostics = input["diagnostics"];
  if (
    !Array.isArray(skills) ||
    skills.length > 4096 ||
    !Array.isArray(diagnostics) ||
    diagnostics.length > 4128
  )
    throw new Error("private runtime returned invalid Skill metadata");
  const availableSkillIds = skillIds([
    ...new Set(skills.map((raw) => resultObject(resultObject(raw)["metadata"])["name"])),
  ]);
  for (const raw of diagnostics) {
    const diagnostic = resultObject(raw);
    if (
      (diagnostic["skillId"] !== undefined && !skillId(diagnostic["skillId"])) ||
      ![
        "invalid-name",
        "input-limit",
        "unavailable-root",
        "missing-skill",
        "unsafe-path",
        "safe-open-unavailable",
        "missing-frontmatter",
        "frontmatter-limit",
        "invalid-metadata",
        "read-failed",
      ].includes(String(diagnostic["reason"]))
    )
      throw new Error("private runtime returned invalid Skill diagnostics");
  }
  return Object.freeze({
    projectIdentity,
    profileId,
    revision: input["revision"],
    global: skillLayer(input["global"], true),
    project: skillLayer(input["project"]),
    effective: Object.freeze({
      selectedSkillIds,
      enabledSkillIds,
      disabledSkillIds,
      selectionSource: Object.freeze(
        kind === "profile"
          ? {
              kind,
              profileId: String(selection["profileId"]),
              revision: String(selection["revision"]),
            }
          : { kind },
      ),
      enablement: Object.freeze(enablement),
    }),
    availableSkillIds,
  });
}
function skillMutation(
  value: unknown,
  scope: "global" | "project",
  expectedRevision: number,
): RemoteSkillSettingsMutation {
  const input = resultObject(value),
    status = input["status"],
    revision = input["revision"];
  if (
    input["scope"] !== scope ||
    !mcpRevision(revision) ||
    (status !== "updated" && status !== "unchanged" && status !== "conflict") ||
    (status === "updated" && revision !== expectedRevision + 1) ||
    (status === "unchanged" && revision !== expectedRevision)
  )
    throw new Error("private runtime returned invalid Skill mutation");
  return Object.freeze({ status, revision, scope });
}

function wireParams(value: unknown): ControlObject {
  const json = JSON.stringify(value);
  if (json === undefined) throw new Error("private runtime request is not JSON-compatible");
  const parsed = parseControlValue(new TextEncoder().encode(`${json}\n`));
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

interface SavedDemand {
  readonly owner: Readonly<{ runtimeId: string; profileId: string }>;
  readonly waiters: Set<{ settle: (cause?: unknown) => void }>;
  isCurrent?: () => boolean;
}

function settleSavedDemand(demand: SavedDemand, cause?: unknown): void {
  const waiters = Array.from(demand.waiters);
  for (const waiter of waiters) waiter.settle(cause);
}

export function createRemoteProfilePeer(
  connection: PrivateLocalConnection,
): RemoteProfilePeerWithTransfer {
  const views = new Map<string, CachedProfileView>();
  const mcpContextRequests = new Map<string, McpContextRequest>();
  const selectionTokens = new Map<string, string>();
  const commandIds = new Map<string, string>();
  let profiles: readonly PrivateRuntimeProfileSummary[] = Object.freeze([]);
  const skillsWriteGenerations = new Map<string, number>();
  let requestNumber = 0;
  let selectedProfileId: string | undefined;
  let selectionGeneration = 0;
  let workspaceIssued = 0;
  let recordedSessionFilterScope: Pick<EventHistoryIdentity, "runtimeId" | "historyId"> | undefined;
  const editorStates = new Map<string, PrivateProfileEditorState>();
  const issued = new Map<string, number>();
  const epochs = new Map<string, number>();
  const summaryCuts = new WeakMap<
    object,
    {
      readonly issued: ReadonlyMap<string, number>;
      readonly sequence: number;
      readonly epoch: number;
    }
  >();
  const summaryVersions = new Map<string, number>();
  const replyFences = new WeakMap<
    object,
    {
      readonly profileId: string;
      readonly sequence: number | undefined;
      readonly epoch: number;
      readonly profileEpoch: number;
      readonly workspaceSequence?: number;
    }
  >();
  let peerEpoch = 0;
  let disconnected = false;
  let savedGeneration = 0;
  let savedProducer: PrivateSavedSidebarRead["producer"] | undefined;
  let bootstrapOverflow = false;
  const deferredSavedNotices = new Map<string, number>();
  const savedSidebar = new Map<string, PrivateSavedSidebarRead>();
  const savedListeners = new Set<() => void>();
  const savedCuts = new WeakMap<object, { generation: number; order: number }>();
  let savedReadOrder = 0;
  let savedDemandGeneration = 0;
  let foregroundPending = 0;
  let savedActive: SavedDemand | undefined;
  let savedDemand: SavedDemand | undefined;
  function invalidateSaved(): void {
    savedGeneration++;
    savedSidebar.clear();
  }
  function announceSaved(): void {
    const listeners = Array.from(savedListeners);
    for (const listener of listeners) {
      try {
        const result: unknown = listener();
        if (
          result !== null &&
          (typeof result === "object" || typeof result === "function") &&
          "then" in result
        )
          void Promise.resolve(result).catch(() => {
            savedListeners.delete(listener);
          });
      } catch {
        savedListeners.delete(listener);
      }
    }
  }
  const removeSavedFrameListener = connection.onFrame((frame) => {
    if (disconnected) return;
    try {
      const envelope = parseRpcEnvelope(frame);
      if (
        envelope.kind !== "notification" ||
        envelope.method !== "runtime.profile.saved.changed" ||
        !record(envelope.params) ||
        Object.keys(envelope.params).length !== 1 ||
        Buffer.byteLength(JSON.stringify(envelope.params), "utf8") > 128
      )
        return;
      const producer = parseSavedSidebarProducer(envelope.params["producer"]);
      if (!producer) return;
      if (!savedProducer) {
        if (!deferredSavedNotices.has(producer.epoch) && deferredSavedNotices.size >= 4) {
          bootstrapOverflow = true;
          return;
        }
        deferredSavedNotices.set(
          producer.epoch,
          Math.max(deferredSavedNotices.get(producer.epoch) ?? 0, producer.sequence),
        );
        return;
      }
      if (producer.epoch !== savedProducer.epoch || producer.sequence <= savedProducer.sequence)
        return;
      savedProducer = producer;
      invalidateSaved();
      announceSaved();
    } catch {
      /* Invalid notification frames never establish producer authority. */
    }
  });
  const observeClose = connection.onClose ?? connection.onDisconnect;
  observeClose?.(() => {
    disconnected = true;
    savedReadOrder++;
    if (savedDemand) settleSavedDemand(savedDemand, new StaleProfileReply());
    savedDemand = undefined;
    if (savedActive) settleSavedDemand(savedActive, new StaleProfileReply());
    removeSavedFrameListener();
    invalidateSaved();
    savedListeners.clear();
    savedProducer = undefined;
    deferredSavedNotices.clear();
    peerEpoch++;
    views.clear();
    editorStates.clear();
  });

  class StaleProfileReply extends Error {
    readonly status = "stale";
    constructor() {
      super("profile reply superseded; explicit readback required");
    }
  }

  async function decideMcpConsent(
    approval: McpApproval | McpContextApproval,
    decision: GrantDecision,
    choice?: DisplayedGrantChoice,
  ): Promise<void> {
    if (!["deny", "allow-once", "always-workspace", "always-all"].includes(decision))
      throw new Error("invalid consent decision");
    if (!choice) {
      if (decision !== "deny" && decision !== "allow-once")
        throw new Error("persistent consent requires displayed offers");
      const displayed = parseApprovalOffers(
        await call("client.mcp.approval.offers.get", { approval }),
        approval.approvalId,
        approval.execution.profileId,
        approval.selector.family,
      );
      choice = { displayed, offerId: displayed.defaultOfferId, highRiskConfirmed: false };
    }
    if (
      choice.displayed.approvalId !== approval.approvalId ||
      choice.displayed.profileId !== approval.execution.profileId
    )
      throw new Error("displayed approval changed");
    parseGrantDecision(
      await call("client.mcp.approval.decide", {
        approval,
        decision,
        offerId: choice.offerId,
        revision: choice.displayed.revision,
        expectedEpoch: choice.displayed.epoch,
        highRiskConfirmed: choice.highRiskConfirmed,
      }),
      decision,
      choice,
    );
  }

  async function call(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (disconnected) throw new StaleProfileReply();
    const requestId = `profile-${++requestNumber}`;
    const sequence = requestNumber;
    const workspaceRequest = [
      "client.runtime.open",
      "client.profile.list",
      "client.profile.select",
      "client.profile.delete",
    ].includes(method);
    if (workspaceRequest) workspaceIssued = sequence;
    const savedOrder = workspaceRequest ? ++savedReadOrder : savedReadOrder;
    if (
      [
        "client.profile.save",
        "client.profile.create",
        "client.profile.copy",
        "client.profile.import",
        "client.profile.delete",
      ].includes(method)
    )
      invalidateSaved();
    const savedCut = savedGeneration;
    if (method === "client.runtime.open" && bootstrapOverflow) {
      bootstrapOverflow = false;
      deferredSavedNotices.clear();
    }
    const profileId =
      method.startsWith("client.profile.") && typeof params["profileId"] === "string"
        ? params["profileId"]
        : undefined;
    const epoch = peerEpoch;
    const profileEpoch = profileId === undefined ? undefined : (epochs.get(profileId) ?? 0);
    if (profileId !== undefined) issued.set(profileId, sequence);
    const cut = new Map(issued);
    const epochCut = new Map(epochs);
    const selectedAtIssue = selectedProfileId;
    const assertCallFence = (): void => {
      if (
        epoch !== peerEpoch ||
        (workspaceRequest && workspaceIssued !== sequence) ||
        (profileId !== undefined &&
          (issued.get(profileId) !== sequence || (epochs.get(profileId) ?? 0) !== profileEpoch))
      )
        throw new StaleProfileReply();
      if (
        workspaceRequest &&
        selectedAtIssue !== undefined &&
        (issued.get(selectedAtIssue) !== cut.get(selectedAtIssue) ||
          (epochs.get(selectedAtIssue) ?? 0) !== (epochCut.get(selectedAtIssue) ?? 0))
      )
        throw new StaleProfileReply();
    };
    let transport:
      | { readonly status: "received"; readonly frame: Uint8Array }
      | { readonly status: "transport-unavailable" };
    try {
      transport = {
        status: "received",
        frame: await connection.sendFrame(encodeRpcRequest(method, requestId, wireParams(params))),
      };
    } catch (error) {
      if (!workspaceRequest) throw error;
      transport = { status: "transport-unavailable" };
    }
    if (transport.status === "transport-unavailable") {
      assertCallFence();
      if (savedGeneration === savedCut && savedReadOrder === savedOrder) savedSidebar.clear();
      throw new Error("private runtime workspace unavailable");
    }
    const envelope = parseRpcEnvelope(transport.frame);
    if (envelope.kind !== "response") throw new Error("private runtime omitted an RPC response");
    if (
      (method === "client.session.recorded.preview" ||
        method === "client.session.history.page" ||
        method === "client.session.recorded.messages.page" ||
        method === "client.session.recorded.messages.search" ||
        method === "client.session.recorded.filtered.page" ||
        method === "client.session.recorded.admissions.page" ||
        method === "client.session.usage.requests.page") &&
      envelope.id !== requestId
    )
      throw new Error("private runtime returned a mismatched recorded reply response");
    if (
      (method.startsWith("client.skills.settings.") ||
        method.startsWith("client.profile.skills.")) &&
      envelope.id !== requestId
    )
      throw new Error("private runtime returned a mismatched Skill response");
    if ((workspaceRequest || method.startsWith("client.profile.")) && envelope.id !== requestId)
      throw new Error("private runtime returned a mismatched profile response");
    if ("error" in envelope) {
      if (workspaceRequest) {
        assertCallFence();
        if (savedGeneration === savedCut && savedReadOrder === savedOrder) savedSidebar.clear();
      }
      throw new PrivateRuntimeRpcError(
        workspaceRequest ? "private runtime workspace unavailable" : envelope.error.message,
        envelope.error.code,
      );
    }
    if (
      epoch !== peerEpoch ||
      (workspaceRequest && workspaceIssued !== sequence) ||
      (profileId !== undefined &&
        (issued.get(profileId) !== sequence || (epochs.get(profileId) ?? 0) !== profileEpoch))
    )
      throw new StaleProfileReply();
    if (record(envelope.result)) {
      const result = envelope.result;
      const workspaceValue = workspaceRequest
        ? method === "client.profile.delete"
          ? result["snapshot"]
          : result
        : undefined;
      let workspaceProfileId: string | undefined;
      if (workspaceRequest) {
        if (
          !record(workspaceValue) ||
          !record(workspaceValue["profile"]) ||
          !text(workspaceValue["profile"]["id"])
        )
          throw new Error("private runtime returned an invalid workspace profile");
        workspaceProfileId = workspaceValue["profile"]["id"];
        if (
          issued.get(workspaceProfileId) !== cut.get(workspaceProfileId) ||
          (epochs.get(workspaceProfileId) ?? 0) !== (epochCut.get(workspaceProfileId) ?? 0)
        )
          throw new StaleProfileReply();
        if (method === "client.profile.select" && workspaceProfileId !== profileId)
          throw new Error("private runtime returned a mismatched selected profile");
      }
      const view = record(result["view"]) ? result["view"] : result;
      const profile = view["profile"];
      if (
        profileId !== undefined &&
        record(profile) &&
        profile["profileId"] !== undefined &&
        profile["profileId"] !== profileId
      )
        throw new Error("private runtime returned a mismatched profile");
      const summary = view["profiles"] ?? result["profiles"];
      if (Array.isArray(summary)) summaryCuts.set(summary, { issued: cut, sequence, epoch });
      if (record(result["snapshot"]) && Array.isArray(result["snapshot"]["profiles"]))
        summaryCuts.set(result["snapshot"]["profiles"], { issued: cut, sequence, epoch });
      const guarded = record(result["result"]) ? result["result"] : undefined;
      if (
        profileId !== undefined &&
        guarded?.["status"] === "unavailable" &&
        guarded["reason"] === "profile-unavailable"
      ) {
        views.delete(profileId);
        editorStates.delete(profileId);
      }
      const state = guarded?.["editorState"] ?? view["editorState"];
      if (state !== undefined && state !== null) {
        const checked = editorState(state, profileId);
        editorStates.set(checked.profileId, checked);
        if (checked.sidebar.status === "invalid") views.delete(checked.profileId);
      }
      if (
        profileId !== undefined &&
        ((method === "client.profile.delete" && result["deleted"] === true) ||
          (["client.profile.save", "client.profile.discard"].includes(method) &&
            (guarded?.["status"] === "saved" ||
              guarded?.["status"] === "discarded" ||
              result["discarded"] === true)))
      )
        epochs.set(profileId, (epochs.get(profileId) ?? 0) + 1);
      if (
        profileId !== undefined &&
        method === "client.profile.delete" &&
        result["deleted"] === true
      ) {
        editorStates.delete(profileId);
        summaryVersions.set(profileId, sequence);
      }
      if (profileId !== undefined) {
        const fence = { profileId, sequence, epoch, profileEpoch: epochs.get(profileId) ?? 0 };
        replyFences.set(result, fence);
        replyFences.set(view, fence);
        if (record(result["snapshot"])) replyFences.set(result["snapshot"], fence);
      }
      if (workspaceProfileId !== undefined) {
        const fence = {
          profileId: workspaceProfileId,
          sequence: cut.get(workspaceProfileId),
          epoch,
          profileEpoch: epochs.get(workspaceProfileId) ?? 0,
          workspaceSequence: sequence,
        };
        replyFences.set(result, fence);
        if (record(workspaceValue)) replyFences.set(workspaceValue, fence);
        if (record(workspaceValue))
          savedCuts.set(workspaceValue, { generation: savedCut, order: savedOrder });
      }
    }
    return envelope.result;
  }

  function assertReplyFence(value: unknown): void {
    if (value === null || typeof value !== "object") return;
    const fence = replyFences.get(value);
    if (
      fence &&
      (peerEpoch !== fence.epoch ||
        (fence.workspaceSequence !== undefined && workspaceIssued !== fence.workspaceSequence) ||
        issued.get(fence.profileId) !== fence.sequence ||
        (epochs.get(fence.profileId) ?? 0) !== fence.profileEpoch)
    )
      throw new StaleProfileReply();
  }

  function editorState(value: unknown, profileId?: string): PrivateProfileEditorState {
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
          !record(guard) ||
          guard["profileId"] !== state["profileId"])) ||
      (sidebar["status"] === "ready"
        ? typeof sidebar["localOverridePresent"] !== "boolean" ||
          !record(sidebar["provenance"]) ||
          (sidebar["value"] !== null && validateSidebarLayout(sidebar["value"]).status !== "valid")
        : sidebar["status"] !== "invalid" ||
          !["invalid-sidebar", "unsupported-sidebar-version"].includes(String(sidebar["reason"])))
    )
      throw new Error("private runtime returned invalid profile editor state");
    return state as unknown as PrivateProfileEditorState;
  }

  async function guardedCall(
    method: string,
    profileId: string,
    params: Record<string, unknown>,
  ): Promise<GuardedReply<ControlObject> | { readonly status: "stale" }> {
    try {
      const value = resultObject(await call(method, { profileId, ...params }));
      assertReplyFence(value);
      const result = record(value["result"])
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
        editorStates.set(profileId, checked);
      }
      const view = value["view"] ?? (value["profile"] === undefined ? undefined : value);
      if (view !== undefined && record(view) && view["profile"] !== undefined) {
        cacheView(view);
        if (view["profiles"] !== undefined) updateProfiles(view["profiles"]);
      } else if (status === "invalid") views.delete(profileId);
      return { result, ...(view === undefined ? {} : { view }) } as GuardedReply<ControlObject>;
    } catch (error) {
      if (error instanceof StaleProfileReply) return { status: "stale" };
      throw error;
    }
  }

  function cacheView(value: unknown): CachedProfileView {
    assertReplyFence(value);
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
      selectionTokens.set(resolved.profileId, view["selectionRevision"]);
    else selectionTokens.delete(resolved.profileId);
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
    views.set(resolved.profileId, cached);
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
    const generation = (skillsWriteGenerations.get(profileId) ?? 0) + 1;
    skillsWriteGenerations.set(profileId, generation);
    const value = resultObject(
      await call(`client.profile.skills.${action}`, { profileId, ...params }),
    );
    if (skillsWriteGenerations.get(profileId) !== generation)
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
    const cut = value !== null && typeof value === "object" ? summaryCuts.get(value) : undefined;
    if (!cut) {
      profiles = incoming;
      return;
    }
    if (cut.epoch !== peerEpoch) throw new StaleProfileReply();
    const protectedEntry = (id: string): boolean =>
      issued.get(id) !== cut.issued.get(id) || (summaryVersions.get(id) ?? 0) > cut.sequence;
    const next = incoming.filter((profile) => !protectedEntry(profile.id));
    for (const profile of profiles) if (protectedEntry(profile.id)) next.push(profile);
    for (const profile of next)
      if (!protectedEntry(profile.id)) summaryVersions.set(profile.id, cut.sequence);
    profiles = Object.freeze(next);
  }

  function acceptSaved(
    snapshot: Record<string, unknown>,
    profileId: string,
    cut: { generation: number; order: number } | undefined,
  ): RemoteWorkspaceSnapshot["savedSidebar"] {
    let saved: RemoteWorkspaceSnapshot["savedSidebar"] = {
      status: "unavailable",
      reason: "producer-unavailable",
    };
    // A stale fragment must not invalidate an otherwise valid foreground workspace reply.
    if (!cut || cut.generation !== savedGeneration || cut.order !== savedReadOrder) return saved;
    if (Object.hasOwn(snapshot, "savedSidebar")) {
      const checked = parsePrivateSavedSidebarRead(snapshot["savedSidebar"], profileId);
      saved = { status: "unavailable", reason: "invalid-producer-response" };
      if (checked && !bootstrapOverflow) {
        if (!savedProducer) {
          const noticeSequence = deferredSavedNotices.get(checked.producer.epoch) ?? 0;
          deferredSavedNotices.clear();
          savedProducer = {
            epoch: checked.producer.epoch,
            sequence: Math.max(noticeSequence, checked.producer.sequence),
          };
          if (noticeSequence > checked.producer.sequence) {
            invalidateSaved();
            queueMicrotask(() => {
              if (!disconnected) announceSaved();
            });
          } else saved = checked;
        } else if (
          checked.producer.epoch === savedProducer.epoch &&
          checked.producer.sequence >= savedProducer.sequence
        ) {
          savedProducer = checked.producer;
          saved = checked;
        }
      }
    }
    savedSidebar.delete(profileId);
    if ("producer" in saved) savedSidebar.set(profileId, saved);
    return saved;
  }

  async function foreground<T>(operation: () => Promise<T>): Promise<T> {
    foregroundPending++;
    try {
      return await operation();
    } finally {
      foregroundPending--;
      startSavedDemand();
    }
  }

  async function readSaved(demand: SavedDemand): Promise<void> {
    const owner = demand.owner;
    const demandGeneration = savedDemandGeneration;
    const epoch = peerEpoch;
    const workspaceCut = workspaceIssued;
    const profileCut = issued.get(owner.profileId);
    const profileEpoch = epochs.get(owner.profileId) ?? 0;
    const cut = { generation: savedGeneration, order: ++savedReadOrder };
    const currentCut = (): boolean =>
      demand.waiters.size > 0 &&
      !disconnected &&
      demandGeneration === savedDemandGeneration &&
      epoch === peerEpoch &&
      workspaceCut === workspaceIssued &&
      profileCut === issued.get(owner.profileId) &&
      profileEpoch === (epochs.get(owner.profileId) ?? 0) &&
      cut.generation === savedGeneration &&
      cut.order === savedReadOrder;
    demand.isCurrent = currentCut;
    const id = `profile-${++requestNumber}`;
    if (bootstrapOverflow) {
      bootstrapOverflow = false;
      deferredSavedNotices.clear();
    }
    let frame: Uint8Array;
    try {
      frame = await connection.sendFrame(encodeRpcRequest("client.runtime.open", id, {}));
    } catch {
      if (!currentCut()) throw new StaleProfileReply();
      savedSidebar.delete(owner.profileId);
      throw new Error("private runtime workspace unavailable");
    }
    if (!currentCut()) throw new StaleProfileReply();
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind !== "response" || envelope.id !== id)
      throw new Error("private runtime returned a mismatched saved sidebar response");
    if ("error" in envelope) {
      savedSidebar.delete(owner.profileId);
      throw new Error("private runtime workspace unavailable");
    }
    const snapshot = resultObject(envelope.result);
    const profile = resultObject(snapshot["profile"]);
    if (profile["id"] !== owner.profileId || !text(snapshot["frame"]))
      throw new StaleProfileReply();
    const replay = replayEventProjection(new TextEncoder().encode(snapshot["frame"]), []);
    if (
      replay.status !== "applied" ||
      replay.projection.identity.sessionId !== owner.profileId ||
      replay.projection.identity.runtimeId !== owner.runtimeId
    )
      throw new StaleProfileReply();
    if (!currentCut()) throw new StaleProfileReply();
    acceptSaved(snapshot, owner.profileId, cut);
  }

  function startSavedDemand(): void {
    if (disconnected || foregroundPending || savedActive || !savedDemand) return;
    const demand = savedDemand;
    savedDemand = undefined;
    savedActive = demand;
    const finish = (): void => {
      delete demand.isCurrent;
      if (savedActive === demand) savedActive = undefined;
      startSavedDemand();
    };
    void readSaved(demand).then(
      () => {
        settleSavedDemand(demand);
        finish();
        return undefined;
      },
      (cause: unknown) => {
        settleSavedDemand(demand, cause);
        finish();
        return undefined;
      },
    );
  }

  function refreshSavedSidebar(owner: SavedDemand["owner"], signal?: AbortSignal): Promise<void> {
    if (disconnected) return Promise.reject(new StaleProfileReply());
    if (signal?.aborted)
      return Promise.reject(new DOMException("Saved sidebar demand withdrawn", "AbortError"));
    const queued = savedDemand;
    const matchingQueued =
      queued &&
      queued.owner.runtimeId === owner.runtimeId &&
      queued.owner.profileId === owner.profileId
        ? queued
        : undefined;
    const matchingActive =
      !queued &&
      savedActive?.owner.runtimeId === owner.runtimeId &&
      savedActive.owner.profileId === owner.profileId &&
      savedActive.isCurrent?.()
        ? savedActive
        : undefined;
    const shared = matchingQueued ?? matchingActive;
    const demand: SavedDemand = shared ?? { owner: { ...owner }, waiters: new Set() };
    if (!shared) {
      savedDemandGeneration++;
      if (queued) settleSavedDemand(queued, new StaleProfileReply());
      savedDemand = demand;
    }
    const promise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const abort = (): void => {
        waiter.settle(new DOMException("Saved sidebar demand withdrawn", "AbortError"));
        if (savedDemand === demand && demand.waiters.size === 0) savedDemand = undefined;
      };
      const waiter = {
        settle(cause?: unknown): void {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", abort);
          demand.waiters.delete(waiter);
          if (cause === undefined) resolve();
          else reject(cause);
        },
      };
      demand.waiters.add(waiter);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    });
    startSavedDemand();
    return promise;
  }

  function workspace(value: unknown): RemoteWorkspaceSnapshot {
    assertReplyFence(value);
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
    const todos =
      snapshot["todos"] === undefined
        ? undefined
        : parseTodoPhases(snapshot["todos"] as ControlValue);
    if (snapshot["todos"] !== undefined && todos === undefined)
      throw new Error("private runtime returned an invalid todo list");
    const askValues = snapshot["asks"];
    const asks = (Array.isArray(askValues) ? askValues : []).map((entry) => {
      const request = parseAskRequest(entry as ControlValue);
      if (!request) throw new Error("private runtime returned an invalid question");
      const { askId, callId, mode, question, options, recommended, deadline } = request;
      return { askId, callId, mode, question, options, recommended, deadline };
    });
    const runtime: RuntimeClientSnapshot = {
      connection: "connected",
      profile: { id: profile["id"], label: profile["label"] },
      projection: replay.projection,
      transcript: transcriptEntries(snapshot["transcript"]),
      ...(snapshot["queue"] === undefined ? {} : { queue: privateRuntimeQueue(snapshot["queue"]) }),
      ...(todos === undefined ? {} : { todos }),
      ...(asks.length === 0 ? {} : { asks }),
      ...(text(snapshot["selectionRevision"])
        ? { selectionRevision: snapshot["selectionRevision"] }
        : {}),
    };
    const pendingApproval = privateRuntimeApproval(snapshot["pendingApproval"]);
    const activeStop = privateRuntimeActiveStop(snapshot["activeStop"]);
    const nextDestination = parsePrivateNextDestination(snapshot["nextDestination"], profile["id"]);
    const saved = acceptSaved(snapshot, profile["id"], savedCuts.get(snapshot));
    if (text(snapshot["selectionRevision"]))
      selectionTokens.set(profile["id"], snapshot["selectionRevision"]);
    else selectionTokens.delete(profile["id"]);
    const cached = views.get(profile["id"]);
    if (cached) {
      views.set(
        profile["id"],
        Object.freeze({ ...cached, nextDestination: nextDestination ?? null }),
      );
    }
    selectedProfileId = profile["id"];
    selectionGeneration++;
    updateProfiles(snapshot["profiles"]);
    recordedSessionFilterScope = {
      runtimeId: replay.projection.identity.runtimeId,
      historyId: replay.projection.identity.historyId,
    };
    return {
      ...(snapshot["onboarding"] === "first-run" || snapshot["onboarding"] === "profile-deleted"
        ? { onboarding: snapshot["onboarding"] }
        : {}),
      snapshotFrame,
      savedSidebar: saved,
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
    ...pluginManagementMethods(call),
    async followQueue(queue) {
      const result = resultObject(
        await call("client.queue.follow", { epoch: queue.epoch, cursor: queue.cursor }),
      );
      if (result["status"] === "resync-required") {
        const next = privateRuntimeQueue(result["snapshot"]);
        const missing = queue.rows.filter(
          (known) =>
            !next.rows.some(
              (row) =>
                row.scope.clientId === known.scope.clientId &&
                row.scope.submissionId === known.scope.submissionId &&
                row.scope.identity.runtimeId === known.scope.identity.runtimeId &&
                row.scope.identity.historyId === known.scope.identity.historyId &&
                row.scope.identity.sessionId === known.scope.identity.sessionId,
            ),
        );
        const reconciled = [];
        for (const row of missing) {
          const receipt = await call("client.queue.read", { scope: row.scope });
          if (receipt !== null)
            reconciled.push(...privateRuntimeQueue({ ...next, rows: [receipt] }).rows);
        }
        const followed = resultObject(
          await call("client.queue.follow", { epoch: next.epoch, cursor: next.cursor }),
        );
        if (followed["status"] !== "following") throw new Error("Queue follow unavailable");
        return { ...next, rows: [...next.rows, ...reconciled] };
      }
      if (result["status"] !== "following") throw new Error("Queue follow unavailable");
      return queue;
    },
    async mutateQueue(action, row) {
      await call(`client.queue.${action}`, { scope: row.scope, expectedVersion: row.version });
      return privateRuntimeQueue(await call("client.queue.snapshot", {}));
    },
    async continueQueue(identity) {
      return privateRuntimeQueue(
        await call("client.queue.continue", identity === undefined ? {} : { identity }),
      );
    },
    async stopAndContinue(identity, submissionId, execution) {
      const result = await call("client.session.stopAndContinue", {
        identity,
        submissionId,
        execution,
      });
      if (!stopAcknowledged(result, identity, submissionId, execution))
        throw new Error("private runtime returned an invalid stop acknowledgement");
    },
    async openWorkspace(): Promise<RemoteWorkspaceSnapshot> {
      return foreground(async () => workspace(await call("client.runtime.open", {})));
    },
    refreshSavedSidebar,
    getSavedSidebar: (profileId) => savedSidebar.get(profileId),
    subscribeSavedSidebarChanges: (listener) => {
      if (!disconnected) savedListeners.add(listener);
      return () => {
        savedListeners.delete(listener);
      };
    },
    openProfileEditor: (profileId, expectedGuard) =>
      guardedCall(
        "client.profile.open",
        profileId,
        expectedGuard === undefined ? {} : { expectedGuard },
      ),
    setSidebarLayout: (profileId, expectedGuard, sidebar) =>
      guardedCall("client.profile.appearance.settings.set", profileId, {
        expectedGuard,
        ...(sidebar === null ? { clear: ["sidebar"] } : { updates: { sidebar } }),
      }),
    saveProfileEditor: (profileId, expectedGuard) =>
      foreground(() => guardedCall("client.profile.save", profileId, { expectedGuard })),
    discardProfileEditor: (profileId, expectedGuard) =>
      guardedCall("client.profile.discard", profileId, { expectedGuard }),
    getProfileEditorState: (profileId) => editorStates.get(profileId),
    async getAdmissionMetadata(submissionId): Promise<ControlObject> {
      if (
        typeof submissionId !== "string" ||
        !submissionId ||
        submissionId.length > 256 ||
        submissionId.includes("\0")
      )
        throw new TypeError("invalid admission identity");
      const selected = selectedProfileId;
      const generation = selectionGeneration;
      const value = wireParams(
        await call("client.session.admission.metadata.get", { submissionId }),
      );
      if (value["status"] === "unavailable" && Object.keys(value).length === 1) return value;
      const sequence = value["admissionSequence"];
      const completion = value["completion"];
      const profileId = value["profileId"];
      if (
        value["status"] !== "available" ||
        value["timing"] !== "current-record" ||
        value["submissionId"] !== submissionId ||
        typeof sequence !== "string" ||
        sequence.length > 128 ||
        !/^[1-9][0-9]*$/.test(sequence) ||
        (completion !== "completed" &&
          completion !== "incomplete" &&
          completion !== "unavailable") ||
        Object.keys(value).length !== (completion === "unavailable" ? 5 : 6) ||
        (completion === "unavailable"
          ? Object.hasOwn(value, "profileId")
          : typeof profileId !== "string" ||
            !profileId ||
            profileId.length > 256 ||
            profileId.includes("\0") ||
            selected === undefined ||
            profileId !== selected) ||
        selected === undefined ||
        selectedProfileId !== selected ||
        selectionGeneration !== generation
      )
        throw new Error("private runtime returned invalid admission metadata");
      return value;
    },
    async pageSessionHistory(
      identity,
      profileId,
      cursor,
      limit = 8,
      beforeMessageId,
    ): Promise<SessionHistoryPage> {
      if (
        !identity ||
        ![identity.runtimeId, identity.historyId, identity.sessionId, profileId].every(
          historyIdentifier,
        ) ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 8 ||
        (cursor !== undefined && !/^[a-zA-Z0-9-]{1,128}$/u.test(cursor)) ||
        (beforeMessageId !== undefined &&
          (cursor !== undefined || !historyMessageIdentifier(beforeMessageId)))
      )
        throw new TypeError("invalid history selection");
      const requested = { ...identity };
      const generation = selectionGeneration;
      const selected = selectedProfileId;
      if (selected !== undefined && profileId !== selected)
        throw new Error("older history unavailable");
      let value: unknown;
      try {
        value = await call("client.session.history.page", {
          ...requested,
          profileId,
          limit,
          ...(cursor === undefined ? {} : { cursor }),
          ...(beforeMessageId === undefined ? {} : { beforeMessageId }),
        });
      } catch {
        throw new Error("older history unavailable");
      }
      const page = parseSessionHistoryPage(value);
      if (
        !page ||
        page.profileId !== profileId ||
        page.identity.runtimeId !== requested.runtimeId ||
        page.identity.historyId !== requested.historyId ||
        page.identity.sessionId !== requested.sessionId ||
        page.entries.length > limit ||
        (cursor !== undefined && page.cursor !== cursor) ||
        generation !== selectionGeneration ||
        selected !== selectedProfileId
      )
        throw new Error("older history unavailable");
      return page;
    },
    async pageRecordedAdmissions(identity, cursor): Promise<RecordedAdmissionPage> {
      const requested = identity && {
        runtimeId: identity.runtimeId,
        historyId: identity.historyId,
        sessionId: identity.sessionId,
      };
      if (
        !parseRecordedAdmissionPage({
          identity: requested,
          admissions: [],
          cursor: cursor ?? "initial",
          nextCursor: null,
          metadataTiming: "current-records",
        })
      )
        throw new TypeError("invalid recorded admission selection");
      let value: unknown;
      try {
        value = await call("client.session.recorded.admissions.page", {
          sessionId: requested.sessionId,
          ...(cursor === undefined ? {} : { cursor }),
        });
      } catch {
        throw new Error("recorded admissions unavailable");
      }
      const page = parseRecordedAdmissionPage(value);
      if (
        !page ||
        page.identity.runtimeId !== requested.runtimeId ||
        page.identity.historyId !== requested.historyId ||
        page.identity.sessionId !== requested.sessionId ||
        (cursor !== undefined && page.cursor !== cursor)
      )
        throw new Error("private runtime returned invalid recorded admissions");
      return page;
    },
    async pageRecordedMessages(identity, selection): Promise<RecordedMessagePage> {
      if (
        !identity ||
        !stopIdentifier(identity.runtimeId) ||
        !stopIdentifier(identity.historyId) ||
        !stopIdentifier(identity.sessionId) ||
        (selection !== undefined &&
          (!stopIdentifier(selection.submissionId) ||
            (selection.cursor !== undefined &&
              (typeof selection.cursor !== "string" ||
                !/^[\x21-\x7e]{1,16384}$/u.test(selection.cursor)))))
      )
        throw new TypeError("invalid recorded message selection");
      const requested = {
        runtimeId: identity.runtimeId,
        historyId: identity.historyId,
        sessionId: identity.sessionId,
      };
      const submissionId = selection?.submissionId;
      const cursor = selection?.cursor;
      let value: unknown;
      try {
        value = await call("client.session.recorded.messages.page", {
          sessionId: requested.sessionId,
          ...(submissionId === undefined ? {} : { submissionId }),
          ...(cursor === undefined ? {} : { cursor }),
        });
      } catch {
        throw new Error("recorded messages unavailable");
      }
      const page = parseRecordedMessagePage(value);
      if (
        !page ||
        page.identity.runtimeId !== requested.runtimeId ||
        page.identity.historyId !== requested.historyId ||
        page.identity.sessionId !== requested.sessionId ||
        (page.status === "available" &&
          ((submissionId !== undefined && page.submissionId !== submissionId) ||
            (cursor !== undefined && page.cursor !== cursor)))
      )
        throw new Error("private runtime returned invalid recorded messages");
      return page;
    },
    async searchRecordedMessages(query, cursor): Promise<RecordedMessageSearchPage> {
      if (
        !isConversationSearchQuery(query) ||
        (cursor !== undefined &&
          (typeof cursor !== "string" || !/^[\x21-\x7e]{1,16384}$/u.test(cursor)))
      )
        throw new TypeError("invalid recorded message search selection");
      const requested = { query, ...(cursor === undefined ? {} : { cursor }) };
      let value: unknown;
      try {
        value = await call("client.session.recorded.messages.search", requested);
      } catch {
        throw new Error("recorded message search unavailable");
      }
      const page = parseRecordedMessageSearchPage(value);
      if (
        !page ||
        page.query !== requested.query ||
        (cursor !== undefined && page.cursor !== cursor)
      )
        throw new Error("private runtime returned invalid recorded message search");
      return page;
    },
    async pageFilteredRecordedSessions(filter, cursor): Promise<RecordedSessionFilterPage> {
      const parsedFilter = parseSessionFilter(filter);
      const scope = recordedSessionFilterScope;
      if (
        !parsedFilter ||
        !scope ||
        (cursor !== undefined &&
          (typeof cursor !== "string" || !/^[\x21-\x7e]{1,16384}$/u.test(cursor)))
      )
        throw new TypeError("invalid recorded session filter selection");
      const requestedFilter = {
        profileId: parsedFilter.profileId,
        recovery: parsedFilter.recovery,
      };
      let value: unknown;
      try {
        value = await call("client.session.recorded.filtered.page", {
          filter: requestedFilter,
          ...(cursor === undefined ? {} : { cursor }),
        });
      } catch {
        throw new Error("recorded session filters unavailable");
      }
      const page = parseRecordedSessionFilterPage(value);
      if (
        !page ||
        page.scope.runtimeId !== scope.runtimeId ||
        page.scope.historyId !== scope.historyId ||
        page.filter.profileId !== requestedFilter.profileId ||
        page.filter.recovery !== requestedFilter.recovery ||
        (cursor !== undefined && page.cursor !== cursor)
      )
        throw new Error("private runtime returned invalid recorded session filters");
      return page;
    },
    async previewRecordedReply(identity): Promise<RecordedReplyPreview> {
      if (
        !identity ||
        !stopIdentifier(identity.runtimeId) ||
        !stopIdentifier(identity.historyId) ||
        !stopIdentifier(identity.sessionId)
      )
        throw new TypeError("invalid recorded session identity");
      const requested = { ...identity };
      let value: unknown;
      try {
        value = await call("client.session.recorded.preview", { sessionId: requested.sessionId });
      } catch {
        throw new Error("recorded reply preview unavailable");
      }
      const preview = parseRecordedReplyPreview(value);
      if (
        !preview ||
        preview.identity.runtimeId !== requested.runtimeId ||
        preview.identity.historyId !== requested.historyId ||
        preview.identity.sessionId !== requested.sessionId
      )
        throw new Error("private runtime returned invalid recorded reply preview");
      return preview;
    },
    async pageRecordedSummaries(cursor): Promise<RemoteRecordedSummaryPage> {
      const value = resultObject(
        await call(
          "client.session.recorded.summaries.page",
          cursor === undefined ? {} : { cursor },
        ),
      );
      const rows = value["summaries"];
      const nextCursor = value["nextCursor"];
      const truncated = value["truncated"];
      if (
        Object.keys(value).length !== 4 ||
        value["metadataTiming"] !== "current-records" ||
        !Array.isArray(rows) ||
        rows.length > 64 ||
        typeof truncated !== "boolean" ||
        (nextCursor !== null &&
          (typeof nextCursor !== "string" ||
            nextCursor.length === 0 ||
            nextCursor.length > 16_384)) ||
        truncated !== (nextCursor !== null) ||
        (truncated && rows.length !== 64)
      )
        throw new Error("private runtime returned invalid recorded summary page");
      const summaries: RemoteRecordedSummaryPage["summaries"][number][] = [];
      for (const row of rows) {
        if (
          !record(row) ||
          Object.keys(row).length !== 4 ||
          !record(row["identity"]) ||
          Object.keys(row["identity"]).length !== 3 ||
          !stopIdentifier(row["identity"]["runtimeId"]) ||
          !stopIdentifier(row["identity"]["historyId"]) ||
          !stopIdentifier(row["identity"]["sessionId"]) ||
          !stopIdentifier(row["submissionId"]) ||
          typeof row["admissionSequence"] !== "string" ||
          !/^[1-9]\d{0,127}$/u.test(row["admissionSequence"]) ||
          (row["completion"] !== "completed" &&
            row["completion"] !== "incomplete" &&
            row["completion"] !== "unavailable")
        )
          throw new Error("private runtime returned invalid recorded summary");
        const identity = {
          runtimeId: row["identity"]["runtimeId"],
          historyId: row["identity"]["historyId"],
          sessionId: row["identity"]["sessionId"],
        };
        const first = summaries[0]?.identity;
        if (
          (first &&
            (first.runtimeId !== identity.runtimeId || first.historyId !== identity.historyId)) ||
          summaries.some((previous) => previous.identity.sessionId === identity.sessionId)
        )
          throw new Error("private runtime returned inconsistent recorded summaries");
        summaries.push({
          identity,
          submissionId: row["submissionId"],
          admissionSequence: row["admissionSequence"],
          completion: row["completion"],
        });
      }
      return { summaries, nextCursor, truncated, metadataTiming: "current-records" };
    },
    async pageSessionCatalog(unverifiedQuery, cursor): Promise<SessionCatalogPage> {
      const query = prepareSessionCatalogQuery(unverifiedQuery);
      if (
        cursor !== undefined &&
        (typeof cursor !== "string" || cursor.length === 0 || cursor.length > 16384)
      )
        throw new TypeError("invalid session catalogue cursor");
      const page = parseSessionCatalogPage(
        resultObject(
          await call("client.session.catalog.page", {
            query: { ...query },
            ...(cursor === undefined ? {} : { cursor }),
          }),
        ),
      );
      const title = sessionTitleKey(query.title);
      let previous: (typeof page.sessions)[number] | undefined;
      for (const row of page.sessions) {
        if (
          (query.profileId !== null && row.profileId !== query.profileId) ||
          (query.recovery !== null && row.recovery !== query.recovery) ||
          (query.view !== "all" && row.metadata.archived !== (query.view === "archived")) ||
          (query.pinnedOnly && !row.metadata.pinned) ||
          !sessionTitleKey(row.metadata.title ?? row.identity.sessionId).includes(title) ||
          (previous !== undefined && compareSessionCatalogRows(query.order, previous, row) >= 0)
        )
          throw new Error("private runtime returned inconsistent session catalogue");
        previous = row;
      }
      return page;
    },
    async getSessionMetadata(sessionId): Promise<SessionMetadata | null> {
      if (!catalogIdentifier(sessionId)) throw new TypeError("invalid session metadata target");
      const value = resultObject(await call("client.session.metadata.get", { sessionId }));
      if (Object.keys(value).length !== 1 || !Object.hasOwn(value, "metadata"))
        throw new Error("private runtime returned invalid session metadata readback");
      return value["metadata"] === null ? null : parseSessionMetadata(value["metadata"]);
    },
    async updateSessionMetadata(
      sessionId,
      expectedRevision,
      unverifiedValues,
    ): Promise<SessionMetadataResult> {
      if (!catalogIdentifier(sessionId) || !catalogSequence(expectedRevision))
        throw new TypeError("invalid session metadata target");
      const values = prepareSessionMetadataValues(unverifiedValues);
      return parseSessionMetadataResult(
        resultObject(
          await call("client.session.metadata.update", {
            sessionId,
            expectedRevision,
            values: { ...values },
          }),
        ),
      );
    },
    async pageRecordedSessions(cursor): Promise<RemoteRecordedSessionPage> {
      const value = resultObject(
        await call("client.session.recorded.page", cursor === undefined ? {} : { cursor }),
      );
      const sessions = value["sessions"];
      const nextCursor = value["nextCursor"];
      const truncated = value["truncated"];
      if (
        Object.keys(value).length !== 3 ||
        !Object.hasOwn(value, "sessions") ||
        !Object.hasOwn(value, "nextCursor") ||
        !Object.hasOwn(value, "truncated") ||
        !Array.isArray(sessions) ||
        sessions.length > 64 ||
        typeof truncated !== "boolean" ||
        (nextCursor !== null &&
          (typeof nextCursor !== "string" ||
            nextCursor.length === 0 ||
            nextCursor.length > 16_384)) ||
        truncated !== (nextCursor !== null) ||
        (truncated && sessions.length !== 64)
      )
        throw new Error("private runtime returned invalid recorded session page");
      const identities: EventHistoryIdentity[] = [];
      for (const item of sessions) {
        if (
          !record(item) ||
          Object.keys(item).length !== 3 ||
          !stopIdentifier(item["runtimeId"]) ||
          !stopIdentifier(item["historyId"]) ||
          !stopIdentifier(item["sessionId"])
        )
          throw new Error("private runtime returned invalid recorded session identity");
        const identity = {
          runtimeId: item["runtimeId"],
          historyId: item["historyId"],
          sessionId: item["sessionId"],
        };
        const first = identities[0];
        if (
          (first &&
            (first.runtimeId !== identity.runtimeId || first.historyId !== identity.historyId)) ||
          identities.some((previous) => previous.sessionId === identity.sessionId)
        )
          throw new Error("private runtime returned inconsistent recorded session identities");
        identities.push(identity);
      }
      return { sessions: identities, nextCursor, truncated };
    },
    async selectProfile(profileId, options): Promise<RemoteWorkspaceSnapshot> {
      const params = options?.whileIdle === true ? { profileId, whileIdle: true } : { profileId };
      return foreground(async () => workspace(await call("client.profile.select", params)));
    },
    async listReportedModels(
      credentialReference,
      modelReference,
    ): Promise<RemoteReportedModelCatalogue> {
      const value = resultObject(
        await call("client.provider.models.list", { credentialReference, modelReference }),
      );
      if (
        value["credentialReference"] !== credentialReference ||
        value["modelReference"] !== modelReference
      )
        throw new Error("private runtime returned an invalid model catalogue identity");
      const identity = { credentialReference, modelReference };
      if (value["status"] === "unavailable" && Object.keys(value).length === 3)
        return { ...identity, status: "unavailable" };
      const modelIds = value["modelIds"];
      if (
        value["status"] !== "reported" ||
        value["capabilities"] !== "unknown" ||
        Object.keys(value).length !== 5 ||
        !Array.isArray(modelIds) ||
        modelIds.length > 2_048 ||
        !modelIds.every(isDisplayableProviderModelIdentifier) ||
        new Set(modelIds).size !== modelIds.length
      )
        throw new Error("private runtime returned an invalid model catalogue");
      return { ...identity, status: "reported", modelIds, capabilities: "unknown" };
    },
    async setContextSource(profileId, action, sourceProfileId) {
      if (
        !["follow", "freeze", "detach"].includes(action) ||
        (action === "follow" ? !sourceProfileId : sourceProfileId !== undefined)
      )
        throw new Error("invalid Context source action");
      const result = await call(`client.profile.context.${action}`, {
        profileId,
        ...(sourceProfileId === undefined ? {} : { sourceProfileId }),
      });
      const status = resultObject(resultObject(result)["result"])["status"];
      if (
        status !== "updated" &&
        status !== "frozen" &&
        status !== "detached" &&
        status !== "not-followed" &&
        status !== "not-attached"
      )
        throw new Error("Context source mutation was refused");
      return cacheView(result).resolved;
    },
    async setContextSettings(profileId, patch) {
      if (patch.updates !== undefined) contextSettings(patch.updates);
      return cacheView(await call("client.profile.context.settings.set", { profileId, ...patch }))
        .resolved;
    },
    async getContextState(profileId) {
      const result = resultObject(await call("client.context.state.get", { profileId }));
      const state = parseContextReadback(result["context"]);
      if (state !== null && state.profileId !== profileId)
        throw new Error("invalid Context profile");
      return state;
    },
    async decideContextConsent(target, choice) {
      if (!["once", "decline", "settings", "send-unchanged"].includes(choice))
        throw new Error("invalid Context decision");
      const result = resultObject(await call("client.context.consent.decide", { target, choice }));
      if (result["choice"] !== choice) throw new Error("invalid Context decision receipt");
    },
    async requestCompaction(profileId, request) {
      const result = resultObject(
        await call("client.context.compact.request", {
          profileId,
          ...(request.instructions === undefined ? {} : { instructions: request.instructions }),
          ...(request.cancel === true ? { cancel: true } : {}),
        }),
      );
      if (typeof result["staged"] !== "boolean") throw new Error("invalid compaction receipt");
      return result["staged"];
    },
    async askSide(profileId, askId, question) {
      return parseSideAnswer(
        resultObject(await call("client.side.ask", { profileId, askId, question })),
      );
    },
    async summarizeHandoff(profileId, askId, request) {
      return parseSideAnswer(
        resultObject(await call("client.handoff.summarize", { profileId, askId, ...request })),
      );
    },
    async linkHandoff(request) {
      const result = resultObject(await call("client.session.handoff.link", request));
      if (result["linked"] !== true) throw new Error("private runtime did not link the handoff");
    },
    async cancelSide(askId) {
      const result = resultObject(await call("client.side.cancel", { askId }));
      return result["cancelled"] === true;
    },
    async providerAuth(request) {
      return parseProviderAuthResult(await call("client.provider.auth", request));
    },
    async listProviderBindings(): Promise<readonly PrivateRuntimeProviderBindingSummary[]> {
      const result = resultObject(await call("client.profile.providerBindings.list", {}));
      return providerBindingSummaries(result["bindings"]);
    },
    async selectProviderBinding(
      profileId,
      credentialReference,
      modelReference,
      controls,
    ): Promise<ResolvedProfile> {
      return cacheView(
        await call("client.profile.authReferences.select", {
          profileId,
          credentialReference,
          modelReference,
          ...(controls === undefined ? {} : { controls }),
        }),
      ).resolved;
    },
    listProfiles: () => profiles,
    getNextDestination: (profileId) => views.get(profileId)?.nextDestination,
    getSelectionRevision: (profileId) => selectionTokens.get(profileId),
    profileCommandId(profileId): string {
      let commandId = commandIds.get(profileId);
      if (!commandId) {
        commandId = `profile.select.${randomUUID()}`;
        commandIds.set(profileId, commandId);
      }
      return commandId;
    },
    async getSkillSettings(profileId, projectIdentity) {
      return skillSettings(
        await call("client.skills.settings.get", { profileId }),
        profileId,
        projectIdentity,
      );
    },
    async setSkillSettings(scope, expectedRevision, patch) {
      if (!mcpRevision(expectedRevision) || (scope !== "global" && scope !== "project"))
        throw new Error("invalid Skill mutation request");
      const validated = skillLayer(patch);
      if (validated.selectedSkillIds === undefined && validated.enabled === undefined)
        throw new Error("empty Skill mutation request");
      return skillMutation(
        await call("client.skills.settings.set", { scope, expectedRevision, ...validated }),
        scope,
        expectedRevision,
      );
    },
    async clearSkillSettings(scope, expectedRevision, clear) {
      const selectedSkillIds: unknown = clear.selectedSkillIds;
      if (
        !mcpRevision(expectedRevision) ||
        (scope !== "global" && scope !== "project") ||
        Object.keys(clear).some((key) => key !== "selectedSkillIds" && key !== "enabledSkillIds") ||
        (selectedSkillIds !== undefined && selectedSkillIds !== true)
      )
        throw new Error("invalid Skill clear request");
      if (selectedSkillIds === undefined && clear.enabledSkillIds === undefined)
        throw new Error("empty Skill clear request");
      const validated = {
        ...(selectedSkillIds === true ? { selectedSkillIds: true } : {}),
        ...(clear.enabledSkillIds === undefined
          ? {}
          : { enabledSkillIds: skillIds(clear.enabledSkillIds) }),
      };
      return skillMutation(
        await call("client.skills.settings.clear", { scope, expectedRevision, ...validated }),
        scope,
        expectedRevision,
      );
    },
    async pageMcpContexts(profileId, serverId, cursor) {
      const page = parseMcpContextPage(
        wireParams(
          await call("client.mcp.context.page", {
            profileId,
            serverId,
            ...(cursor === undefined ? {} : { cursor }),
          }),
        ),
      );
      if (page.profileId !== profileId || page.serverId !== serverId)
        throw new Error("MCP context page changed owner");
      return page;
    },
    async invokeMcpContext(request) {
      const params: ControlObject = {
        operationId: request.operationId,
        profileId: request.profileId,
        serverId: request.serverId,
        reference: request.reference,
        arguments: Object.freeze({ ...request.arguments }),
      };
      const captured = parseMcpContextRequest(params);
      if (mcpContextRequests.has(captured.operationId))
        throw new Error("MCP context operation is already pending");
      Object.freeze(params);
      mcpContextRequests.set(captured.operationId, captured);
      try {
        const result = parseMcpContextResult(
          wireParams(await call("client.mcp.context.invoke", params)),
        );
        if (
          result.reference.operationId !== captured.operationId ||
          result.reference.profileId !== captured.profileId
        )
          throw new Error("MCP context response changed owner");
        return result;
      } finally {
        mcpContextRequests.delete(captured.operationId);
      }
    },
    async cancelMcpContext(reference) {
      const result = wireParams(
        await call("client.mcp.context.cancel", {
          operationId: reference.operationId,
          profileId: reference.profileId,
        }),
      );
      if (Object.keys(result).length !== 1 || typeof result["requested"] !== "boolean")
        throw new Error("invalid MCP context cancellation response");
    },
    async getMcpContextOriginal(reference, offset = 0) {
      if (!Number.isSafeInteger(offset) || offset < 0)
        throw new TypeError("invalid MCP context original offset");
      const value = parseMcpContextOriginal(
        wireParams(
          await call("client.mcp.context.original.get", {
            operationId: reference.operationId,
            profileId: reference.profileId,
            offset,
          }),
        ),
      );
      if (
        value.status === "available" &&
        (value.reference.operationId !== reference.operationId ||
          value.reference.profileId !== reference.profileId ||
          value.offset !== offset)
      )
        throw new Error("MCP original changed owner or range");
      return value;
    },
    onMcpContextApproval(listener) {
      return connection.onFrame((frame) => {
        const envelope = parseRpcEnvelope(frame);
        if (
          envelope.kind !== "notification" ||
          envelope.method !== "runtime.mcp.context.approval.pending"
        )
          return;
        let approval: McpContextApproval;
        try {
          approval = parseMcpContextApprovalPending(envelope.params);
        } catch {
          return;
        }
        const owner = mcpContextRequests.get(approval.operationId);
        if (
          owner &&
          owner.profileId === approval.execution.profileId &&
          owner.serverId === approval.serverId &&
          (owner.reference === approval.reference ||
            (owner.reference.startsWith("command:") && approval.operation === "prompt.get"))
        )
          listener(approval);
      });
    },
    async getMcpContextApprovalOffers(approval) {
      approval = parseMcpContextApprovalPending(approval);
      return parseApprovalOffers(
        await call("client.mcp.approval.offers.get", { approval }),
        approval.approvalId,
        approval.execution.profileId,
        "mcp-context",
      );
    },
    async decideMcpContextApproval(approval, decision, choice) {
      await decideMcpConsent(parseMcpContextApprovalPending(approval), decision, choice);
    },
    async listMcpConnections(profileId) {
      return mcpConnections(await call("client.mcp.connection.list", { profileId }), profileId);
    },
    async connectMcpServer(profileId, serverId) {
      return mcpConnections(
        await call("client.mcp.connection.connect", { profileId, serverId }),
        profileId,
      );
    },
    async disconnectMcpServer(profileId, serverId) {
      return mcpConnections(
        await call("client.mcp.connection.disconnect", { profileId, serverId }),
        profileId,
      );
    },
    async refreshMcpTools(profileId, serverId) {
      return mcpConnections(
        await call("client.mcp.connection.refresh", { profileId, serverId }),
        profileId,
      );
    },
    async getMcpSettings(profileId) {
      return mcpSettings(await call("client.mcp.settings.get", { profileId }));
    },
    async setMcpSettings(profileId, scope, expectedRevision, server) {
      return mcpMutation(
        await call("client.mcp.settings.set", { profileId, scope, expectedRevision, server }),
      );
    },
    async clearMcpSettings(profileId, scope, expectedRevision, serverId) {
      return mcpMutation(
        await call("client.mcp.settings.clear", { profileId, scope, expectedRevision, serverId }),
      );
    },
    async setMcpBearerToken(profileId, serverId, token, expectedOrigin) {
      await call("client.mcp.credential.set", { profileId, serverId, token, expectedOrigin });
    },
    async clearMcpCredential(profileId, serverId) {
      await call("client.mcp.credential.clear", { profileId, serverId });
    },
    async getMcpCredentialStatus(profileId, serverId) {
      const result = await call("client.mcp.credential.status", { profileId, serverId });
      if (!record(result) || typeof result["stored"] !== "boolean")
        throw new Error("private runtime returned an invalid MCP credential status");
      return result["stored"];
    },
    async beginMcpOAuth(profileId, serverId) {
      return parseMcpOAuthChallenge(await call("client.mcp.oauth.begin", { profileId, serverId }));
    },
    async completeMcpOAuth(profileId, serverId, pasted) {
      return parseMcpOAuthView(
        await call("client.mcp.oauth.complete", { profileId, serverId, pasted }),
      );
    },
    async getMcpOAuthStatus(profileId, serverId) {
      return parseMcpOAuthView(await call("client.mcp.oauth.status", { profileId, serverId }));
    },
    async cancelMcpOAuth(profileId, serverId) {
      return parseMcpOAuthView(await call("client.mcp.oauth.cancel", { profileId, serverId }));
    },
    async signOutMcpOAuth(profileId, serverId) {
      return parseMcpOAuthView(await call("client.mcp.oauth.signout", { profileId, serverId }));
    },
    async setMcpEnvValue(profileId, serverId, name, value) {
      await call("client.mcp.env.set", { profileId, serverId, name, value });
    },
    async clearMcpEnvValue(profileId, serverId, name) {
      await call("client.mcp.env.clear", { profileId, serverId, name });
    },
    async getMcpEnvStatus(profileId, serverId, name) {
      const result = await call("client.mcp.env.status", { profileId, serverId, name });
      if (!record(result) || typeof result["stored"] !== "boolean")
        throw new Error("private runtime returned an invalid MCP env status");
      return result["stored"];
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
    getContextSourceKind: (profileId) => views.get(profileId)?.contextSourceKind,
    getContextFollowSourceId: (profileId) => views.get(profileId)?.contextFollowSourceId,
    getSkillsSourceKind: (profileId) => views.get(profileId)?.skillsSourceKind,
    getSkillsFollowSourceId: (profileId) => views.get(profileId)?.skillsFollowSourceId,
    async setSkillsSelection(profileId, selectedSkillIds) {
      await skillProfileMutation("set", profileId, {
        selectedSkillIds: skillIds(selectedSkillIds),
      });
    },
    async clearSkillsSelection(profileId) {
      await skillProfileMutation("clear", profileId);
    },
    async setSkillsFollowSource(profileId, sourceProfileId) {
      return (await skillProfileMutation("follow", profileId, {
        sourceProfileId,
      })) as ProfileDraftSkillsFollowResult;
    },
    async freezeFollowedSkills(profileId) {
      return (await skillProfileMutation("freeze", profileId)) as ProfileDraftSkillsFreezeResult;
    },
    async detachSkillsSource(profileId) {
      return (await skillProfileMutation("detach", profileId)) as ProfileDraftSkillsDetachResult;
    },
    getInstructionsSourceKind: (profileId) => views.get(profileId)?.instructionsSourceKind,
    getInstructionsFollowSourceId: (profileId) => views.get(profileId)?.instructionsFollowSourceId,
    async previewInstructions(profileId): Promise<ControlObject> {
      const value = resultObject(await call("client.profile.instructions.preview", { profileId }));
      if (value["status"] === "unavailable") return { status: "unavailable" };
      const instructions = value["instructions"];
      const settingsRevision = value["settingsRevision"];
      const skillCount = value["skillCount"];
      const revisions = value["revisions"];
      const sources = value["sources"];
      if (
        value["status"] !== "ready" ||
        value["scope"] !== "current-draft-configuration-snapshot" ||
        value["profileId"] !== profileId ||
        typeof instructions !== "string" ||
        typeof settingsRevision !== "number" ||
        !Number.isSafeInteger(settingsRevision) ||
        settingsRevision < 0 ||
        typeof skillCount !== "number" ||
        !Number.isSafeInteger(skillCount) ||
        skillCount < 0 ||
        !Array.isArray(revisions) ||
        !Array.isArray(sources)
      )
        throw new Error("private runtime returned an invalid instruction preview");
      const checkedRevisions: ControlObject[] = revisions.map((item: unknown) => {
        const revision = resultObject(item);
        const id = revision["profileId"];
        const status = revision["status"];
        if (typeof id !== "string" || typeof status !== "string")
          throw new Error("private runtime returned an invalid instruction preview revision");
        if (status === "available") {
          const currentRevision = revision["revision"];
          if (typeof currentRevision !== "string")
            throw new Error("private runtime returned an invalid instruction preview revision");
          return { profileId: id, status, revision: currentRevision };
        }
        if (!["missing", "deleted", "corrupt", "unreadable"].includes(status))
          throw new Error("private runtime returned an invalid instruction preview revision");
        return { profileId: id, status };
      });
      const checkedSources: ControlObject[] = sources.map((item: unknown) => {
        const source = resultObject(item);
        const kind = source["kind"];
        const id = source["id"];
        if (
          (kind !== "profile-instructions" &&
            kind !== "skill-instructions" &&
            kind !== "rule-file" &&
            kind !== "rule-file-skipped") ||
          typeof id !== "string"
        )
          throw new Error("private runtime returned an invalid instruction preview source");
        return { kind, id };
      });
      return {
        status: "ready",
        scope: "current-draft-configuration-snapshot",
        profileId,
        instructions,
        settingsRevision,
        skillCount,
        revisions: checkedRevisions,
        sources: checkedSources,
      };
    },
    async getPluginSettings(profileId) {
      const value = resultObject(await call("client.profile.pluginSettings.get", { profileId }));
      if (!isProfilePluginSettings(value["settings"])) throw new Error("invalid plugin settings");
      cacheView(value);
      return value["settings"];
    },
    async setPluginSettings(profileId, settings, expectedGuard) {
      if (!isProfilePluginSettings(settings)) throw new Error("invalid plugin settings");
      cacheView(
        await call("client.profile.pluginSettings.set", { profileId, settings, expectedGuard }),
      );
    },
    async getPluginExecutionOrder(profileId) {
      const value = resultObject(await call("client.profile.pluginOrder.get", { profileId }));
      cacheView(value);
      const resolved = resultObject(value["executionOrder"]);
      if (
        !isPluginExecutionOrder(resolved["order"]) ||
        !Array.isArray(resolved["conflicts"]) ||
        !resolved["conflicts"].every((item: unknown) => typeof item === "string")
      )
        throw new Error("invalid plugin execution order");
      return { order: resolved["order"], conflicts: resolved["conflicts"] as string[] };
    },
    async setPluginExecutionOrder(profileId, order) {
      if (!isPluginExecutionOrder(order)) throw new Error("invalid plugin execution order");
      cacheView(
        await call("client.profile.pluginOrder.set", {
          profileId,
          order: order.map((entry) => ({ origin: entry.origin, packageId: entry.packageId })),
        }),
      );
    },
    async setPluginTools(profileId, tools) {
      cacheView(await call("client.profile.pluginTools.set", { profileId, tools }));
    },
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
      return foreground(async () => {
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
      });
    },
    async exportProfile(profileId): Promise<ProfileTransferPreview> {
      const value = resultObject(await call("client.profile.export", { profileId }));
      if (value["status"] !== "exported") throw new Error("invalid profile export result");
      return {
        document: parsePortableCoreProfile(value["document"]),
        warnings: parseProfileTransferWarnings(value["warnings"]),
        omittedPrivateFields: privateOmissions(value["omittedPrivateFields"]),
      };
    },
    async previewProfileImport(document, servers): Promise<ProfileTransferPreview> {
      const value = resultObject(
        await call("client.profile.import.preview", { document, ...(servers ? { servers } : {}) }),
      );
      if (value["status"] !== "ready") throw new Error("invalid profile import preview");
      return {
        document: parsePortableCoreProfile(value["document"]),
        warnings: parseProfileTransferWarnings(value["warnings"]),
        omittedPrivateFields: privateOmissions(value["omittedPrivateFields"]),
      };
    },
    async importProfile(document, displayName, servers) {
      const value = resultObject(
        await call("client.profile.import", {
          document,
          displayName,
          ...(servers ? { servers } : {}),
        }),
      );
      if (value["status"] !== "created") throw new Error("invalid profile import result");
      const profile = importedDefinition(value["profile"]);
      const warnings = parseProfileTransferWarnings(value["warnings"]);
      updateProfiles(value["profiles"]);
      return { profile, warnings };
    },
    async createProfile(displayName, starter): Promise<ProfileDraftCreateResult> {
      const value = resultObject(
        await call("client.profile.create", { displayName, ...(starter ? { starter } : {}) }),
      );
      updateProfiles(value["profiles"]);
      const result = resultObject(value["result"]);
      if (result["status"] === "created")
        return { status: "created", profile: definition(result["profile"]) };
      if (result["status"] === "invalid" && typeof result["error"] === "string")
        return { status: "invalid", error: result["error"] };
      throw new Error("private runtime returned an invalid profile create result");
    },
    async deleteProfile(profileId): Promise<RemoteWorkspaceSnapshot> {
      return foreground(async () => {
        const value = resultObject(await call("client.profile.delete", { profileId }));
        if (value["deleted"] !== true) throw new Error("profile deletion was not acknowledged");
        const snapshot = workspace(value["snapshot"]);
        views.delete(profileId);
        return snapshot;
      });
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
    async forkSession(request): Promise<SessionForkResult> {
      const result = parseSessionForkResult(
        await call("client.session.fork", {
          targetProfileId: request.targetProfileId,
          excerptChars: request.excerptChars,
          ...(request.messageId === undefined ? {} : { messageId: request.messageId }),
          ...(request.title === undefined ? {} : { title: request.title }),
        }),
      );
      if (result === undefined) throw new Error("private runtime returned an invalid fork result");
      return result;
    },
    async listSessionForks(): Promise<readonly SessionForkLink[]> {
      const forks = parseSessionForkLinks(await call("client.session.forks.list", {}));
      if (forks === undefined) throw new Error("private runtime returned an invalid fork list");
      return forks;
    },
    async workspaceDirectories(action, path) {
      const result = resultObject(
        await call("client.workspace.directories", {
          action,
          ...(path === undefined ? {} : { path }),
        }),
      );
      if (result["ok"] === false && typeof result["reason"] === "string")
        return { ok: false, reason: result["reason"] };
      const directories = result["directories"];
      const warnings = result["warnings"];
      if (
        result["ok"] === true &&
        Array.isArray(directories) &&
        directories.every((directory) => typeof directory === "string") &&
        Array.isArray(warnings) &&
        warnings.every(
          (warning) =>
            typeof warning === "object" &&
            warning !== null &&
            typeof (warning as ControlObject)["path"] === "string" &&
            typeof (warning as ControlObject)["reason"] === "string",
        )
      )
        return {
          ok: true,
          directories,
          warnings: (warnings as ControlObject[]).map((warning) => ({
            path: warning["path"] as string,
            reason: warning["reason"] as string,
          })),
        };
      throw new Error("private runtime returned an invalid directories result");
    },
    async getStarterOffer(profileId) {
      const value = await call("client.profile.starter.offer", { profileId });
      if (
        !record(value) ||
        Object.keys(value).length !== 8 ||
        value["profileId"] !== profileId ||
        !text(value["id"]) ||
        !text(value["workspaceId"]) ||
        !text(value["incarnation"]) ||
        !Number.isSafeInteger(value["epoch"]) ||
        (value["epoch"] as number) < 0 ||
        !["General", "Review", "Planning"].includes(String(value["starter"])) ||
        !text(value["risk"]) ||
        !Array.isArray(value["selectors"])
      )
        throw new Error("invalid starter offer");
      const expected =
        value["starter"] === "Planning"
          ? []
          : [
              { family: "file", operations: ["read"], resource: { kind: "glob", path: "**" } },
              ...(value["starter"] === "General"
                ? [
                    {
                      family: "file",
                      operations: ["write", "edit"],
                      resource: { kind: "glob", path: "src/**" },
                    },
                  ]
                : []),
            ];
      if (!isDeepStrictEqual(structuredClone(value["selectors"]), expected))
        throw new Error("invalid starter selectors");
      return value as unknown as StarterOffer;
    },
    async confirmStarter(offer) {
      return parseProfileGrants(
        await call("client.profile.starter.confirm", { offer, confirmed: true }),
        offer.profileId,
      );
    },
    async getApprovalOffers(approval) {
      return parseApprovalOffers(
        await call("client.approval.offers.get", { approval }),
        approval.approvalId,
        approval.execution.profileId,
        "file",
      );
    },
    async getCommandApprovalOffers(target) {
      return parseApprovalOffers(
        await call("client.command.approval.offers.get", { target }),
        target.approvalId,
        target.execution.profileId,
        "command",
      );
    },
    async getMcpApprovalOffers(approval) {
      approval = parseMcpApprovalPending(approval);
      return parseApprovalOffers(
        await call("client.mcp.approval.offers.get", { approval }),
        approval.approvalId,
        approval.execution.profileId,
        "mcp",
      );
    },
    async decideMcpApproval(approval, decision, choice) {
      await decideMcpConsent(parseMcpApprovalPending(approval), decision, choice);
    },
    onPluginApproval(listener) {
      return connection.onFrame((frame) => {
        const envelope = parseRpcEnvelope(frame);
        if (
          envelope.kind !== "notification" ||
          envelope.method !== "runtime.plugin.approval.pending"
        )
          return;
        listener(parsePluginApproval(envelope.params));
      });
    },
    async getPluginApprovalOffers(approval) {
      approval = parsePluginApproval(approval);
      return parseApprovalOffers(
        await call("client.plugin.approval.offers.get", { approval }),
        approval.approvalId,
        approval.execution.profileId,
        "plugin",
      );
    },
    async decidePluginApproval(approval, decision, choice) {
      approval = parsePluginApproval(approval);
      if (!["deny", "allow-once", "always-workspace", "always-all"].includes(decision))
        throw new Error("invalid consent decision");
      if (!choice) {
        if (decision !== "deny" && decision !== "allow-once")
          throw new Error("persistent consent requires displayed offers");
        const displayed = parseApprovalOffers(
          await call("client.plugin.approval.offers.get", { approval }),
          approval.approvalId,
          approval.execution.profileId,
          "plugin",
        );
        choice = { displayed, offerId: displayed.defaultOfferId, highRiskConfirmed: false };
      }
      if (
        choice.displayed.approvalId !== approval.approvalId ||
        choice.displayed.profileId !== approval.execution.profileId
      )
        throw new Error("displayed approval changed");
      parseGrantDecision(
        await call("client.plugin.approval.decide", {
          approval,
          decision,
          offerId: choice.offerId,
          revision: choice.displayed.revision,
          expectedEpoch: choice.displayed.epoch,
          highRiskConfirmed: choice.highRiskConfirmed,
        }),
        decision,
        choice,
      );
    },
    async reviewApproval(approval, selection) {
      const reply = await call("client.approval.review", { approval, selection });
      if (
        !record(reply) ||
        typeof reply["digest"] !== "string" ||
        typeof reply["review"] !== "string"
      )
        throw new Error("invalid approval review");
      return { digest: reply["digest"], review: reply["review"] };
    },
    async decideApproval(approval, decision, choice, selectionDigest): Promise<void> {
      if (
        typeof decision !== "string" ||
        !["deny", "allow-once", "always-workspace", "always-all"].includes(decision)
      )
        throw new Error("invalid consent decision");
      if (!choice) {
        if (decision !== "deny" && decision !== "allow-once")
          throw new Error("persistent consent requires displayed offers");
        const displayed = parseApprovalOffers(
          await call("client.approval.offers.get", { approval }),
          approval.approvalId,
          approval.execution.profileId,
          "file",
        );
        choice = { displayed, offerId: displayed.defaultOfferId, highRiskConfirmed: false };
      }
      if (
        choice.displayed.approvalId !== approval.approvalId ||
        choice.displayed.profileId !== approval.execution.profileId
      )
        throw new Error("displayed approval changed");
      parseGrantDecision(
        await call("client.approval.decide", {
          approval,
          decision,
          offerId: choice.offerId,
          revision: choice.displayed.revision,
          expectedEpoch: choice.displayed.epoch,
          highRiskConfirmed: choice.highRiskConfirmed,
          ...(selectionDigest === undefined ? {} : { selectionDigest }),
        }),
        decision,
        choice,
      );
    },
    async decideCommandApproval(target, decision, choice): Promise<void> {
      if (
        typeof decision !== "string" ||
        !["deny", "allow-once", "always-workspace", "always-all"].includes(decision)
      )
        throw new Error("invalid consent decision");
      if (!choice) {
        if (decision !== "deny" && decision !== "allow-once")
          throw new Error("persistent consent requires displayed offers");
        const displayed = parseApprovalOffers(
          await call("client.command.approval.offers.get", { target }),
          target.approvalId,
          target.execution.profileId,
          "command",
        );
        choice = { displayed, offerId: displayed.defaultOfferId, highRiskConfirmed: false };
      }
      if (
        choice.displayed.approvalId !== target.approvalId ||
        choice.displayed.profileId !== target.execution.profileId
      )
        throw new Error("displayed approval changed");
      parseGrantDecision(
        await call("client.command.approval.decide", {
          target,
          decision,
          offerId: choice.offerId,
          revision: choice.displayed.revision,
          expectedEpoch: choice.displayed.epoch,
          highRiskConfirmed: choice.highRiskConfirmed,
        }),
        decision,
        choice,
      );
    },
    async allowCommandForSession(target): Promise<void> {
      const displayed = parseApprovalOffers(
        await call("client.command.approval.offers.get", { target }),
        target.approvalId,
        target.execution.profileId,
        "command",
      );
      if (displayed.persistentUnavailableReason !== null)
        throw new Error(displayed.persistentUnavailableReason);
      const choice = { displayed, offerId: displayed.defaultOfferId, highRiskConfirmed: false };
      parseGrantDecision(
        await call("client.command.approval.session", {
          target,
          offerId: choice.offerId,
          revision: displayed.revision,
          expectedEpoch: displayed.epoch,
          highRiskConfirmed: false,
        }),
        "allow-once",
        choice,
      );
    },
    async listProfileGrants(profileId) {
      return parseProfileGrants(await call("client.profile.grants.list", { profileId }), profileId);
    },
    async revokeProfileGrant(displayed, grant) {
      if (
        !displayed.grants.some((item) => isDeepStrictEqual(item, grant)) ||
        grant.profileId !== displayed.profileId ||
        grant.status !== "active"
      )
        throw new Error("displayed grant changed");
      const result = parseProfileGrants(
        await call("client.profile.grants.revoke", {
          profileId: displayed.profileId,
          incarnation: displayed.incarnation,
          expectedEpoch: displayed.epoch,
          grantId: grant.id,
          expectedRevision: grant.revision,
        }),
        displayed.profileId,
      );
      const revoked = result.grants.find((item) => item.id === grant.id);
      if (
        result.incarnation !== displayed.incarnation ||
        result.epoch !== displayed.epoch + 1 ||
        !revoked ||
        revoked.status !== "revoked" ||
        revoked.revision !== grant.revision + 1 ||
        !isDeepStrictEqual(revoked.selector, grant.selector) ||
        !isDeepStrictEqual(revoked.scope, grant.scope)
      )
        throw new Error("revocation identity changed");
      return result;
    },
    async migrateLegacyCommandGrant(displayed, sourceId, selector, scope, highRiskConfirmed) {
      if (
        !displayed.legacySources.some(
          (source) => source.sourceId === sourceId && source.status === "configured",
        )
      )
        throw new Error("displayed legacy authority changed");
      validateGrantSelector(selector, scope);
      const expected = wireParams({ selector, scope });
      const result = parseProfileGrants(
        await call("client.command.grant.migrate", {
          profileId: displayed.profileId,
          sourceId,
          selector: selector as unknown as ControlObject,
          scope: scope as unknown as ControlObject,
          highRiskConfirmed,
          incarnation: displayed.incarnation,
          expectedEpoch: displayed.epoch,
        }),
        displayed.profileId,
      );
      if (
        result.incarnation !== displayed.incarnation ||
        result.epoch !== displayed.epoch + 1 ||
        !result.legacySources.some(
          (source) => source.sourceId === sourceId && source.status === "migrated",
        ) ||
        !result.grants.some(
          (grant) =>
            grant.status === "active" &&
            isDeepStrictEqual(grant.selector, expected["selector"]) &&
            isDeepStrictEqual(grant.scope, expected["scope"]),
        )
      )
        throw new Error("migration identity changed");
      return result;
    },
    async setCommandApprovalMode(
      mode: CommandApprovalMode,
    ): Promise<RuntimeCommandSettingsSummary> {
      return privateRuntimeCommandSettings(
        resultObject(await call("client.command.approval.mode.set", { mode }))["settings"],
      );
    },
    async revokeCommandGrant(grantId: string): Promise<RuntimeCommandSettingsSummary> {
      const value = resultObject(await call("client.command.grant.revoke", { grantId }));
      if (value["revoked"] !== true)
        throw new Error("command grant revocation was not acknowledged");
      return privateRuntimeCommandSettings(value["settings"]);
    },
    async getSessionOriginal(submissionId: string, effectId: string): Promise<ControlObject> {
      const value = wireParams(
        await call("client.session.original.get", { submissionId, effectId }),
      );
      const captureFields =
        value["captureStatus"] === "partial" && value["storageLimitBytes"] === 65536 ? 2 : 0;
      if (
        (value["status"] === "unavailable" && Object.keys(value).length === 1) ||
        (value["status"] === "expired" && Object.keys(value).length === 1 + captureFields)
      )
        return value;
      const reference = resultObject(value["reference"]);
      if (
        value["status"] !== "available" ||
        Object.keys(value).length !== 6 + captureFields ||
        typeof value["text"] !== "string" ||
        Buffer.byteLength(value["text"], "utf8") > 8192 ||
        typeof value["truncated"] !== "boolean" ||
        typeof value["totalBytes"] !== "number" ||
        !Number.isSafeInteger(value["totalBytes"]) ||
        value["totalBytes"] < Buffer.byteLength(value["text"], "utf8") ||
        Object.keys(reference).length !== 2 ||
        reference["submissionId"] !== submissionId ||
        reference["effectId"] !== effectId ||
        !record(value["origin"])
      )
        throw new Error("private runtime returned invalid retained original");
      return value;
    },
    async getSessionOriginalRange(
      submissionId: string,
      effectId: string,
      offset: number,
      length: number,
    ): Promise<ControlObject> {
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(length) ||
        length < 1 ||
        length > 8192 ||
        !Number.isSafeInteger(offset + length)
      )
        throw new TypeError("invalid retained-original range");
      const value = wireParams(
        await call("client.session.original.range.get", {
          submissionId,
          effectId,
          offset,
          length,
        }),
      );
      const captureFields =
        value["captureStatus"] === "partial" && value["storageLimitBytes"] === 65536 ? 2 : 0;
      if (
        (value["status"] === "unavailable" && Object.keys(value).length === 1) ||
        (value["status"] === "expired" && Object.keys(value).length === 1 + captureFields)
      )
        return value;
      const reference = resultObject(value["reference"]);
      const base64 = value["base64"];
      const byteLength = value["byteLength"];
      const totalBytes = value["totalBytes"];
      if (
        value["status"] !== "available" ||
        Object.keys(value).length !== 11 + captureFields ||
        value["format"] !== "stored-json" ||
        value["encoding"] !== "base64" ||
        value["offset"] !== offset ||
        typeof base64 !== "string" ||
        base64.length > Math.ceil(length / 3) * 4 ||
        typeof byteLength !== "number" ||
        !Number.isSafeInteger(byteLength) ||
        byteLength < 0 ||
        typeof totalBytes !== "number" ||
        !Number.isSafeInteger(totalBytes) ||
        totalBytes < 2 ||
        totalBytes > 1_048_576 ||
        totalBytes < offset ||
        byteLength !== Math.min(length, totalBytes - offset) ||
        !Number.isSafeInteger(offset + byteLength) ||
        offset + byteLength > totalBytes ||
        (byteLength === 0) !== (offset === totalBytes) ||
        typeof value["partial"] !== "boolean" ||
        typeof value["final"] !== "boolean" ||
        value["partial"] !== (offset !== 0 || offset + byteLength < totalBytes) ||
        value["final"] !== (offset + byteLength === totalBytes) ||
        Object.keys(reference).length !== 2 ||
        reference["submissionId"] !== submissionId ||
        reference["effectId"] !== effectId ||
        !record(value["origin"])
      )
        throw new Error("private runtime returned invalid retained-original range");
      const bytes = Buffer.from(base64, "base64");
      if (bytes.length !== byteLength || bytes.toString("base64") !== base64)
        throw new Error("private runtime returned invalid retained-original range");
      return value;
    },
    async pinSessionOriginal(
      submissionId: string,
      effectId: string,
      pinned: boolean,
    ): Promise<ControlObject> {
      const value = wireParams(
        await call("client.session.original.pin", { submissionId, effectId, pinned }),
      );
      if (
        Object.keys(value).length !== 1 ||
        typeof value["status"] !== "string" ||
        !["pinned", "unpinned", "expired", "unavailable"].includes(value["status"])
      )
        throw new Error("private runtime returned invalid original pin state");
      return value;
    },
    async getSessionOriginalLifetime(
      submissionId: string,
      effectId: string,
    ): Promise<ControlObject> {
      const value = wireParams(
        await call("client.session.original.lifetime.get", { submissionId, effectId }),
      );
      if (
        (value["status"] === "expired" || value["status"] === "unavailable") &&
        Object.keys(value).length === 1
      )
        return value;
      if (
        value["status"] !== "available" ||
        typeof value["pinned"] !== "boolean" ||
        Object.keys(value).length !== 2
      )
        throw new Error("private runtime returned invalid original lifetime");
      return value;
    },
    async getOriginalRetentionSettings() {
      const value = resultObject(await call("client.originals.settings.get", {}));
      if (
        !Number.isSafeInteger(value["revision"]) ||
        (value["revision"] as number) < 0 ||
        !Number.isSafeInteger(value["retentionDays"]) ||
        (value["retentionDays"] as number) < 1 ||
        (value["retentionDays"] as number) > 36500 ||
        Object.keys(value).length !== 2
      )
        throw new Error("private runtime returned invalid original retention settings");
      return {
        revision: value["revision"] as number,
        retentionDays: value["retentionDays"] as number,
      };
    },
    async setOriginalRetentionSettings(
      expectedRevision: number,
      retentionDays: number,
    ): Promise<ControlObject> {
      const value = wireParams(
        await call("client.originals.settings.set", { expectedRevision, retentionDays }),
      );
      if (
        typeof value["status"] !== "string" ||
        !["updated", "conflict"].includes(value["status"]) ||
        !Number.isSafeInteger(value["revision"]) ||
        (value["revision"] as number) < 0 ||
        !Number.isSafeInteger(value["retentionDays"]) ||
        (value["retentionDays"] as number) < 1 ||
        (value["retentionDays"] as number) > 36500 ||
        Object.keys(value).length !== 3
      )
        throw new Error("private runtime returned invalid original retention settings");
      return value;
    },
    async getSessionContributors(
      profileId: string,
      submissionId: string,
    ): Promise<ContributorReadback> {
      const contributors = parseContributorReadback(
        await call("client.session.contributors.get", { profileId, submissionId }),
      );
      if (
        !contributors ||
        contributors.profileId !== profileId ||
        contributors.submissionId !== submissionId
      )
        throw new Error("private runtime returned invalid session contributors");
      return contributors;
    },
    async pageSavedSessionRequests(identity, cursor): Promise<SavedSessionRequestPage> {
      const requested = identity && {
        runtimeId: identity.runtimeId,
        historyId: identity.historyId,
        sessionId: identity.sessionId,
      };
      if (
        !parseSavedSessionRequestPage({
          identity: requested,
          profileId: requested?.sessionId,
          requests: [],
          cursor: cursor ?? "initial",
          nextCursor: null,
          metadataTiming: "current-records",
        })
      )
        throw new TypeError("invalid saved request page selection");
      let value: unknown;
      try {
        value = await call("client.session.usage.requests.page", {
          profileId: requested.sessionId,
          ...(cursor === undefined ? {} : { cursor }),
        });
      } catch {
        throw new Error("saved request pages unavailable");
      }
      const page = parseSavedSessionRequestPage(value);
      if (
        !page ||
        page.identity.runtimeId !== requested.runtimeId ||
        page.identity.historyId !== requested.historyId ||
        page.identity.sessionId !== requested.sessionId ||
        page.profileId !== requested.sessionId ||
        (cursor !== undefined && page.cursor !== cursor)
      )
        throw new Error("private runtime returned invalid saved request page");
      return page;
    },
    async getSavedSessionRequests(profileId: string): Promise<SavedSessionRequests> {
      const catalog = parseSavedSessionRequests(
        await call("client.session.usage.requests.list", { profileId }),
      );
      if (!catalog || catalog.profileId !== profileId)
        throw new Error("private runtime returned invalid saved session requests");
      return catalog;
    },
    async getSessionUsage(profileId: string, submissionId: string): Promise<UsageReadback> {
      const usage = parseUsageReadback(
        await call("client.session.usage.get", { profileId, submissionId }),
      );
      if (!usage || usage.profileId !== profileId || usage.submissionId !== submissionId)
        throw new Error("private runtime returned invalid session usage");
      return usage;
    },
    async getCommandState(): Promise<PrivateRuntimeCommandState> {
      return privateRuntimeCommandState(await call("client.command.state.get", {}));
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

function parseSideAnswer(result: Record<string, unknown>): SideAnswer {
  const usage = parseSideUsage(result["usage"]);
  if (result["status"] === "answered" && typeof result["text"] === "string")
    return { status: "answered", text: result["text"], ...(usage ? { usage } : {}) };
  if (result["status"] === "cancelled") return { status: "cancelled" };
  if (result["status"] === "failed" && typeof result["reason"] === "string")
    return { status: "failed", reason: result["reason"], ...(usage ? { usage } : {}) };
  throw new Error("invalid side answer");
}

/** A side question's usage receipt; anything off-shape is dropped rather than shown wrong. */
function parseSideUsage(value: unknown): SideUsage | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const fields = value as Record<string, unknown>;
  const count = (field: string): number | null => {
    const item = fields[field];
    return typeof item === "number" && Number.isFinite(item) && item >= 0 ? item : null;
  };
  return {
    inputTokens: count("inputTokens"),
    outputTokens: count("outputTokens"),
    totalTokens: count("totalTokens"),
    costUsd: count("costUsd"),
  };
}

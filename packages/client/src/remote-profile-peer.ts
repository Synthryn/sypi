import { type PluginConsentTarget } from "../../runtime/src/plugins/dispatch-effects.ts";
import type { SessionHistoryPage } from "../../runtime/src/sessions/history-page.ts";
import type {
  SessionMetadata,
  SessionCatalogPage,
  SessionCatalogQuery,
  SessionMetadataResult,
  SessionMetadataValues,
  ContextBlock,
  ContextDropResult,
  SessionDeleteResult,
} from "../../protocol/src/session-catalog.ts";
import type { SessionForkLink, SessionForkResult } from "../../protocol/src/session-fork.ts";
import type { SessionPackResult, SessionUnpackResult } from "../../protocol/src/session-pack.ts";
import type { McpConnectionStatus } from "../../runtime/src/mcp/connection-runtime.ts";
import type { McpOAuthChallenge, McpOAuthView } from "../../runtime/src/mcp/oauth.ts";
import type { McpProjectFileView } from "../../runtime/src/mcp/project-file.ts";
import type { ModelControls } from "../../protocol/src/model-controls.ts";
import type { PluginSelector } from "../../protocol/src/plugin-customization-contract.ts";
import type {
  ProviderAuthRequest,
  ProviderAuthResult,
} from "../../protocol/src/provider-auth-contract.ts";
import type { UnattendedRuns } from "../../runtime/src/profiles/unattended.ts";
import type { PluginOrderEntry } from "../../runtime/src/profiles/plugin-order.ts";
import type { ProfilePluginSettings } from "../../runtime/src/profiles/plugin-packages.ts";
import type { ContextReadback, CompactionChoice } from "../../runtime/src/context/compaction.ts";
import type { PruneReport, PruneRequest } from "../../runtime/src/context/prune.ts";
import type { SideAnswer } from "../../runtime/src/service/side-question.ts";
import type { ContextDecisionTarget } from "../../runtime/src/service/context-control.ts";
import type { ContextSettings } from "../../runtime/src/profiles/context-settings.ts";
import type {
  AuthoritySnapshot,
  GrantRecord,
  GrantScope,
  GrantSelector,
} from "../../runtime/src/permissions/grants.ts";
import type {
  ApprovalOffers,
  GrantDecision,
  Starter,
  StarterOffer,
} from "../../runtime/src/service/grants.ts";

import type { McpContextApproval } from "../../runtime/src/mcp/context-consent.ts";
import type {
  McpContextPage,
  McpContextRequest,
  McpContextResult,
  McpContextReference,
  McpContextOriginal,
} from "../../protocol/src/mcp-context.ts";
import type { RecordedAdmissionPage } from "../../runtime/src/sessions/recorded-admissions.ts";
import type { RecordedMessagePage } from "../../runtime/src/sessions/recorded-messages.ts";
import type { RecordedMessageSearchPage } from "../../runtime/src/sessions/recorded-message-search.ts";
import type { RecordedSessionFilterPage } from "../../runtime/src/sessions/recorded-session-filters.ts";
import type { SessionFilter } from "../../runtime/src/storage/session-filter-pages.ts";
import type { RecordedTurnPage } from "../../runtime/src/sessions/recorded-turns.ts";
import type { RecordedReplyPreview } from "../../runtime/src/sessions/recorded-reply.ts";
import type { ContributorReadback } from "../../runtime/src/usage/contributors.ts";
import type { UsageReadback } from "../../runtime/src/usage/reported.ts";
import type {
  SavedSessionRequestPage,
  SavedSessionRequests,
} from "../../runtime/src/usage/saved-requests.ts";
import type {
  PortableCoreProfile,
  ProfileTransferPreview,
  ProfileTransferWarning,
} from "../../runtime/src/profiles/import-export.ts";
import type {
  EffectiveMcpSettings,
  McpServerSetting,
  McpSettingsMutation,
  McpSettingsScope,
} from "../../runtime/src/mcp/settings.ts";
import type { EventHistoryIdentity } from "../../protocol/src/event-contract.ts";
import type { PrivateNextDestination } from "../../protocol/src/provider-destination.ts";
import type { ControlObject } from "../../protocol/src/session-contract.ts";
import type {
  PrivateRuntimeApproval,
  PrivateRuntimeCommandApprovalTarget,
  PrivateRuntimeCommandState,
  PrivateRuntimeProfileSummary,
  PrivateRuntimeProviderBindingSummary,
} from "../../runtime/src/service/application/types.ts";
import type {
  CommandApprovalMode,
  RuntimeCommandSettingsSummary,
} from "../../runtime/src/sessions/command-execution.ts";
import type { ExecutionIdentity } from "../../protocol/src/handshake-contract.ts";
import type {
  PrivateSavedSidebarRead,
  ProfileDraftAuthReferencesDetachResult,
  GuardedReply,
  PrivateProfileDraftGuard,
  PrivateProfileEditorState,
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
  ProfileDraftSkillsFollowResult,
  ProfileDraftSkillsFreezeResult,
  ProfileDraftSkillsDetachResult,
  ProfileDraftSaveResult,
} from "../../runtime/src/profiles/drafts/types.ts";
import type {
  AppearanceSettingName,
  OptionalAppearanceSettings,
  SidebarLayoutV1,
} from "../../runtime/src/profiles/appearance-settings.ts";
import type { ProfileDefinition, ResolvedProfile } from "../../runtime/src/profiles/resolve.ts";
import type { PrivateLocalConnection } from "./local-connection.ts";
import type { RuntimeClientSnapshot } from "./snapshot.ts";
import { pluginManagementMethods, type PluginManagementPeer } from "./plugins.ts";
import type { RemoteActiveStopTarget } from "./remote-profile-peer/queue-wire.ts";
import type {
  RemoteSkillSettings,
  RemoteSkillSettingsLayer,
  RemoteSkillSettingsMutation,
} from "./remote-profile-peer/skills-wire.ts";
import type { DisplayedGrantChoice, McpApproval } from "./remote-profile-peer/approval-wire.ts";
import { type CachedProfileView, installPeerState } from "./remote-profile-peer/peer-state.ts";
import type { PeerContext } from "./remote-profile-peer/peer-context.ts";
import { installRpcCall } from "./remote-profile-peer/rpc-call.ts";
import { installProfileViews } from "./remote-profile-peer/profile-views.ts";
import { installSavedSidebar } from "./remote-profile-peer/saved-sidebar.ts";
import { installWorkspaceView } from "./remote-profile-peer/workspace-view.ts";
import { queueMethods } from "./remote-profile-peer/queue-methods.ts";
import { workspaceMethods } from "./remote-profile-peer/workspace-methods.ts";
import { profileEditorMethods } from "./remote-profile-peer/profile-editor-methods.ts";
import { historyMethods } from "./remote-profile-peer/history-methods.ts";
import { providerMethods } from "./remote-profile-peer/provider-methods.ts";
import { contextMethods } from "./remote-profile-peer/context-methods.ts";
import { skillsMethods } from "./remote-profile-peer/skills-methods.ts";
import { mcpContextMethods } from "./remote-profile-peer/mcp-context-methods.ts";
import { mcpMethods } from "./remote-profile-peer/mcp-methods.ts";
import { draftMethods } from "./remote-profile-peer/draft-methods.ts";
import { instructionMethods } from "./remote-profile-peer/instruction-methods.ts";
import { profileLifecycleMethods } from "./remote-profile-peer/profile-lifecycle-methods.ts";
import { approvalMethods } from "./remote-profile-peer/approval-methods.ts";
import { originalMethods } from "./remote-profile-peer/original-methods.ts";

export type PluginApproval = PluginConsentTarget["target"];
export interface ProfileGrants extends AuthoritySnapshot {
  profileId: string;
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
  /** Erase one stored session; refused for the session being served. */
  deleteSession?(sessionId: string): Promise<SessionDeleteResult>;
  /** How many private sessions are left in this folder that no open window uses. */
  countLeftPrivateSessions?(): Promise<number>;
  /** The blocks of the served session's conversation with sizes; see `ContextBlock`. */
  getContextBlocks?(): Promise<readonly ContextBlock[]>;
  /** Leave the completed turn `turnId`, or with no id every completed turn, out of future requests. */
  dropContext?(turnId?: string): Promise<ContextDropResult>;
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
  /** What each saved turn of a stored session asked and which tools finished in it; reads, never replays. */
  pageRecordedTurns?(identity: EventHistoryIdentity): Promise<RecordedTurnPage>;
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
  /** Connect the servers an editor attached to one ACP session; they live until `detachAcpMcp` or the session's connection ends. */
  attachAcpMcp(
    profileId: string,
    sessionId: string,
    servers: readonly unknown[],
    stdioApproved: readonly string[],
  ): Promise<{ connected: string[]; failed: { name: string; error: string }[] }>;
  detachAcpMcp(sessionId: string): Promise<void>;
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
  /** The servers the workspace's `.mcp.json` lists (nothing is saved unless `mcp.readProjectFile` is `on`). */
  listMcpProjectFile(profileId: string): Promise<McpProjectFileView>;
  /** Saves one listed server, disabled, once the person approved its exact command. */
  approveMcpProjectFile(profileId: string, id: string, digest: string): Promise<void>;
  /** Values of a remote server's declared extra headers; the runtime never returns them. */
  setMcpHeaderValue(
    profileId: string,
    serverId: string,
    name: string,
    value: string,
  ): Promise<void>;
  clearMcpHeaderValue(profileId: string, serverId: string, name: string): Promise<void>;
  getMcpHeaderStatus(profileId: string, serverId: string, name: string): Promise<boolean>;
  /**
   * `directory`, on a connection's first open, binds its window to that folder; another folder later is
   * refused. Without it the window works in the folder the runtime was started in.
   */
  openWorkspace(directory?: string): Promise<RemoteWorkspaceSnapshot>;
  /** With `whileIdle` the runtime refuses the switch while a run or shell command is active. */
  selectProfile(
    profileId: string,
    options?: { whileIdle?: boolean },
  ): Promise<RemoteWorkspaceSnapshot>;
  /** Starts a new, empty session under `profileId` and makes it the selected one. */
  createSession(
    profileId: string,
    options?: { whileIdle?: boolean },
  ): Promise<RemoteWorkspaceSnapshot>;
  /** Makes the existing session `sessionId` the selected one, under the profile it is homed on. */
  openSession(
    sessionId: string,
    options?: { whileIdle?: boolean },
  ): Promise<RemoteWorkspaceSnapshot>;
  /** The selected session as the last snapshot described it. */
  selectedSession(): RuntimeClientSnapshot["session"] | undefined;
  /** Where the selected session's next message goes; unlike a profile view, it honours the session's own model. */
  sessionDestination(): PrivateNextDestination | undefined;
  /** Gives the session its own model; the profile's default is untouched. The next message uses it. */
  selectSessionModel(
    sessionId: string,
    credentialReference: string,
    modelReference: string,
    controls?: ModelControls,
  ): Promise<RemoteWorkspaceSnapshot>;
  /** Saves the session's own model as its profile's default; the session keeps it too. */
  saveSessionModelDefault(sessionId: string): Promise<RemoteWorkspaceSnapshot>;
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
  getContextState(sessionId: string): Promise<ContextReadback | null>;
  decideContextConsent(target: ContextDecisionTarget, choice: CompactionChoice): Promise<void>;
  /**
   * Compact the open session's conversation before its next request, following `instructions`; the
   * person's explicit ask, so no consent prompt follows. `cancel` withdraws a request not yet used.
   */
  requestCompaction(
    sessionId: string,
    request: {
      readonly instructions?: string;
      readonly cancel?: boolean;
      /** `shake` trims old tool results locally instead of summarizing; no model call. */
      readonly method?: "shake";
    },
  ): Promise<boolean>;
  /**
   * Drop tool results from the open session's model requests, never from the stored conversation or
   * the stored originals: `keep-last` keeps the newest `count`, `older-than` drops results from
   * `turns` or more user messages back, `ids` drops the named ones. `dryRun` only reports. The
   * report lists what was dropped (or would be), what was skipped and the estimated tokens saved,
   * chosen from what the session's last request carried. `restore` sends dropped results again
   * (every one when none are named) and returns the ids it restored.
   */
  pruneContext(
    sessionId: string,
    request: PruneRequest | { readonly mode: "restore"; readonly effectIds?: readonly string[] },
    options?: { readonly dryRun?: boolean },
  ): Promise<PruneReport | { readonly mode: "restore"; readonly restored: readonly string[] }>;
  /**
   * One question to the open session's profile model on a thread of its own: nothing is read from or
   * written to the conversation. Resolves once answered, refused or cancelled with `cancelSide`.
   */
  askSide(
    sessionId: string,
    askId: string,
    question: string,
    context?: string,
  ): Promise<SideAnswer>;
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
  /** Names and estimated token cost of the tools the profile offers the model, built-in and plugin. */
  previewTools?(profileId: string): Promise<ControlObject>;
  getPluginSettings?(profileId: string): Promise<readonly ProfilePluginSettings[]>;
  /** The settings last saved for the profile; opens no draft and changes nothing the editor holds. */
  getSavedPluginSettings?(profileId: string): Promise<readonly ProfilePluginSettings[]>;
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
  /** Save what scheduled and heartbeat runs may do unattended, by itself: other unsaved draft edits stay unsaved. Only this person's client has the call. */
  setUnattendedRuns?(profileId: string, unattended: UnattendedRuns): Promise<void>;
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
   * into a new session of the same home profile and names it; see `client.session.fork`.
   */
  forkSession(request: {
    readonly excerptChars: number;
    readonly messageId?: string;
    /** The library title of the new session. */
    readonly title?: string;
  }): Promise<SessionForkResult>;
  /** Writes a session as a pack file at an absolute `path`; see `client.session.pack`. */
  packSession(request: {
    readonly sessionId: string;
    readonly path: string;
    readonly includeFiles: boolean;
    readonly maxBytes: number;
  }): Promise<SessionPackResult>;
  /** Reads a pack file: only reports what it holds unless `apply`, which imports it; see `client.session.unpack`. */
  unpackSession(request: {
    readonly path: string;
    readonly maxBytes: number;
    readonly apply: boolean;
    /** The file is another product's conversation, not a pack. */
    readonly history?: boolean;
  }): Promise<SessionUnpackResult>;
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
    sessionId: string,
    askId: string,
    request: { instructions: string; material: string; role: string },
  ): Promise<SideAnswer>;
  /** Creates a session of the same home profile as a handoff from the active one and names it. */
  linkHandoff(request: { excerpt: string }): Promise<{ readonly sessionId: string }>;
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
  /** Tells the model, with the denial of the waiting command `approvalId`, what to do instead. */
  noteCommandDenial(approvalId: string, note: string): Promise<void>;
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
  getSessionUsage(sessionId: string, submissionId: string): Promise<UsageReadback>;
  getSavedSessionRequests?(sessionId: string): Promise<SavedSessionRequests>;
  pageSavedSessionRequests?(
    identity: EventHistoryIdentity,
    cursor?: string,
  ): Promise<SavedSessionRequestPage>;
  getSessionContributors(sessionId: string, submissionId: string): Promise<ContributorReadback>;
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
export function createRemoteProfilePeer(
  connection: PrivateLocalConnection,
): RemoteProfilePeerWithTransfer {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the install* calls below assign every other field before the peer is used
  const ctx = { connection } as PeerContext;
  installPeerState(ctx);
  installRpcCall(ctx);
  installProfileViews(ctx);
  installSavedSidebar(ctx);
  installWorkspaceView(ctx);
  return {
    ...pluginManagementMethods(ctx.call),
    ...queueMethods(ctx),
    ...workspaceMethods(ctx),
    ...profileEditorMethods(ctx),
    ...historyMethods(ctx),
    ...providerMethods(ctx),
    ...contextMethods(ctx),
    ...skillsMethods(ctx),
    ...mcpContextMethods(ctx),
    ...mcpMethods(ctx),
    ...draftMethods(ctx),
    ...instructionMethods(ctx),
    ...profileLifecycleMethods(ctx),
    ...approvalMethods(ctx),
    ...originalMethods(ctx),
  };
}

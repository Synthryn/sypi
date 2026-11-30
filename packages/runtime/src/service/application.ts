import { PluginLimitError } from "../plugins/host-state.ts";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";
import { withDefaultChildRoles } from "../profiles/default-child-roles.ts";
import { hostSelectionsOf, withPackageTools } from "../profiles/plugin-tool-selection.ts";
import { isBrowserLogin, isDeviceLogin } from "../providers/registry.ts";
import { RuntimeProvisioner } from "../provisioning/provision.ts";
import { SessionHistoryPages } from "../sessions/history-pages.ts";
import { historyIdentifier, historyMessageIdentifier } from "../sessions/history-page.ts";
import { McpHttpConnectionError } from "../mcp/streamable-http-transport.ts";
import { McpOAuth } from "../mcp/oauth.ts";
import { McpCredentials } from "../mcp/credentials.ts";
import {
  NETWORK_SECRET_SCHEMES,
  NetworkSecrets,
  type NetworkSecretScheme,
} from "../plugins/backends/network-secrets.ts";
import {
  PluginSecrets,
  PLUGIN_SECRET_NAME,
  PLUGIN_SECRET_VALUE,
} from "../plugins/backends/plugin-secrets.ts";
import type { ExecutionIdentity } from "../../../protocol/src/handshake-contract.ts";
import {
  catalogIdentifier,
  catalogSequence,
  prepareSessionCatalogQuery,
  prepareSessionMetadataValues,
  type SessionCatalogQuery,
  type SessionMetadataValues,
} from "../../../protocol/src/session-catalog.ts";
import {
  debitContinuationAllowance,
  revokeContinuationAllowance,
} from "../plugins/continuation-allowance.ts";
import { askContinuationConsent } from "./continuation-consent.ts";
import { bindRequestTransforms, takeRequestRefusal } from "../plugins/request-transforms.ts";
import { bindResultProjection } from "../plugins/result-projection.ts";
import { withModelControls, providerFamily } from "../providers/_shared/model-controls.ts";
import {
  validateModelControls,
  type ModelControls,
  type ModelRole,
} from "../../../protocol/src/model-controls.ts";
import type { SubscriptionUsage } from "../../../protocol/src/subscription-usage.ts";
import type {
  ChildRoleBinding,
  HostChildWork,
  ChildUsage,
  ChildWorkSnapshot,
  ChildWorkStatus,
} from "../../../protocol/src/child-work-contract.ts";
import { RuntimeChildWork } from "../sessions/child-work.ts";
import { reapStaleSessions, sessionRegistryDirectory } from "../commands/session-registry.ts";
import {
  ChildWorktrees,
  WorktreeError,
  type ChildWorktreeLeftover,
} from "../sessions/child-worktree.ts";
import { ProviderPermits } from "../sessions/provider-permits.ts";
import { resolveChildWork, resolveFallbacks } from "../profiles/child-work.ts";
import {
  bindingForRole,
  isModelRole,
  parseRoleSetting,
  routeForRole,
  type ModelRoles,
} from "../profiles/model-roles.ts";
import { userImages } from "../sessions/image-parts.ts";
import { openQuitSettings } from "./quit-settings.ts";
import {
  ProviderAccounts,
  API_KEY_PROVIDERS,
  modelSummary,
  providerCatalogue,
} from "./provider-accounts.ts";
import { parseProviderAuthRequest } from "../../../protocol/src/provider-auth-contract.ts";
import {
  isPluginHostSelections,
  isPluginSlotSelections,
} from "../../../protocol/src/plugin-customization-contract.ts";
import { isPluginExecutionOrder, resolvePluginExecutionOrder } from "../profiles/plugin-order.ts";
import {
  workspaceModelSelection,
  workspaceProfileSelection,
} from "../profiles/workspace-selection.ts";
import { describeRejection, describeTransportFailure } from "./provider-failure.ts";
import { createContextControl } from "./context-control.ts";
import { askSide } from "./side-question.ts";
import { modelContextLimits, type ModelContextLimits } from "../context/capacity.ts";
import { loadRuleFiles, parseRuleFileSetting, withRuleFiles } from "../context/rule-files.ts";
import { withDirectories } from "../context/added-directories.ts";
import {
  addWorkspaceDirectory,
  broadRoots,
  openWorkspaceDirectories,
} from "../context/workspace-directories.ts";
import { resolveAddedRoots } from "../tools/added-roots.ts";
import { MAX_FORK_EXCERPT } from "../../../protocol/src/session-fork.ts";
import { forkSession, linkHandoff } from "./session-fork.ts";
import {
  DEFAULT_CONTEXT_SETTINGS,
  contextSettings,
  requestBudget,
} from "../profiles/context-settings.ts";
import { handoffTool } from "../plugins/handoff.ts";
import { selectPluginTools, type SelectedModelTool } from "../plugins/tools.ts";
import { resolvePluginCustomization } from "../profiles/customization.ts";
import {
  profilePluginPackages,
  profilePluginSettings,
  isProfilePluginSettings,
} from "../profiles/plugin-packages.ts";
import { isDeepStrictEqual } from "node:util";
import {
  createGrantRoutes,
  createGrantService,
  commandConsentSelectors,
  fileConsentSelectors,
  GRANT_ROUTES,
  type StarterOffer,
  type GrantEnforcement,
} from "./grants.ts";
import { sanitizeCommandOutput, type CommandAction } from "../commands/command-review.ts";
import { commandApprovalSummary } from "../commands/command-summary.ts";
import {
  validateGrantSelector,
  type GrantSelector,
  type GrantScope,
} from "../permissions/grants.ts";
import { captureSelectedMcpTools, type SelectedMcpTool } from "../agent/file-turn-core.ts";
import { configureRunTools, inFlightKey, RunTools, runToolsFor } from "../agent/run-tools.ts";
import type { AskAnswer } from "../tools/ask.ts";
import { Redactor } from "../redaction/redactor.ts";
import { approvalPreview, type ApprovalPreview } from "./approval-preview.ts";
import { ApprovalReviews } from "./approval-review.ts";
import { TodoStore, todoSessionKey } from "../tools/todo.ts";
import { createPluginRuntime } from "../plugins/runtime.ts";
import type { PluginHostServices, PluginSessionIdentity } from "../plugins/host-services.ts";
import type { ChannelDelivery, ChannelRecord } from "../plugins/channels.ts";
import { parseToolDeadlinePolicy } from "../plugins/tool-deadlines.ts";
import { PrivateNetworkDestinations } from "../plugins/backends/destinations.ts";
import { consentMcpTools, type McpConsentTarget } from "../mcp/tool-consent.ts";
import type { McpContextConsentTarget } from "../mcp/context-consent.ts";
import {
  executeMcpContextOperation,
  readMcpContextOriginal,
  mcpContextScope,
  type SelectedMcpContext,
} from "../mcp/context-operation.ts";
import {
  parseMcpContextRequest,
  parseMcpContextReference,
  type McpContextRequest,
  type McpContextReference,
} from "../../../protocol/src/mcp-context.ts";
import {
  createOriginalStore,
  createOriginalCollector,
  isExpiredOriginal,
} from "../artifacts/originals.ts";
import {
  originalRetentionSettings,
  setOriginalRetentionSettings,
  retentionDays,
} from "../artifacts/retention.ts";
import { parseRecordedAdmissionPage } from "../sessions/recorded-admissions.ts";
import {
  parseRecordedMessagePage,
  type RecordedMessagePage,
} from "../sessions/recorded-messages.ts";
import { parseRecordedMessageSearchPage } from "../sessions/recorded-message-search.ts";
import { parseRecordedSessionFilterPage } from "../sessions/recorded-session-filters.ts";
import {
  parseRecordedReplyPreview,
  type RecordedReplyPreview,
} from "../sessions/recorded-reply.ts";
import { readReportedModels } from "../providers/_shared/model-catalogue.ts";
import {
  openContributorReceiptStore,
  readSubmissionContributors,
  type ContributorReceiptStore,
} from "../storage/contributor-receipts.ts";
import type { ContributorObservation } from "../usage/contributors.ts";
import {
  openUsageReceiptStore,
  readSubmissionUsage,
  type UsageReceiptStore,
} from "../storage/usage-receipts.ts";
import { neutralUsage, type UsageProvider, type UsageObservation } from "../usage/reported.ts";
import { parseSavedSessionRequestPage, savedSessionRequests } from "../usage/saved-requests.ts";
import { isConversationSearchQuery } from "../storage/conversation-search.ts";
import { interleaveRounds } from "./round-entries.ts";
import { parseSessionFilter } from "../storage/session-filter-pages.ts";
import {
  INITIAL_REQUEST_ID,
  CONTINUATION_REQUEST_ID,
  LOOP_REQUEST_PREFIX as RESPONSES_REQUEST_PREFIX,
  toolDefinitionsWithDescriptions,
} from "../agent/file-turn.ts";
import { LOOP_REQUEST_PREFIX as MESSAGES_REQUEST_PREFIX } from "../agent/messages-file-turn.ts";
import { LOOP_REQUEST_PREFIX as GENERATE_REQUEST_PREFIX } from "../agent/generate-content-file-turn.ts";
import { LOOP_REQUEST_PREFIX as BEDROCK_REQUEST_PREFIX } from "../agent/bedrock-file-turn.ts";
import { LOOP_REQUEST_PREFIX as CHAT_REQUEST_PREFIX } from "../agent/chat-completions-file-turn.ts";
import {
  exportCoreProfile,
  previewCoreProfileImport,
  importedCoreProfileSections,
} from "../profiles/import-export.ts";
import {
  McpSettingsStore,
  resolveEffectiveMcpSettings,
  type McpSettingsTarget,
} from "../mcp/settings.ts";
import { McpConnectionRuntime } from "../mcp/connection-runtime.ts";
import { RuntimeSubmissionAdmission } from "../sessions/admission.ts";
import type { OwnedSession } from "../commands/process-runner.ts";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import {
  replayEventProjection,
  MAX_PROJECTION_ENTRIES,
  type EventHistoryIdentity,
  type EventProjection,
  type EventEnvelope,
  type LifecycleEvent,
  type TodoPhase,
} from "../../../protocol/src/event-contract.ts";
import {
  isDisplayableProviderModelIdentifier,
  type PrivateNextDestination,
} from "../../../protocol/src/provider-destination.ts";
import {
  encodeRpcNotification,
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
  type RpcCallEnvelope,
  type RpcEnvelope,
  type RpcParams,
} from "../../../protocol/src/rpc-envelope.ts";
import {
  parseControlFrame,
  parseControlValue,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import {
  type ProfileDraftCatalog,
  type ProfileAdmissionSnapshot,
  type PrivateSavedSidebarRead,
  parsePrivateProfileDraftGuard,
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
  type ProfileDraftCopyResult,
  type ProfileDraftCreateResult,
  type ProfileDraftNameResult,
  type ProfileDraftSaveResult,
} from "../profiles/drafts.ts";
import {
  APPEARANCE_COLOR_ROLES,
  OPTIONAL_APPEARANCE_SCHEMA_FIELDS,
  parseAppearanceSettingsPatch,
  validateSidebarLayout,
} from "../profiles/appearance-settings.ts";
import { openPrivateProfileCatalog } from "../profiles/private-store.ts";
import {
  REMOVE,
  type ProfileDefinition,
  type PatchValue,
  type ResolvedProfile,
  type SectionSchemas,
} from "../profiles/resolve.ts";
import {
  startPrivateLocalService,
  type PrivateLocalPrincipal,
  type PrivateLocalService,
} from "./local-service.ts";
import {
  MAX_JOURNAL_DISCOVERY_RESULTS,
  openJournal,
  type Journal,
  type PrivateJournal,
  type JournalQueueReceipt,
  type JournalScope,
  type JournalApprovalReceipt,
  type ConversationScope,
  type JournalDiscoveryBatch,
} from "../storage/journal.ts";
import {
  BLOCKED_SESSION_TITLE,
  REQUEST_REFUSED_TITLE,
  TURN_LIMIT_TITLE,
} from "../../../protocol/src/blocked-session.ts";
import {
  openSessionViewStore,
  type SavedSessionView,
  type SavedMarker,
  type SessionViewFailure,
  type SessionViewStore,
} from "../storage/session-views.ts";
import {
  RuntimeFileExecutionOwner,
  type CapturedSubmissionConfiguration,
} from "../sessions/file-execution.ts";
import {
  canonicalSkillProjectIdentity,
  resolveEffectiveSkillSettings,
  SkillSettingsStore,
  validateSkillIds,
} from "../skills/settings.ts";
import { discoverSkillMetadata } from "../skills/discovery.ts";
import {
  projectRuntimeCommandResult,
  RuntimeCommandExecutionOwner,
  type RuntimeCommandApprovalPrompt,
  type RuntimeCommandPolicy,
  type RuntimeCommandSettingsSummary,
  type RuntimeCommandApprovalOptions,
} from "../sessions/command-execution.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
  type ClientSubmitResult,
  type TrustedClientSubmitContext,
} from "../sessions/client-submit.ts";
import { resolveAttachments } from "../sessions/attachments.ts";
import { displayText } from "../sessions/user-context.ts";
import {
  clearRunEditFormat,
  editToolDescription,
  type EditFormatPolicy,
  parseEditFormatPolicy,
  resolveEditFormat,
  setRunEditFormat,
} from "../tools/edit-formats/index.ts";
import { MAX_SHELL_COMMAND, placeUserCommands, UserShellLog } from "../sessions/user-shell.ts";
import {
  pluginToolLabel,
  readableOutput,
  retainedCall,
  type RetainedCall,
} from "../sessions/retained-call.ts";
import {
  captureFileToolDescriptions,
  type FileToolDescriptions,
} from "../context/tool-descriptions.ts";
import {
  composeInstructions,
  appendAdmittedUserMessage,
  completeRefusedConversationIfSafe,
  registerPrivateConversationOrigin,
} from "../context/request-context.ts";
import {
  createRuntimeClientPeer,
  type ClientTurnDisplayResult,
  type ClientTurnProgress,
  type ClientTurnUsage,
} from "../sessions/client-turn-peer.ts";
import {
  retainedSearchOriginal,
  retainedWorkspaceSearchOriginal,
  retainedFileReadOriginal,
  retainedFileEditOriginal,
  type ManagedFileApprovalRequest,
  type ManagedFileOwnerPort,
  type ManagedFileSelected,
  type ManagedFileUserPolicy,
  type ManagedFileWriteApprovalRequest,
} from "../tools/managed-files.ts";
import type { GenerateContentSelection } from "../providers/_dialects/generate-content.ts";
import type { MessagesSelection } from "../providers/_dialects/messages.ts";
import type { BedrockConverseSelection } from "../providers/amazon-bedrock/converse.ts";
import {
  captureAzureResponsesResourceHost,
  captureMetaResponsesOptions,
  type ResponsesSelection,
} from "../providers/_dialects/responses.ts";
import { reflectsSelectedCredential } from "../providers/_shared/safe-progress.ts";
import {
  captureChatCompletionsOptions,
  validateChatCompletionsOptionsForModel,
  type ChatCompletionsOptions,
  type ChatCompletionsSelection,
} from "../providers/_dialects/chat-completions-request.ts";

import type {
  PluginCommandDispatcher,
  PluginPresentationBackend,
  PluginConsentTarget,
} from "../plugins/dispatch.ts";
import type { PluginEventPublisher, CommittedPluginEvent } from "../plugins/hooks.ts";
import { committedMessage } from "../plugins/committed-text.ts";
import type { GenerationLease } from "../plugins/generations.ts";
import type { EffectCapability, EffectBackendContext } from "../plugins/effects.ts";
import type {
  PluginObserverPhase,
  PluginObserverInput,
  PluginModelUsage,
  PluginCommittedMessage,
  PluginToolFinish,
} from "../../../protocol/src/plugin-hooks-contract.ts";
import type {
  ContributionReference,
  ContributionMode,
} from "../../../protocol/src/plugin-contribution-contract.ts";
import type { PluginHostJson } from "../../../protocol/src/plugin-host-contract.ts";
import { AttachmentContributions, retainContribution } from "./plugin-contributions.ts";
import {
  parsePublicRequest,
  type PublicIdentity,
} from "../../../protocol/src/public-session-contract.ts";
import type { WakeSession } from "../wake/views.ts";
import {
  PrivatePluginManagement,
  PluginApprovalRestorationError,
  type CapturePluginRequestImpact,
  type PluginRequestImpactCapture,
} from "./plugin-management.ts";
import { comparePluginRequests } from "../plugins/request-impact.ts";

const CLIENT_ID = "private-user";
const HISTORY_ID = "private-history-v1";
const MAX_HISTORY_ENTRIES = 32;
const MAX_HISTORY_TEXT = 262_144;
/** Largest conversation text a handoff summary request carries, and the most it may answer with. */
const MAX_HANDOFF_BYTES = 262_144;
const HANDOFF_OUTPUT_TOKENS = 4096;
const DEFAULT_LAST_USER_DETACH_GRACE_MS = 5_000;
export const MAX_LAST_USER_DETACH_GRACE_MS = 60_000;
// Provider capacity is global even though foreground ordering is per session.
const MAX_ACTIVE_SESSIONS = 1;

interface PrivateRuntimeProviderBase {
  readonly label: string;
  readonly credentialReference: string;
  readonly modelReference: string;
  readonly fetcher: typeof fetch;
  readonly toolDescriptions?: FileToolDescriptions;
  readonly contextLimits?: ModelContextLimits;
  readonly subscriptionUsage?: () => SubscriptionUsage | undefined;
}

export type PrivateRuntimeProvider =
  | (PrivateRuntimeProviderBase & {
      readonly kind?: "responses";
      readonly selection: ResponsesSelection;
    })
  | (PrivateRuntimeProviderBase & {
      readonly kind: "xai-responses";
      readonly selection: ResponsesSelection;
    })
  | (PrivateRuntimeProviderBase & {
      readonly kind: "meta-responses";
      readonly selection: ResponsesSelection;
    })
  | (PrivateRuntimeProviderBase & {
      readonly kind: "azure-responses";
      readonly selection: ResponsesSelection;
    })
  | (PrivateRuntimeProviderBase & {
      readonly kind: "messages";
      readonly selection: MessagesSelection;
      readonly maxOutputTokens: number;
    })
  | (PrivateRuntimeProviderBase & {
      readonly kind: "generate-content";
      readonly selection: GenerateContentSelection;
      readonly maxOutputTokens: number;
    })
  | (PrivateRuntimeProviderBase & {
      readonly kind: "bedrock-converse";
      readonly selection: BedrockConverseSelection;
      readonly maxOutputTokens: number;
    })
  | (PrivateRuntimeProviderBase & {
      readonly kind: "chat-completions";
      readonly selection: ChatCompletionsSelection;
    } & ChatCompletionsOptions);

export interface PrivateRuntimeProviderBindingSummary {
  readonly label: string;
  readonly credentialReference: string;
  readonly modelReference: string;
  readonly contextLimits?: ModelContextLimits;
  readonly family?: string;
  readonly model?: string;
  readonly subscriptionUsage?: SubscriptionUsage;
}

type RuntimePeerSelection =
  | { readonly provider: "responses"; readonly selection: ResponsesSelection }
  | {
      readonly provider: "messages";
      readonly selection: MessagesSelection;
      readonly maxOutputTokens: number;
    }
  | {
      readonly provider: "generate-content";
      readonly selection: GenerateContentSelection;
      readonly maxOutputTokens: number;
    }
  | {
      readonly provider: "bedrock-converse";
      readonly selection: BedrockConverseSelection;
      readonly maxOutputTokens: number;
    }
  | ({
      readonly provider: "chat-completions";
      readonly selection: ChatCompletionsSelection;
    } & ChatCompletionsOptions);

export interface PrivateRuntimeApplicationOptions {
  readonly stateDirectory: string;
  readonly workspaceDirectory: string;
  /** Interval between elapsed heartbeats of a running tool, in milliseconds; 0 disables them. */
  readonly toolHeartbeatMs?: number;
  /** Unattended reclamation delay in milliseconds; defaults to 30 seconds. */
  readonly idleTimeoutMs?: number;
  /**
   * How long a run waiting on an approval nobody can see still counts as live work once no
   * client is attached (default 60 minutes; 0 waits for ever). The user's policy replaces it.
   */
  readonly approvalUnattendedMs?: number;
  /** Lets channel packages open `ws:` links to this machine; development builds and tests only, never production. */
  readonly channelLoopbackDevelopment?: boolean;
  readonly skillsSettingsRootDirectory?: string;
  readonly mcpSettingsRootDirectory?: string;
  readonly originalRetentionClock?: () => number;
  readonly lastUserDetach?: "continue" | "stop";
  readonly lastUserDetachGraceMs?: number;
  readonly provider?: PrivateRuntimeProvider;
  readonly additionalProviders?: readonly PrivateRuntimeProvider[];
  readonly grants?: ManagedFileUserPolicy["grants"];
  /** Trusted, process-local Skill selection supplied by the headless CLI only. */
  readonly selectedSkillIds?: readonly string[];
  readonly commandPolicy?: RuntimeCommandPolicy;
  readonly selectMcpTools?: (
    context: Parameters<
      NonNullable<Parameters<typeof createRuntimeClientPeer>[0]["selectMcpTools"]>
    >[0],
  ) => readonly SelectedMcpTool[];
  readonly pluginManagement?: PrivatePluginManagement;
  readonly pluginRoute?: {
    readonly dispatcher: PluginCommandDispatcher;
    readonly events: PluginEventPublisher;
    bindConsent?(
      grants: GrantEnforcement,
      request: (target: PluginConsentTarget, context: EffectBackendContext) => Promise<boolean>,
    ): void;
    readonly contributions?: {
      readonly presentation: PluginPresentationBackend;
      readonly mode: ContributionMode;
    };
    authenticateAttachment(
      connectionId: string,
      attachmentId: string,
      identity: EventHistoryIdentity,
    ): boolean;
    permissions(profile: ResolvedProfile): readonly EffectCapability[];
    holds?(
      profileId: string,
      pkg: { readonly origin: string; readonly id: string },
      capability: EffectCapability,
    ): boolean;
  };
}

export interface PrivateRuntimeProfileSummary {
  readonly id: string;
  readonly label: string;
  readonly revision: string;
}

export interface PrivateRuntimeSnapshot {
  readonly onboarding?: "first-run" | "profile-deleted";
  readonly savedSidebar: PrivateSavedSidebarRead;
  readonly selectionRevision?: string;
  readonly queue?: {
    readonly epoch: string;
    readonly cursor: string;
    readonly providerCapacity: 1;
    /** Sessions whose queued messages are held; every other session's queue keeps running. */
    readonly pausedSessions: readonly EventHistoryIdentity[];
    readonly mode: "fifo" | "single-controller";
    readonly controller: string | null;
    readonly approvals: readonly JournalApprovalReceipt[];
    readonly waitingApprovals: readonly {
      readonly approvalId: string;
      readonly target: ControlValue;
    }[];
    readonly children?: readonly ChildWorkStatus[];
    readonly rows: readonly {
      readonly scope: JournalScope;
      readonly admissionSequence: string;
      readonly state: JournalQueueReceipt["state"];
      readonly version: string;
      readonly profileId: string;
      readonly text: string;
    }[];
  };
  readonly frame: string;
  /** The conversation's current todo list, so a client attaching mid-run starts from it. */
  readonly todos?: readonly TodoPhase[];
  /** Questions the model asked that nobody has answered, so a client attaching mid-run shows them. */
  readonly asks?: readonly ControlValue[];
  readonly profile: { readonly id: string; readonly label: string };
  readonly profiles: readonly PrivateRuntimeProfileSummary[];
  readonly transcript: readonly {
    readonly id: string;
    readonly kind: "assistant" | "user" | "tool" | "system";
    /** `running` only for a user shell command still producing output. */
    readonly status: "completed" | "failed" | "cancelled" | "unknown" | "running";
    readonly title: string;
    readonly content: string;
    readonly original?: { readonly submissionId: string; readonly effectId: string };
    readonly canonicalMessage?: true;
    /** The tool's name, when the runtime could read the call back. */
    readonly tool?: string;
    /** The call's arguments as a JSON object string. */
    readonly input?: string;
    /** A command's exit code. */
    readonly exitCode?: number;
    readonly durationMs?: number;
    /** A compaction marker's count of records its summary replaced. */
    readonly replaced?: number;
  }[];
  readonly providerLabel: string;
  readonly nextDestination: PrivateNextDestination;
  readonly pendingApproval?: PrivateRuntimeApproval;
  readonly activeStop?: {
    readonly identity: EventHistoryIdentity;
    readonly submissionId: string;
    readonly execution: SessionContext["execution"];
    readonly status: "active" | "stopping";
  };
}

export interface PrivateRuntimeCommandState {
  readonly settings: RuntimeCommandSettingsSummary;
  readonly pendingApproval?: PrivateRuntimeCommandApproval;
  readonly activeStop?: PrivateRuntimeSnapshot["activeStop"];
}

export interface PrivateRuntimeCommandApproval extends RuntimeCommandApprovalPrompt {
  readonly approvalId: string;
}

export interface PrivateRuntimeCommandApprovalTarget {
  readonly approvalId: string;
  readonly callId: string;
  readonly execution: PrivateRuntimeCommandApproval["execution"];
  readonly binding: string;
}

interface McpContextOperationOwner {
  readonly connectionId: string;
  readonly profileId: string;
  readonly controller: AbortController;
  readonly scope: JournalScope;
}

export interface PrivateRuntimeApplication {
  readonly socketPath: string;
  readonly credentialPaths: PrivateLocalService["credentialPaths"];
  /** Cancels every running turn, parks its approvals durably (no replay) and waits for the dispatches. */
  stopActiveWork(): Promise<void>;
  waitForActiveDispatches(): Promise<void>;
  waitForIdle(): Promise<void>;
  /**
   * The runtime's own connection to its current session and plugin registry, for work that must
   * run with no client attached (plugin wakes). Reading the plugin registry through it is refused
   * until the runtime has loaded its packages.
   * It is not an attached client: it neither holds the runtime up nor counts as a controlling user.
   */
  openWakeSession(): WakeSession;
  close(): Promise<void>;
}

interface SessionContext {
  profile: ProfileDefinition;
  readonly identity: EventHistoryIdentity;
  readonly selectionExecution: SessionContext["execution"];
  snapshotFrame: Uint8Array;
  execution: {
    readonly profileId: string;
    readonly runId: string;
    readonly generation: string;
    readonly configRevision: string;
  };
  readyId: string;
  readonly frames: Uint8Array[];
  projection: EventProjection;
}

/** A map that reports every change, so idle shutdown re-judges when approvals come and go. */
class ChangeNotifyingMap<K, V> extends Map<K, V> {
  readonly #changed: () => void;
  constructor(changed: () => void) {
    super();
    this.#changed = changed;
  }
  override set(key: K, value: V): this {
    super.set(key, value);
    this.#changed();
    return this;
  }
  override delete(key: K): boolean {
    const removed = super.delete(key);
    this.#changed();
    return removed;
  }
}

interface PendingApproval {
  readonly request: RuntimeApprovalRequest;
  readonly replacementDigest: string;
  readonly resolve: (value: ManagedFileApprovalDecision | undefined) => void;
}

interface PendingCommandApproval {
  readonly request: PrivateRuntimeCommandApproval;
  readonly resolve: (value: {
    readonly status: "approved" | "denied";
    readonly binding: string;
  }) => void;
}

interface RuntimeApprovalRequest {
  readonly operation: PrivateRuntimeApprovalOperation;
  readonly principal: PrivateRuntimeApprovalPrincipal;
  readonly target: ManagedFileApprovalRequest | ManagedFileWriteApprovalRequest;
}

interface ManagedFileApprovalDecision {
  readonly approvalId: string;
  readonly approvalBinding: string;
  readonly selected?: ManagedFileSelected;
}

export type PrivateRuntimeApprovalOperation = "read" | "edit" | "create" | "replace";

export interface PrivateRuntimeApprovalPrincipal {
  readonly kind: "model";
  readonly provider:
    | "responses"
    | "messages"
    | "generate-content"
    | "chat-completions"
    | "bedrock-converse";
  readonly model: string;
}

interface PrivateRuntimeStopTarget {
  readonly identity: EventHistoryIdentity;
  readonly submissionId: string;
  readonly execution: SessionContext["execution"];
}

interface ActiveTurn extends PrivateRuntimeStopTarget {
  readonly controller: AbortController;
  readonly connectionId: string;
  readonly sendFrame: (frame: Uint8Array) => boolean;
  readonly session: SessionContext;
  readonly provider: PrivateRuntimeProvider;
}

export interface PrivateRuntimeApproval {
  readonly approvalId: string;
  readonly approvalBinding: string;
  readonly operation?: PrivateRuntimeApprovalOperation;
  readonly principal?: PrivateRuntimeApprovalPrincipal;
  readonly execution: ManagedFileApprovalRequest["execution"];
  readonly grantId: string;
  readonly path: string;
  readonly resourcePath: string;
  readonly expectedRevision: string;
  readonly replacementDigest: string;
  readonly replacement: string;
  /** The change the write would make, masked and bounded; absent for a read or when it cannot be shown. */
  readonly preview?: ApprovalPreview;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return (
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  );
}

function captureProvider(
  provider: PrivateRuntimeProvider | undefined,
): PrivateRuntimeProvider | undefined {
  if (provider === undefined) return undefined;
  if (
    !identifier(provider.label) ||
    !identifier(provider.credentialReference) ||
    !identifier(provider.modelReference)
  ) {
    throw new TypeError("private runtime provider binding metadata is invalid");
  }

  const rawMetaOptions: unknown = Reflect.get(provider.selection, "metaOptions");
  const metaOptions = captureMetaResponsesOptions(rawMetaOptions);
  const rawAzureResourceHost: unknown = Reflect.get(provider.selection, "azureResourceHost");
  const azureResourceHost =
    rawAzureResourceHost === undefined
      ? undefined
      : captureAzureResponsesResourceHost(rawAzureResourceHost);
  if (
    azureResourceHost !== undefined &&
    reflectsSelectedCredential(azureResourceHost, provider.selection.apiKey)
  ) {
    throw new TypeError("Azure Responses resource host must not contain credential bytes");
  }
  const selection = Object.freeze({
    ...provider.selection,
    ...(metaOptions === undefined ? {} : { metaOptions }),
    ...(azureResourceHost === undefined ? {} : { azureResourceHost }),
  });
  const anonymousLocal =
    provider.kind === "chat-completions" &&
    provider.service === "local" &&
    provider.local?.keyed !== true;
  const base = {
    label: provider.label,
    credentialReference: provider.credentialReference,
    modelReference: provider.modelReference,
    selection,
    fetcher: provider.fetcher,
    ...(provider.subscriptionUsage ? { subscriptionUsage: provider.subscriptionUsage } : {}),
    contextLimits: modelContextLimits(provider.contextLimits),
    toolDescriptions: captureFileToolDescriptions(
      provider.toolDescriptions,
      anonymousLocal && selection.apiKey === "" ? "\0" : selection.apiKey,
    ),
  };
  const responsesService: unknown = Reflect.get(selection, "service");
  if (
    responsesService !== undefined &&
    responsesService !== "openai" &&
    responsesService !== "xai" &&
    responsesService !== "meta" &&
    responsesService !== "azure"
  ) {
    throw new TypeError("private Responses service selection is unsupported");
  }
  if (rawMetaOptions !== undefined && responsesService !== "meta") {
    throw new TypeError("Meta Responses options require the Meta service");
  }
  const kind: unknown = Reflect.get(provider, "kind");
  if (rawAzureResourceHost !== undefined && kind !== "azure-responses") {
    throw new TypeError("Azure Responses resource host requires its distinct provider kind");
  }
  if (
    kind !== "chat-completions" &&
    (Reflect.has(provider, "service") ||
      Reflect.has(provider, "thinking") ||
      Reflect.has(provider, "cerebras") ||
      Reflect.has(provider, "groq") ||
      Reflect.has(provider, "fireworks") ||
      Reflect.has(provider, "local") ||
      Reflect.has(provider, "openrouter") ||
      Reflect.has(provider, "venice") ||
      Reflect.has(provider, "coreweave") ||
      Reflect.has(provider, "novita") ||
      Reflect.has(provider, "moonshot"))
  ) {
    throw new TypeError("chat completions settings require the chat-completions provider kind");
  }
  if (kind === undefined) {
    if (responsesService === "xai" || responsesService === "meta" || responsesService === "azure") {
      throw new TypeError("alternate Responses services require an explicit provider kind");
    }
    return Object.freeze(base) as PrivateRuntimeProvider;
  }
  if (kind === "responses") {
    if (responsesService === "xai" || responsesService === "meta" || responsesService === "azure") {
      throw new TypeError("alternate Responses services require their distinct provider kind");
    }
    return Object.freeze({ ...base, kind }) as PrivateRuntimeProvider;
  }
  if (kind === "xai-responses") {
    if (responsesService !== "xai") {
      throw new TypeError("xAI Responses requires its fixed service selection");
    }
    return Object.freeze({ ...base, kind }) as PrivateRuntimeProvider;
  }
  if (kind === "meta-responses") {
    if (responsesService !== "meta") {
      throw new TypeError("Meta Responses requires its fixed service selection");
    }
    return Object.freeze({ ...base, kind }) as PrivateRuntimeProvider;
  }
  if (kind === "azure-responses") {
    if (responsesService !== "azure" || azureResourceHost === undefined) {
      throw new TypeError("Azure Responses requires its fixed service and resource host");
    }
    return Object.freeze({ ...base, kind }) as PrivateRuntimeProvider;
  }
  if (kind === "messages" || kind === "generate-content" || kind === "bedrock-converse") {
    const maxOutputTokens: unknown = Reflect.get(provider, "maxOutputTokens");
    if (
      typeof maxOutputTokens !== "number" ||
      !Number.isSafeInteger(maxOutputTokens) ||
      maxOutputTokens < 1
    ) {
      throw new TypeError("native provider requires a positive safe output token limit");
    }
    return Object.freeze({ ...base, kind, maxOutputTokens }) as PrivateRuntimeProvider;
  }
  if (kind === "chat-completions") {
    const chatProvider = provider as Extract<
      PrivateRuntimeProvider,
      { readonly kind: "chat-completions" }
    >;
    const settings = captureChatCompletionsOptions(
      {
        ...(chatProvider.service === undefined ? {} : { service: chatProvider.service }),
        ...(chatProvider.local === undefined ? {} : { local: chatProvider.local }),
        ...(chatProvider.thinking === undefined ? {} : { thinking: chatProvider.thinking }),
        ...(chatProvider.cerebras === undefined ? {} : { cerebras: chatProvider.cerebras }),
        ...(chatProvider.groq === undefined ? {} : { groq: chatProvider.groq }),
        ...(chatProvider.fireworks === undefined ? {} : { fireworks: chatProvider.fireworks }),
        ...(chatProvider.openrouter === undefined ? {} : { openrouter: chatProvider.openrouter }),
        ...(chatProvider.venice === undefined ? {} : { venice: chatProvider.venice }),
        ...(chatProvider.coreweave === undefined ? {} : { coreweave: chatProvider.coreweave }),
        ...(chatProvider.novita === undefined ? {} : { novita: chatProvider.novita }),
        ...(chatProvider.moonshot === undefined ? {} : { moonshot: chatProvider.moonshot }),
      },
      selection.model,
    );
    const keyless = settings.service === "local" && settings.local.keyed !== true;
    if (keyless ? selection.apiKey !== "" : selection.apiKey === "") {
      throw new TypeError(
        keyless
          ? "local Chat Completions must not use an API key"
          : "only local Chat Completions may omit an API key",
      );
    }
    validateChatCompletionsOptionsForModel(selection.model, settings);
    return Object.freeze({ ...base, kind, ...settings }) as PrivateRuntimeProvider;
  }
  throw new TypeError("private runtime provider kind is unsupported");
}

function approvalPrincipal(
  provider: PrivateRuntimeProvider | undefined,
): PrivateRuntimeApprovalPrincipal | undefined {
  if (!provider) return undefined;
  return Object.freeze({
    kind: "model",
    provider:
      provider.kind === "xai-responses" ||
      provider.kind === "meta-responses" ||
      provider.kind === "azure-responses"
        ? "responses"
        : (provider.kind ?? "responses"),
    model: provider.selection.model,
  });
}

function identifier(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0")
  );
}

function lastUserDetachSettings(options: PrivateRuntimeApplicationOptions) {
  const behavior = options.lastUserDetach ?? "continue";
  const graceMs = options.lastUserDetachGraceMs ?? DEFAULT_LAST_USER_DETACH_GRACE_MS;
  if (behavior !== "continue" && behavior !== "stop") {
    throw new TypeError("last user detach behavior must be continue or stop");
  }
  if (!Number.isSafeInteger(graceMs) || graceMs < 0 || graceMs > MAX_LAST_USER_DETACH_GRACE_MS) {
    throw new TypeError(
      `last user detach grace must be an integer from 0 to ${MAX_LAST_USER_DETACH_GRACE_MS} ms`,
    );
  }
  return { behavior, graceMs };
}

function objectParams(
  value: RpcParams | undefined,
  keys: readonly string[],
): Record<string, unknown> | undefined {
  if (!isRecord(value) || !exactKeys(value, keys)) return undefined;
  return value;
}

function objectParamsWithOptional(
  value: RpcParams | undefined,
  required: readonly string[],
  optional: readonly string[],
): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  const allowed = new Set([...required, ...optional]);
  if (
    required.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some((key) => !allowed.has(key))
  ) {
    return undefined;
  }
  return value;
}

const pauseKey = (identity: EventHistoryIdentity) =>
  `${identity.runtimeId}\0${identity.historyId}\0${identity.sessionId}`;

function isHistoryIdentity(value: unknown): value is EventHistoryIdentity {
  return (
    isRecord(value) &&
    exactKeys(value, ["runtimeId", "historyId", "sessionId"]) &&
    identifier(value["runtimeId"]) &&
    identifier(value["historyId"]) &&
    identifier(value["sessionId"])
  );
}

function stopTarget(value: RpcParams | undefined): PrivateRuntimeStopTarget | undefined {
  const params = objectParams(value, ["identity", "submissionId", "execution"]);
  const identity = params?.["identity"];
  const execution = params?.["execution"];
  if (
    !params ||
    !identifier(params["submissionId"]) ||
    !isHistoryIdentity(identity) ||
    !isRecord(execution) ||
    !exactKeys(execution, ["profileId", "runId", "generation", "configRevision"]) ||
    !identifier(execution["profileId"]) ||
    !identifier(execution["runId"]) ||
    !identifier(execution["generation"]) ||
    !identifier(execution["configRevision"])
  ) {
    return undefined;
  }
  return Object.freeze({
    identity: Object.freeze({
      runtimeId: identity["runtimeId"],
      historyId: identity["historyId"],
      sessionId: identity["sessionId"],
    }),
    submissionId: params["submissionId"],
    execution: Object.freeze({
      profileId: execution["profileId"],
      runId: execution["runId"],
      generation: execution["generation"],
      configRevision: execution["configRevision"],
    }),
  });
}

function controlValue(value: unknown): ControlValue {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError("runtime response is not JSON-compatible");
  return parseControlValue(new TextEncoder().encode(`${json}\n`));
}

function response(
  call: Extract<RpcCallEnvelope, { kind: "request" }>,
  result: unknown,
): Uint8Array {
  try {
    return encodeRpcResponse(call.id, { result: controlValue(result) });
  } catch (error) {
    const fallback = compactSavedSidebar(result);
    if (fallback === result) throw error;
    try {
      return encodeRpcResponse(call.id, { result: controlValue(fallback) });
    } catch {
      /* The workspace itself is too large. */
    }
    return rpcError(call, -32010, "private runtime snapshot unavailable");
  }
}

function compactSavedSidebar(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const saved = value["savedSidebar"];
  if (isRecord(saved) && isRecord(saved["state"]))
    return {
      ...value,
      savedSidebar: {
        producer: saved["producer"],
        state: {
          profileId: saved["state"]["profileId"],
          status: "unavailable",
          reason: "projection-too-large",
        },
      },
    };
  if (isRecord(value["snapshot"])) {
    const snapshot = compactSavedSidebar(value["snapshot"]);
    if (snapshot !== value["snapshot"]) return { ...value, snapshot };
  }
  return value;
}

function rpcError(
  call: Extract<RpcCallEnvelope, { kind: "request" }>,
  code: number,
  message: string,
): Uint8Array {
  return encodeRpcResponse(call.id, { error: { code, message } });
}

function notify(
  sendFrame: (frame: Uint8Array) => boolean,
  method: string,
  params: unknown,
): boolean {
  try {
    return sendFrame(encodeRpcNotification(method, controlValue(params) as ControlObject));
  } catch (error) {
    const fallback = compactSavedSidebar(params);
    if (fallback === params) throw error;
    try {
      return sendFrame(encodeRpcNotification(method, controlValue(fallback) as ControlObject));
    } catch {
      return false;
    }
  }
}

function asJsonFrame(value: unknown): Uint8Array {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError("runtime view is not JSON-compatible");
  return new TextEncoder().encode(`${json}\n`);
}

function savedProjectionFrame(
  identity: EventHistoryIdentity,
  projection: EventProjection,
): Uint8Array {
  return asJsonFrame({
    kind: "snapshot",
    version: projection.version,
    identity,
    cursor: projection.cursor,
    state: {
      submissions: projection.submissions,
      completedStreams: projection.completedStreams,
      waitingApprovals: projection.waitingApprovals,
      runtime: projection.runtime,
    },
    recent: projection.recent,
  });
}

function eventFrame(
  identity: EventHistoryIdentity,
  cursor: string,
  event: LifecycleEvent,
): Uint8Array {
  const envelope: EventEnvelope = {
    kind: "event",
    version: { major: 1, minor: 0 },
    identity,
    cursor,
    event,
  };
  return asJsonFrame(envelope);
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function classifyUsageRequest(
  effectId: string,
): { provider: UsageProvider; request: number } | undefined {
  if (effectId === INITIAL_REQUEST_ID) return { provider: "responses", request: 1 };
  if (effectId === CONTINUATION_REQUEST_ID) return { provider: "responses", request: 2 };
  const prefixes: readonly (readonly [string, UsageProvider])[] = [
    [RESPONSES_REQUEST_PREFIX, "responses"],
    [MESSAGES_REQUEST_PREFIX, "messages"],
    [GENERATE_REQUEST_PREFIX, "generate-content"],
    [BEDROCK_REQUEST_PREFIX, "bedrock-converse"],
    [CHAT_REQUEST_PREFIX, "chat-completions"],
  ];
  for (const [prefix, provider] of prefixes) {
    if (!effectId.startsWith(prefix)) continue;
    const suffix = effectId.slice(prefix.length);
    if (!/^[1-9]\d*__$/u.test(suffix)) return undefined;
    const request = Number(suffix.slice(0, -2));
    return Number.isSafeInteger(request) ? { provider, request } : undefined;
  }
  return undefined;
}

function sessionIdentity(stateDirectory: string, profileId: string): EventHistoryIdentity {
  return Object.freeze({
    runtimeId: `private-${digest(realpathSync(stateDirectory)).slice(0, 32)}`,
    historyId: HISTORY_ID,
    sessionId: profileId,
  });
}

function privateStatePrecondition(stateDirectory: string): void {
  let stat;
  try {
    stat = lstatSync(resolve(stateDirectory));
  } catch {
    throw new Error("private runtime state directory must be pre-created");
  }
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error("private runtime state directory must be a real directory");
}

const schemas: SectionSchemas = {
  authReferences: {
    kind: "object",
    fields: {
      credentialReference: { kind: "string", binding: "credential" },
      modelReference: { kind: "string", binding: "model" },
      providerChoice: { kind: "customization", selection: "provider" },
      modelControls: { kind: "string" },
    },
  },
  appearance: {
    kind: "object",
    fields: {
      theme: { kind: "string", required: true },
      ...OPTIONAL_APPEARANCE_SCHEMA_FIELDS,
      hostLayout: { kind: "customization", selection: "layout" },
    },
  },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function defaultSections(
  provider: PrivateRuntimeProvider | undefined,
): ProfileDefinition["sections"] {
  return {
    ...(provider === undefined
      ? {}
      : {
          authReferences: {
            local: {
              credentialReference: provider.credentialReference,
              modelReference: provider.modelReference,
            },
          },
        }),
    appearance: { local: { theme: "dark" } },
  };
}

function defaultBindings(providers: readonly PrivateRuntimeProvider[]) {
  const credential = new Set<string>();
  const model = new Set<string>();
  for (const provider of providers) {
    credential.add(provider.credentialReference);
    model.add(provider.modelReference);
  }
  return { credential, model };
}

function assertUniqueProviderBindings(providers: readonly PrivateRuntimeProvider[]): void {
  const pairs = new Set<string>();
  for (const provider of providers) {
    const pair = JSON.stringify([provider.credentialReference, provider.modelReference]);
    if (pairs.has(pair))
      throw new TypeError("private runtime provider auth reference pairs must be unique");
    pairs.add(pair);
  }
}

function assertProviderMetadataSecretFree(providers: readonly PrivateRuntimeProvider[]): void {
  const apiKeys = providers
    .map((provider) => provider.selection.apiKey)
    .filter((key) => key.length > 0);
  for (const provider of providers) {
    const metadata = [
      provider.label,
      provider.credentialReference,
      provider.modelReference,
      provider.contextLimits?.source ?? "",
    ];
    const published = JSON.stringify(metadata);
    if (
      apiKeys.some(
        (apiKey) =>
          reflectsSelectedCredential(published, apiKey) ||
          metadata.some((value) => reflectsSelectedCredential(value, apiKey)),
      )
    )
      throw new TypeError("private runtime provider metadata must not contain credential bytes");
  }
}

function providerBindingIdentity(provider: PrivateRuntimeProvider | undefined): string {
  if (!provider) return "unavailable";
  const selection = provider.selection;
  return digest(
    JSON.stringify([
      provider.kind ?? "responses",
      selection.accountId,
      selection.model,
      "service" in selection ? selection.service : null,
      "azureResourceHost" in selection ? selection.azureResourceHost : null,
      "region" in selection ? selection.region : null,
      provider.kind === "chat-completions" ? provider.service : null,
      provider.kind === "chat-completions" ? provider.local : null,
    ]),
  );
}

function unavailableInstallImpact(
  reason: string,
  isCurrent: () => Promise<boolean>,
): PluginRequestImpactCapture {
  return {
    value: { status: "unobservable", scope: "first-turn-normal-core-envelope", reason },
    isCurrent,
  };
}

function installProviderIdentity(binding: PrivateRuntimeProvider | undefined) {
  if (!binding) return null;
  const { fetcher: _fetcher, subscriptionUsage: _usage, selection, ...metadata } = binding;
  const { apiKey: _secret, ...selected } = selection;
  return { ...metadata, selection: selected };
}
function installProfileIdentity(value: ReturnType<ProfileDraftCatalog["admit"]>) {
  return value.status === "admitted"
    ? { profile: value.snapshot.profile, revisions: value.snapshot.revisions }
    : value;
}

function providerBindingFor(
  profile: ResolvedProfile,
  providers: readonly PrivateRuntimeProvider[],
): PrivateRuntimeProvider | undefined {
  if (profile.draftError) return undefined;
  const references = profile.sections.authReferences.values;
  const credentialReference = references["credentialReference"];
  const modelReference = references["modelReference"];
  if (typeof credentialReference !== "string" || typeof modelReference !== "string")
    return undefined;
  const selected = providerBindingForReferences(credentialReference, modelReference, providers);
  const choice = references["providerChoice"];
  if (choice !== undefined) {
    if (
      !isRecord(choice) ||
      (choice["kind"] !== "core" && choice["kind"] !== "extension") ||
      choice["bindingId"] !== providerBindingIdentity(selected)
    )
      return undefined;
  }
  if (!selected || references["modelControls"] === undefined) return selected;
  if (typeof references["modelControls"] !== "string") throw new Error("Invalid model controls");
  return withModelControls(selected, JSON.parse(references["modelControls"]));
}

/** The roles an admitted profile snapshot binds; never another profile's or window's. */
function rolesOf(profile: ResolvedProfile): ModelRoles {
  return parseRoleSetting(contextSettings(profile.sections.context.values).modelRoles) ?? {};
}

function providerBindingForReferences(
  credentialReference: string,
  modelReference: string,
  providers: readonly PrivateRuntimeProvider[],
): PrivateRuntimeProvider | undefined {
  return providers.find(
    (provider) =>
      provider.credentialReference === credentialReference &&
      provider.modelReference === modelReference,
  );
}

function optionalModel(binding: PrivateRuntimeProvider | undefined): { model?: string } {
  return binding === undefined ? {} : { model: binding.selection.model };
}

function assertChildProviderBinding(
  role: ChildRoleBinding,
  providers: readonly PrivateRuntimeProvider[],
): void {
  const binding = providerBindingForReferences(
    role.credentialReference,
    role.modelReference,
    providers,
  );
  if (!binding) throw new TypeError("explicit child provider binding is unavailable");
  let effort: unknown;
  if (binding.kind === "meta-responses") effort = binding.selection.metaOptions?.reasoning?.effort;
  else if (binding.kind === "chat-completions") {
    effort =
      binding.thinking?.effort ??
      binding.cerebras?.reasoningEffort ??
      binding.groq?.reasoningEffort ??
      binding.fireworks?.reasoningEffort ??
      binding.moonshot?.reasoningEffort;
  }
  if (role.effort !== null && role.effort !== effort)
    throw new TypeError("child effort is not supported by the explicit provider binding");
}

function providerBindingSummaries(
  providers: readonly PrivateRuntimeProvider[],
): readonly PrivateRuntimeProviderBindingSummary[] {
  return Object.freeze(
    providers.map((provider) => {
      const { label, credentialReference, modelReference, contextLimits } = provider;
      const subscriptionUsage = provider.subscriptionUsage?.();
      return Object.freeze({
        label,
        credentialReference,
        modelReference,
        contextLimits: modelContextLimits(contextLimits),
        family: providerFamily(provider),
        model: provider.selection.model,
        ...(subscriptionUsage ? { subscriptionUsage } : {}),
      });
    }),
  );
}

function builtIn(provider: PrivateRuntimeProvider | undefined) {
  return {
    revision: "private-runtime-v1",
    sections: {
      authReferences: provider
        ? {
            credentialReference: provider.credentialReference,
            modelReference: provider.modelReference,
          }
        : {},
      appearance: { theme: "dark" },
      permissionRequests: {},
      pluginConfiguration: {},
    },
  };
}

function profileSummary(profile: ProfileDefinition): PrivateRuntimeProfileSummary {
  return { id: profile.id, label: profile.displayName, revision: profile.revision };
}

function resolvedView(
  catalog: ProfileDraftCatalog,
  clientId: string,
  profileId: string,
  providers: readonly PrivateRuntimeProvider[],
  selectionToken: (profileId: string, clientId: string) => string,
) {
  const editorState = catalog.getEditorState(clientId, profileId);
  if (editorState?.sidebar.status === "invalid")
    return {
      result: { status: "invalid", reason: editorState.sidebar.reason, editorState },
      editorState,
    };
  return {
    editorState,
    selectionRevision: selectionToken(profileId, clientId),
    profile: catalog.resolve(clientId, profileId),
    nextDestination: nextMessageDestination(catalog, clientId, profileId, providers),
    draftName: catalog.getDraftName(clientId, profileId),
    authReferencesSourceKind: catalog.getAuthReferencesSourceKind(clientId, profileId) ?? "none",
    authReferencesFollowSourceId:
      catalog.getAuthReferencesFollowSourceId(clientId, profileId) ?? null,
    appearanceSourceKind: catalog.getAppearanceSourceKind(clientId, profileId) ?? "none",
    appearanceFollowSourceId: catalog.getAppearanceFollowSourceId(clientId, profileId) ?? null,
    pluginConfigurationSourceKind:
      catalog.getPluginConfigurationSourceKind(clientId, profileId) ?? "none",
    pluginConfigurationFollowSourceId:
      catalog.getPluginConfigurationFollowSourceId(clientId, profileId) ?? null,
    instructionsSourceKind: catalog.getInstructionsSourceKind(clientId, profileId) ?? "none",
    instructionsFollowSourceId: catalog.getInstructionsFollowSourceId(clientId, profileId) ?? null,
    contextSourceKind: catalog.getContextSourceKind(clientId, profileId) ?? "none",
    contextFollowSourceId: catalog.getContextFollowSourceId(clientId, profileId) ?? null,
    skillsSourceKind: catalog.getSkillsSourceKind(clientId, profileId) ?? "none",
    skillsFollowSourceId: catalog.getSkillsFollowSourceId(clientId, profileId) ?? null,
    hasUnsavedChanges: catalog.hasUnsavedChanges(clientId, profileId),
  };
}

function publicApproval(
  approvalId: string,
  approval: RuntimeApprovalRequest,
  redactor: Redactor,
): PrivateRuntimeApproval {
  const request = approval.target;
  const expectedRevision =
    approval.operation === "create" ? "target-absent" : request.expectedRevision;
  if (typeof expectedRevision !== "string") {
    throw new TypeError("approved file replacement requires a captured revision");
  }
  const preview = approvalPreview(
    approval,
    approval.operation,
    { ...request, expectedRevision },
    redactor,
  );
  return {
    approvalId,
    approvalBinding: request.approvalBinding,
    operation: approval.operation,
    principal: approval.principal,
    execution: request.execution,
    grantId: request.grantId,
    path: request.path,
    resourcePath: request.resourcePath,
    expectedRevision,
    replacementDigest: `sha256:${digest(request.replacement)}`,
    replacement: request.replacement,
    ...(preview === undefined ? {} : { preview }),
  };
}

function encodeApprovalBinding(value: unknown): PrivateRuntimeApproval | undefined {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "approvalId",
      "approvalBinding",
      "operation",
      "principal",
      "execution",
      "grantId",
      "path",
      "resourcePath",
      "expectedRevision",
      "replacementDigest",
      "replacement",
      ...(Object.hasOwn(value, "preview") ? ["preview"] : []),
    ])
  )
    return undefined;
  const execution = value["execution"];
  const principal = value["principal"];
  const operation = value["operation"];
  if (
    (operation !== "read" &&
      operation !== "edit" &&
      operation !== "create" &&
      operation !== "replace") ||
    !identifier(value["approvalId"]) ||
    !identifier(value["approvalBinding"]) ||
    !identifier(value["grantId"]) ||
    !identifier(value["path"]) ||
    !identifier(value["resourcePath"]) ||
    !identifier(value["expectedRevision"]) ||
    !identifier(value["replacementDigest"]) ||
    typeof value["replacement"] !== "string" ||
    !isRecord(principal) ||
    !exactKeys(principal, ["kind", "provider", "model"]) ||
    principal["kind"] !== "model" ||
    (principal["provider"] !== "responses" &&
      principal["provider"] !== "messages" &&
      principal["provider"] !== "generate-content" &&
      principal["provider"] !== "chat-completions" &&
      principal["provider"] !== "bedrock-converse") ||
    !identifier(principal["model"]) ||
    !isRecord(execution) ||
    !exactKeys(execution, ["profileId", "runId", "generation", "configRevision"]) ||
    !identifier(execution["profileId"]) ||
    !identifier(execution["runId"]) ||
    !identifier(execution["generation"]) ||
    !identifier(execution["configRevision"])
  ) {
    return undefined;
  }
  return value as unknown as PrivateRuntimeApproval;
}

function commandApprovalTarget(value: unknown): PrivateRuntimeCommandApprovalTarget | undefined {
  if (!isRecord(value) || !exactKeys(value, ["approvalId", "callId", "execution", "binding"])) {
    return undefined;
  }
  const execution = value["execution"];
  if (
    !identifier(value["approvalId"]) ||
    !identifier(value["callId"]) ||
    !identifier(value["binding"]) ||
    !isRecord(execution) ||
    !exactKeys(execution, ["profileId", "runId", "generation", "configRevision"]) ||
    !identifier(execution["profileId"]) ||
    !identifier(execution["runId"]) ||
    !identifier(execution["generation"]) ||
    !identifier(execution["configRevision"])
  ) {
    return undefined;
  }
  return value as unknown as PrivateRuntimeCommandApprovalTarget;
}

/** True when the request failed before any connection existed, so the provider never saw it. */
function connectionNeverMade(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const code = (cause as { code?: unknown }).code;
    if (code === "ECONNREFUSED" || code === "ENOTFOUND" || code === "EAI_AGAIN") return true;
  }
  return false;
}

const FAILURE_MESSAGES: Readonly<Record<string, string>> = {
  "no-model-bound":
    "No model is selected for this profile, so no request was sent. Open Settings → Models & accounts, choose your account, press Use, then Save the profile and retry.",
  "role-unavailable":
    "The vision model bound for this profile is not available (its account is signed out or no longer offers the model), so the images were not sent to another model. Choose a vision model again under Settings → Models, or unbind the role to use the profile's own model.",
  "provider-unauthorized":
    "The provider rejected the API key (HTTP 401/403). Check the key under Choose model → Provider login, then retry.",
  "provider-rate-limited":
    "The provider rate-limited the request (HTTP 429). Wait and retry, or check the account's limits.",
  "context-unavailable":
    "This session can't continue: its earlier messages could not be rebuilt into a request for the selected provider or account, so nothing was sent. Check the provider/account, or start a new session to carry on.",
  "provider-unreachable":
    "Could not connect to the provider (connection refused or network error). Nothing was sent. Check that the provider is running and its base URL, then retry.",
  "request-refused":
    "A plugin stopped this request, so nothing was sent. You can send the next message.",
};

/** What a run that did not complete says for itself, in place of its raw status name. */
const STATUS_MESSAGES: Readonly<Record<string, string>> = {
  "reconciliation-required":
    "The reply was cut off, so what it did is not certain. Nothing was replayed; check the workspace, then send the message again to retry.",
  "continuation-required":
    'The turn reached its limit of model requests before it finished. Nothing was lost; send "continue" to carry on, or raise the limit in the profile\'s Context settings.',
  "invalid-tool-batch":
    "The model asked for tools in a way the runtime could not run, so nothing ran.",
};

/** The provider's own short reason, when one was recorded, follows the standing explanation. */
const withReason = (message: string, detail: string | undefined): string =>
  detail === undefined ? message : `${message}\nReason: ${detail}`;

function assistantDisplayKey(scope: ConversationScope): string {
  return JSON.stringify([
    scope.identity.runtimeId,
    scope.identity.historyId,
    scope.identity.sessionId,
    scope.clientId,
    scope.submissionId,
    scope.profileId,
  ]);
}

function visibleTranscriptEntries(
  profileId: string,
  views: readonly SavedSessionView[],
  currentSubmissionIds: ReadonlySet<string>,
  recovery?: JournalDiscoveryBatch,
  assistantText?: ReadonlyMap<string, string>,
) {
  const savedSubmissionIds = new Set(views.map((view) => view.submissionId));
  const entries: {
    readonly sequence: string;
    readonly submissionId: string;
    readonly scope: ConversationScope;
    readonly entry: PrivateRuntimeSnapshot["transcript"][number];
    readonly view?: SavedSessionView;
  }[] = views.map((view) => ({
    view,
    scope: view,
    sequence: view.sequence,
    submissionId: view.submissionId,
    entry: {
      id: `assistant-${view.submissionId}`,
      ...(assistantText?.has(assistantDisplayKey(view)) ? { canonicalMessage: true as const } : {}),
      kind: "assistant" as const,
      status:
        view.status === "completed"
          ? ("completed" as const)
          : view.status === "stopped"
            ? ("cancelled" as const)
            : ("failed" as const),
      title:
        view.status === "completed" || view.status === "stopped"
          ? "assistant"
          : view.failure === "context-unavailable"
            ? BLOCKED_SESSION_TITLE
            : view.failure === "request-refused"
              ? REQUEST_REFUSED_TITLE
              : view.status === "continuation-required"
                ? TURN_LIMIT_TITLE
                : "saved run status",
      content:
        view.status === "stopped" && !view.text
          ? "Stopped before any reply"
          : view.status === "continuation-required"
            ? [view.text, STATUS_MESSAGES["continuation-required"]].filter(Boolean).join("\n\n")
            : ((view.text ?? assistantText?.get(assistantDisplayKey(view)))?.slice(
                0,
                MAX_HISTORY_TEXT,
              ) ??
              withReason(
                (view.failure === "request-refused" ? view.detail : undefined) ??
                  (view.failure === undefined ? undefined : FAILURE_MESSAGES[view.failure]) ??
                  (view.effectStatus === "outcome-unknown"
                    ? "Operation outcome unknown. No automatic replay was attempted."
                    : view.status === "provider-failed"
                      ? "Provider request failed or saved context was incompatible. Check the provider/account, or start a new session before retrying."
                      : (STATUS_MESSAGES[view.status] ?? view.status)),
                view.failure === "request-refused" ? undefined : view.detail,
              )),
    },
  }));
  for (const submission of recovery?.submissions ?? []) {
    if (
      savedSubmissionIds.has(submission.scope.submissionId) ||
      currentSubmissionIds.has(submission.scope.submissionId)
    ) {
      continue;
    }
    entries.push({
      sequence: submission.admissionSequence,
      submissionId: submission.scope.submissionId,
      scope: { ...submission.scope, profileId },
      entry: {
        id: `interrupted-${digest(submission.scope.submissionId)}`,
        kind: "assistant" as const,
        status: "failed" as const,
        title: "interrupted work",
        content:
          "No terminal view was saved for this submission. Its final result is unknown; external effects may already have occurred. No automatic replay was attempted.",
      },
    });
  }
  entries.sort((left, right) => {
    const leftSequence = BigInt(left.sequence);
    const rightSequence = BigInt(right.sequence);
    if (leftSequence !== rightSequence) return leftSequence < rightSequence ? -1 : 1;
    return left.submissionId < right.submissionId
      ? -1
      : left.submissionId > right.submissionId
        ? 1
        : 0;
  });
  return entries.slice(-(MAX_HISTORY_ENTRIES - (recovery?.truncated ? 1 : 0)));
}

function transcript(
  profileId: string,
  views: readonly SavedSessionView[],
  currentSubmissionIds: ReadonlySet<string>,
  recovery?: JournalDiscoveryBatch,
  assistantText?: ReadonlyMap<string, string>,
  userText?: ReadonlyMap<string, string>,
): PrivateRuntimeSnapshot["transcript"] {
  const visible = visibleTranscriptEntries(
    profileId,
    views,
    currentSubmissionIds,
    recovery,
    assistantText,
  ).flatMap(({ scope, entry }) => {
    const content = userText?.get(assistantDisplayKey(scope));
    return content === undefined
      ? [entry]
      : [
          {
            id: `user-${scope.submissionId}`,
            canonicalMessage: true as const,
            kind: "user" as const,
            status: "completed" as const,
            title: "you",
            content,
          },
          entry,
        ];
  });
  if (!recovery?.truncated) return visible.slice(-MAX_HISTORY_ENTRIES);
  return [
    ...visible,
    {
      id: "journal-recovery-limit",
      kind: "assistant" as const,
      status: "failed" as const,
      title: "recovery limit",
      content: `Only the latest ${MAX_JOURNAL_DISCOVERY_RESULTS} journal submissions were checked for missing terminal views; older submissions may not appear here.`,
    },
  ].slice(-MAX_HISTORY_ENTRIES);
}

/** Markers read just before the message of the request that compacted (or the reply a continuation led to); unplaced ones end the list. */
function withCompactionMarkers(
  conversation: PrivateRuntimeSnapshot["transcript"],
  markers: readonly SavedMarker[],
): PrivateRuntimeSnapshot["transcript"] {
  const result = [...conversation];
  for (const marker of markers) {
    const entry: PrivateRuntimeSnapshot["transcript"][number] = {
      id: marker.id,
      kind: "system",
      status: "completed",
      title: marker.title ?? "compaction",
      content: marker.summary.slice(0, MAX_HISTORY_TEXT),
      replaced: marker.replaced,
    };
    // A continuation reads before the reply that closes the turn; a compaction before its prompt.
    const places = [`user-${marker.submissionId}`, `assistant-${marker.submissionId}`];
    const at = (marker.title === "continuation" ? places.toReversed() : places)
      .map((id) => result.findIndex((item) => item.id === id))
      .find((index) => index >= 0);
    result.splice(at ?? result.length, 0, entry);
  }
  return result;
}

function initialSession(
  stateDirectory: string,
  profile: ProfileDefinition,
  canSubmit: boolean,
  identity: EventHistoryIdentity = sessionIdentity(stateDirectory, profile.id),
  capturedExecution?: ExecutionIdentity,
): SessionContext {
  if (capturedExecution && capturedExecution.profileId !== profile.id)
    throw new Error("control execution profile mismatch");
  const execution =
    capturedExecution ??
    Object.freeze({
      profileId: profile.id,
      runId: randomUUID(),
      generation: randomUUID(),
      configRevision: `sha256:${digest(profile.revision)}`,
    });
  const readyId = `ready-${randomUUID()}`;
  const accepted: LifecycleEvent = {
    kind: "submission.accepted",
    submissionId: readyId,
    clientId: CLIENT_ID,
    disposition: "started",
    execution,
  };
  const first = canSubmit ? eventFrame(identity, "1", accepted) : undefined;
  const raw = {
    kind: "snapshot",
    version: { major: 1, minor: 0 },
    identity,
    cursor: canSubmit ? "1" : "0",
    state: {
      submissions: canSubmit
        ? [
            {
              clientId: CLIENT_ID,
              submissionId: readyId,
              disposition: "started",
              execution,
              terminal: null,
            },
          ]
        : [],
      completedStreams: [],
      waitingApprovals: [],
      runtime: canSubmit ? "active" : "quiescent",
    },
    recent: first ? [parseControlFrame(first).value] : [],
  };
  const snapshotFrame = asJsonFrame(raw);
  const replay = replayEventProjection(snapshotFrame, []);
  if (replay.status !== "applied") throw new Error("private runtime initial snapshot is invalid");
  return {
    profile,
    identity,
    snapshotFrame,
    execution,
    selectionExecution: execution,
    readyId,
    frames: [],
    projection: replay.projection,
  };
}

function appendEvent(
  session: SessionContext,
  event: LifecycleEvent,
  sendFrame?: (frame: Uint8Array) => boolean,
): boolean {
  const cursor = (BigInt(session.projection.cursor) + 1n).toString();
  const frame = eventFrame(session.identity, cursor, event);
  const nextFrames = [...session.frames, frame];
  const result = replayEventProjection(session.snapshotFrame, nextFrames);
  if (result.status !== "applied")
    throw new Error(`runtime lifecycle event rejected: ${result.reason}`);
  session.frames.push(frame);
  session.projection = result.projection;
  if (session.frames.length >= 48) {
    // Keep a small replay tail; the canonical view remains a snapshot, never a producer receipt.
    const nextSnapshot = savedProjectionFrame(session.identity, session.projection);
    const checked = replayEventProjection(nextSnapshot, []);
    if (checked.status !== "applied") throw new Error("runtime replay snapshot is invalid");
    session.frames.splice(0);
    session.projection = checked.projection;
    // The snapshot bytes are immutable per session context; rebase is only needed at cycle boundaries.
    session.snapshotFrame = nextSnapshot;
  }
  if (!sendFrame) return true;
  return notify(sendFrame, "runtime.session.event", { frame: new TextDecoder().decode(frame) });
}

function makeSnapshotFor(
  session: SessionContext,
  catalog: ReturnType<typeof openPrivateProfileCatalog>,
  views: SessionViewStore,
  providers: readonly PrivateRuntimeProvider[],
  profileDraftClientId: string,
  producer: PrivateSavedSidebarRead["producer"],
  pendingApproval?: PrivateRuntimeApproval,
  activeStop?: PrivateRuntimeSnapshot["activeStop"],
  recovery?: JournalDiscoveryBatch,
  assistantText?: ReadonlyMap<string, string>,
  userText?: ReadonlyMap<string, string>,
): PrivateRuntimeSnapshot {
  const persisted = views.loadSessionView(session.identity);
  const currentFrame = savedProjectionFrame(session.identity, session.projection);
  const admission = catalog.admit(profileDraftClientId, session.profile.id);
  const provider =
    admission.status === "admitted"
      ? providerBindingFor(admission.snapshot.profile, providers)
      : undefined;
  let savedSidebar: PrivateSavedSidebarRead = {
    producer,
    state: catalog.readSavedSidebar(session.profile.id),
  };
  if (Buffer.byteLength(JSON.stringify(savedSidebar), "utf8") > 16_384)
    savedSidebar = {
      producer,
      state: {
        profileId: session.profile.id,
        status: "unavailable",
        reason: "projection-too-large",
      },
    };
  let profiles: readonly PrivateRuntimeProfileSummary[];
  try {
    profiles = catalog.listProfiles().map(profileSummary);
  } catch {
    profiles = catalog.listKnownSavedProfiles().map(profileSummary);
    if (savedSidebar.state.status === "ready")
      savedSidebar = {
        producer,
        state: {
          profileId: session.profile.id,
          status: "unavailable",
          reason: "runtime-unavailable",
        },
      };
  }
  return {
    savedSidebar,
    frame: new TextDecoder().decode(currentFrame),
    profile: { id: session.profile.id, label: session.profile.displayName },
    profiles,
    transcript: transcript(
      session.profile.id,
      persisted,
      new Set(session.projection.submissions.map((submission) => submission.submissionId)),
      recovery,
      assistantText,
      userText,
    ),
    providerLabel:
      provider?.label ??
      (providers.length === 0 ? "No provider binding configured" : "Provider binding unavailable"),
    nextDestination: nextMessageDestination(
      catalog,
      profileDraftClientId,
      session.profile.id,
      providers,
    ),
    ...(pendingApproval === undefined ? {} : { pendingApproval }),
    ...(activeStop === undefined ? {} : { activeStop }),
  };
}

function sameExecution(left: SessionContext["execution"], right: unknown): boolean {
  return (
    isRecord(right) &&
    left.profileId === right["profileId"] &&
    left.runId === right["runId"] &&
    left.generation === right["generation"] &&
    left.configRevision === right["configRevision"]
  );
}

function sameHistoryIdentity(left: EventHistoryIdentity, right: EventHistoryIdentity): boolean {
  return (
    left.runtimeId === right.runtimeId &&
    left.historyId === right.historyId &&
    left.sessionId === right.sessionId
  );
}

function executionOf(admitted: { readonly execution: SessionContext["execution"] }) {
  return Object.freeze({ ...admitted.execution });
}

function selectionFor(
  provider: PrivateRuntimeProvider | undefined,
): RuntimePeerSelection | undefined {
  if (!provider) return undefined;
  switch (provider.kind) {
    case "messages":
      return {
        provider: "messages",
        selection: provider.selection,
        maxOutputTokens: provider.maxOutputTokens,
      };
    case "generate-content":
      return {
        provider: "generate-content",
        selection: provider.selection,
        maxOutputTokens: provider.maxOutputTokens,
      };
    case "bedrock-converse":
      return {
        provider: "bedrock-converse",
        selection: provider.selection,
        maxOutputTokens: provider.maxOutputTokens,
      };
    case "chat-completions":
      return {
        provider: "chat-completions",
        selection: provider.selection,
        service: provider.service ?? "openai",
        ...(provider.local === undefined ? {} : { local: provider.local }),
        ...(provider.thinking === undefined ? {} : { thinking: provider.thinking }),
        ...(provider.cerebras === undefined ? {} : { cerebras: provider.cerebras }),
        ...(provider.groq === undefined ? {} : { groq: provider.groq }),
        ...(provider.fireworks === undefined ? {} : { fireworks: provider.fireworks }),
        ...(provider.openrouter === undefined ? {} : { openrouter: provider.openrouter }),
        ...(provider.venice === undefined ? {} : { venice: provider.venice }),
        ...(provider.coreweave === undefined ? {} : { coreweave: provider.coreweave }),
        ...(provider.novita === undefined ? {} : { novita: provider.novita }),
        ...(provider.moonshot === undefined ? {} : { moonshot: provider.moonshot }),
      };
    default:
      return { provider: "responses", selection: provider.selection };
  }
}

function nextMessageDestination(
  catalog: ProfileDraftCatalog,
  clientId: string,
  profileId: string,
  providers: readonly PrivateRuntimeProvider[],
): PrivateNextDestination {
  const unavailable = (): PrivateNextDestination => ({ profileId, status: "unavailable" });
  const admission = catalog.admit(clientId, profileId);
  if (admission.status !== "admitted") return unavailable();
  const provider = providerBindingFor(admission.snapshot.profile, providers);
  const selection = selectionFor(provider);
  if (!selection) return unavailable();
  const model = selection.selection.model;
  if (!isDisplayableProviderModelIdentifier(model)) return { profileId, status: "unknown" };
  return {
    profileId,
    status: "configured",
    family: selection.provider,
    model,
  };
}

async function storeView(
  current: SessionContext,
  admitted: NonNullable<
    Awaited<ReturnType<ReturnType<typeof createClientSubmitHandler>>>["admitted"]
  >,
  status:
    | "completed"
    | "provider-failed"
    | "invalid-tool-batch"
    | "continuation-required"
    | "reconciliation-required"
    | "stopped"
    | "context-unavailable",
  text: string | undefined,
  currentJournal: Journal,
  viewStore: SessionViewStore,
  failure?: SessionViewFailure,
  detail?: string,
): Promise<boolean> {
  const { scope } = admitted.admission;
  const journalEntry = await currentJournal.readSubmission(scope);
  if (!journalEntry) return false;
  const savedStatus = status === "context-unavailable" ? "provider-failed" : status;
  const savedFailure =
    failure ?? (status === "context-unavailable" ? "context-unavailable" : undefined);
  return (
    viewStore.saveSessionView({
      identity: current.identity,
      clientId: scope.clientId,
      submissionId: scope.submissionId,
      profileId: admitted.admission.profileId,
      sequence: admitted.admission.sequence,
      status: savedStatus,
      ...(text === undefined ? {} : { text }),
      ...(savedFailure === undefined || savedStatus !== "provider-failed"
        ? {}
        : { failure: savedFailure }),
      ...(detail === undefined || savedStatus !== "provider-failed" ? {} : { detail }),
      journal: journalEntry,
    }) === "saved"
  );
}
const refusedShell = (reason: string) => ({ status: "refused" as const, reason });

/** Opens the existing private stores and socket without resuming any saved producer work. */
export async function startPrivateRuntimeApplication(
  options: PrivateRuntimeApplicationOptions,
): Promise<PrivateRuntimeApplication> {
  const idleTimeoutMs = options.idleTimeoutMs ?? 30_000;
  if (!Number.isSafeInteger(idleTimeoutMs) || idleTimeoutMs < 0 || idleTimeoutMs > 2_147_483_647)
    throw new TypeError("idle timeout must be an integer from 0 to 2147483647 ms");
  const selectMcpTools = options.selectMcpTools;
  const filePolicy = Object.freeze({
    grants: Object.freeze(
      (options.grants ?? []).map((grant) =>
        Object.freeze({
          id: grant.id,
          directory: grant.directory,
          operations: Object.freeze([...grant.operations]),
        }),
      ),
    ),
  });
  const fileGrantIds = new Set(filePolicy.grants.map((grant) => grant.id));
  const revokedFileGrantIds = new Set<string>();
  const detachSettings = lastUserDetachSettings(options);
  const provider = captureProvider(options.provider);
  const providers = [
    ...(provider === undefined ? [] : [provider]),
    ...(options.additionalProviders ?? []).map((configured) => {
      const captured = captureProvider(configured);
      if (!captured) throw new TypeError("additional private runtime provider is unavailable");
      return captured;
    }),
  ];
  assertUniqueProviderBindings(providers);
  assertProviderMetadataSecretFree(providers);
  privateStatePrecondition(options.stateDirectory);
  const stateDirectory = resolve(options.stateDirectory);
  const workspaceDirectory = resolve(options.workspaceDirectory);
  const quitSettings = openQuitSettings(stateDirectory, workspaceDirectory);
  const bootstrapProviders = [...providers];
  const accounts = new ProviderAccounts(stateDirectory, workspaceDirectory);
  providers.push(...accounts.providers());
  // Redaction masks copies for transcripts and logs; tools always run with the real values.
  const redactor = new Redactor();
  accounts.pause.onChange((event) => notify(fanout, "runtime.subscription.pause", event));
  assertUniqueProviderBindings(providers);
  const workspaceIdentity = canonicalSkillProjectIdentity(workspaceDirectory);
  const cliSkillSelection =
    options.selectedSkillIds === undefined
      ? undefined
      : validateSkillIds(options.selectedSkillIds, "CLI selectedSkillIds");
  const skillSettingsStore = new SkillSettingsStore({
    rootDirectory: resolve(options.skillsSettingsRootDirectory ?? stateDirectory),
    workspaceDirectory,
  });
  const mcpSettingsStore = new McpSettingsStore({
    rootDirectory: resolve(options.mcpSettingsRootDirectory ?? stateDirectory),
    workspaceDirectory,
  });
  const refs = defaultBindings(providers);
  const retainCredentialReferences = () => {
    for (const reference of accounts.references()) {
      refs.credential.add(reference.credentialReference);
      refs.model.add(reference.modelReference);
    }
  };
  retainCredentialReferences();
  const profileCatalog = openPrivateProfileCatalog({
    profiles: new Map(),
    schemas,
    builtin: builtIn(provider),
    bindings: refs,
    stateDirectory,
    workspaceDirectory,
  });
  const updateAccountBindings = () => {
    providers.splice(0, providers.length, ...bootstrapProviders, ...accounts.providers());
    retainCredentialReferences();
    profileCatalog.setAvailableBindings(refs);
  };
  const generatedConversationProfiles = new Set<string>();
  const savedEpoch = randomUUID();
  /** The runtime's own diagnostic line for a failure that must not change its outcome. */
  const reportFailure = (what: string, error: unknown): void => {
    process.stderr.write(
      `SyPi runtime: ${redactor.text("transcript", `${what}: ${error instanceof Error ? error.message : String(error)}`)}\n`,
    );
  };
  let savedSequence = 0;
  const savedNoticeChannels = new Map<string, (frame: Uint8Array) => boolean>();
  const savedSubscribers = new Set<string>();
  let portable: AttachmentContributions | undefined;
  const publishSavedChange = (): void => {
    savedSequence++;
    portable?.changed();
    let frame: Uint8Array;
    try {
      frame = encodeRpcNotification("runtime.profile.saved.changed", {
        producer: { epoch: savedEpoch, sequence: savedSequence },
      });
    } catch {
      return;
    }
    const recipients = Array.from(savedSubscribers);
    for (const id of recipients) {
      try {
        if (savedNoticeChannels.get(id)?.(frame)) continue;
      } catch {
        /* One recipient cannot change a committed result or suppress others. */
      }
      savedSubscribers.delete(id);
      savedNoticeChannels.delete(id);
    }
  };
  const profileSelection = workspaceProfileSelection(stateDirectory, workspaceDirectory);
  const modelSelection = workspaceModelSelection(stateDirectory, workspaceDirectory);
  const workspaceDirectories = openWorkspaceDirectories(stateDirectory, workspaceDirectory);
  const rememberedProfileId = profileSelection.read();
  let onboarding: PrivateRuntimeSnapshot["onboarding"] =
    profileCatalog.listProfiles().length === 0 ? "first-run" : undefined;
  const rememberedEntry = rememberedProfileId
    ? profileCatalog.loadProfile(rememberedProfileId)
    : undefined;
  if (rememberedProfileId && rememberedEntry?.status !== "available") {
    if (rememberedEntry && rememberedEntry.status !== "deleted")
      throw new Error(
        "The last-used profile is unreadable; restore its private profile file before reopening.",
      );
    onboarding = "profile-deleted";
    const fallback = profileCatalog.createProfile(randomUUID(), "Choose a profile", {
      authReferences: { local: { credentialReference: REMOVE, modelReference: REMOVE } },
    });
    if (fallback.status !== "created")
      throw new Error("Could not create an unbound fallback profile");
    generatedConversationProfiles.add(fallback.profile.id);
  }
  if (profileCatalog.listProfiles().length === 0) {
    const initial = profileCatalog.createProfile(
      randomUUID(),
      "Default",
      defaultSections(provider),
    );
    if (initial.status !== "created")
      throw new Error("could not create the initial private profile");
    publishSavedChange();
    generatedConversationProfiles.add(initial.profile.id);
  }
  let selectedId =
    rememberedEntry?.status === "available"
      ? rememberedProfileId
      : onboarding === "profile-deleted"
        ? [...generatedConversationProfiles][0]
        : profileCatalog.listProfiles()[0]?.id;
  if (!selectedId) throw new Error("private runtime has no available profile");

  const views = openSessionViewStore({ stateDirectory, workspaceDirectory });
  let contributorReceipts: ContributorReceiptStore | undefined;
  try {
    contributorReceipts = openContributorReceiptStore({ stateDirectory, workspaceDirectory });
  } catch (error) {
    // Readback reports unavailable; metadata storage never grants or blocks effects.
    reportFailure("contributor receipts are unavailable", error);
  }
  let usageReceipts: UsageReceiptStore | undefined;
  try {
    usageReceipts = openUsageReceiptStore({ stateDirectory, workspaceDirectory });
  } catch (error) {
    // Usage storage is optional evidence, never producer authority.
    reportFailure("usage receipts are unavailable", error);
  }
  let journal: PrivateJournal;
  try {
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  } catch (error) {
    // The cause names the reason (an unsupported SQLite build means the wrong Node binary).
    const reason = error instanceof Error ? `: ${error.message}` : "";
    throw new Error(`could not open the private runtime journal${reason}`, { cause: error });
  }
  const runTools = new RunTools({
    todos: new TodoStore(join(stateDirectory, "todos")),
    redactor,
    ...(options.toolHeartbeatMs === undefined ? {} : { heartbeatMs: options.toolHeartbeatMs }),
  });
  configureRunTools(journal, runTools);
  runTools.onContinued = ({ scope, profileId, ordinal, source, reason }) => {
    try {
      views.saveMarker(scope.identity, {
        id: `continued-${scope.submissionId}-${ordinal}`,
        profileId,
        submissionId: scope.submissionId,
        replaced: 0,
        summary: `continued by ${source}: ${reason}`,
        title: "continuation",
      });
    } catch {
      // The marker is a transcript convenience; failing to save it never changes the turn.
    }
  };
  runTools.onSettleSkipped = ({ scope, profileId, source, why }) => {
    try {
      views.saveMarker(scope.identity, {
        id: `settle-skipped-${scope.submissionId}`,
        profileId,
        submissionId: scope.submissionId,
        replaced: 0,
        summary: `could not ask ${source} whether to continue: ${why}; the turn ended`,
        title: "continuation",
      });
    } catch {
      // The marker is a transcript convenience; failing to save it never changes the turn.
    }
  };
  /** A visible line in the transcript about a continuation allowance; the allowance itself never depends on it. */
  const noteAllowance = (identity: EventHistoryIdentity, profileId: string, summary: string) => {
    try {
      views.saveMarker(identity, {
        id: `allowance-${randomUUID()}`,
        profileId,
        submissionId: null,
        replaced: 0,
        summary,
        title: "continuation",
      });
    } catch {
      // The marker is a transcript convenience; failing to save it never changes the allowance.
    }
  };
  /** Prompts asking the person to allow a package to keep working; closing the runtime withdraws them. */
  const consentPrompts = new Set<AbortController>();
  runTools.asks.attached = () => controllingUsers.size > 0;
  const assistantText = new Map<string, string>();
  const userText = new Map<string, string>();
  const toolResults = new Map<string, PrivateRuntimeSnapshot["transcript"]>();
  const userShell = new UserShellLog();
  let assistantWindowGeneration = 0;
  /** The name and arguments of a call that has not settled, so its card is named from the start. */
  function inFlightCall(
    submissionId: string,
    effect: { readonly effectId: string; readonly outcome: unknown },
  ): { readonly tool?: string; readonly input?: string } {
    const flying =
      effect.outcome === null
        ? runToolsFor(journal)?.inFlight.get(inFlightKey(submissionId, effect.effectId))
        : undefined;
    if (flying === undefined) return {};
    return flying.plugin === undefined
      ? { tool: flying.kind, input: "{}" }
      : {
          tool: pluginToolLabel(flying.plugin.packageId, flying.plugin.contributionId),
          input: JSON.stringify(flying.arguments ?? {}),
        };
  }
  /** The tool calls recorded for one submission, as transcript entries. */
  async function toolEntries(
    scope: ConversationScope,
  ): Promise<PrivateRuntimeSnapshot["transcript"]> {
    const submission = await journal.readSubmission(scope);
    const results: PrivateRuntimeSnapshot["transcript"][number][] = [];
    // The journal lists effects by ID; the transcript shows them in the order the agent ran them.
    const ran = (submission?.effects ?? []).toSorted((left, right) => {
      const difference = BigInt(left.intentSequence) - BigInt(right.intentSequence);
      return difference < 0n ? -1 : difference > 0n ? 1 : 0;
    });
    for (const effect of ran) {
      if (classifyUsageRequest(effect.effectId)) continue;
      let content = `Tool result · ${effect.outcome ?? "outcome unknown"}`;
      let call: RetainedCall | undefined;
      // A failed or unknown call keeps an original only when a plugin tool recorded why.
      if (
        effect.outcome === "completed" ||
        effect.outcome === "failed" ||
        effect.outcome === null
      ) {
        const value = await createOriginalStore({
          directory: join(stateDirectory, "originals"),
          scope,
          journal,
        }).read(effect);
        if (isRecord(value)) {
          const shared = {
            value,
            effect,
            scope,
            profileId: scope.profileId,
            root: realpathSync(workspaceDirectory),
            policy: filePolicy,
          };
          const edit =
            effect.outcome === "completed" ? retainedFileEditOriginal(shared) : undefined;
          const result = isRecord(value["result"]) ? value["result"] : undefined;
          if (
            edit &&
            !isExpiredOriginal(value) &&
            result &&
            typeof edit.operation["path"] === "string" &&
            typeof result["added"] === "number" &&
            typeof result["removed"] === "number"
          )
            content = `${edit.operation["path"]} · +${result["added"]} / -${result["removed"]} · collapsed diff`;
          call = retainedCall(commandExecution, shared);
          if (effect.outcome !== "completed" && call?.reason === undefined) call = undefined;
          if (call?.output !== undefined) content = call.output;
        }
      }
      results.push({
        id: `tool-${scope.submissionId}-${effect.effectId}`,
        kind: "tool",
        status:
          effect.outcome === "completed"
            ? "completed"
            : effect.outcome === "cancelled"
              ? "cancelled"
              : effect.outcome === null
                ? "unknown"
                : "failed",
        title: effect.effectId,
        content,
        original: { submissionId: scope.submissionId, effectId: effect.effectId },
        ...(call === undefined
          ? inFlightCall(scope.submissionId, effect)
          : {
              tool: call.tool,
              input: JSON.stringify(call.input),
              ...(call.exitCode === undefined ? {} : { exitCode: call.exitCode }),
            }),
      });
    }
    // A call a hook refused ran nothing, so it has no journal record: the card says who stopped it.
    for (const refused of runToolsFor(journal)?.refusedCalls(scope.submissionId) ?? [])
      results.push({
        id: `tool-${scope.submissionId}-refused-${refused.callId}`,
        kind: "tool",
        status: "failed",
        tool: "plugin",
        title: `${refused.packageId} · Refused: ${refused.what}`,
        content: refused.message,
      });
    return results;
  }
  /** A submission's rows between its prompt and closing reply: round text and tool calls in the order they happened. */
  async function roundEntries(
    scope: ConversationScope,
    dropClosing: boolean,
  ): Promise<PrivateRuntimeSnapshot["transcript"]> {
    const [tools, segments] = await Promise.all([
      toolEntries(scope),
      journal.conversation.readSegments({
        identity: scope.identity,
        clientId: scope.clientId,
        submissionId: scope.submissionId,
        profileId: scope.profileId,
      }),
    ]);
    return interleaveRounds(scope.submissionId, tools, segments, MAX_HISTORY_TEXT, dropClosing);
  }
  async function refreshUserText(scope: ConversationScope, generation: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const page = await Promise.race([
        journal.pageConversationText({
          identity: scope.identity,
          clientId: scope.clientId,
          submissionId: scope.submissionId,
          profileId: scope.profileId,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("user display read timed out")), 500);
        }),
      ]);
      if (generation !== assistantWindowGeneration) return;
      const first = page?.messages.find((part) => part.kind === "user-message");
      let text = "";
      for (const part of page?.messages ?? []) {
        if (part.kind !== "user-message" || part.sequence !== first?.sequence) break;
        text += part.text;
      }
      const shown = displayText(text);
      if (shown.length === 0) userText.delete(assistantDisplayKey(scope));
      else userText.set(assistantDisplayKey(scope), shown.slice(0, MAX_HISTORY_TEXT));
      // A saved turn shows its closing reply as its own row; a running one has none yet.
      const saved = views
        .loadSessionView(scope.identity)
        .some((view) => view.submissionId === scope.submissionId);
      const results = await roundEntries(scope, saved);
      if (generation === assistantWindowGeneration)
        toolResults.set(assistantDisplayKey(scope), results);
    } catch {
      // Display readback must never block the turn; the user turn is simply omitted.
      if (generation === assistantWindowGeneration) userText.delete(assistantDisplayKey(scope));
    } finally {
      clearTimeout(timer);
    }
  }
  async function refreshAssistantText(scope: ConversationScope, generation: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const text = await Promise.race([
        journal.conversation.readLatestAssistantText({
          identity: scope.identity,
          clientId: scope.clientId,
          submissionId: scope.submissionId,
          profileId: scope.profileId,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("assistant display read timed out")), 500);
        }),
      ]);
      if (generation !== assistantWindowGeneration) return;
      const key = assistantDisplayKey(scope);
      if (text === undefined || text.length === 0) assistantText.delete(key);
      else assistantText.set(key, text.slice(0, MAX_HISTORY_TEXT));
    } catch {
      // Display readback must never prevent the actual turn from becoming terminal.
      if (generation === assistantWindowGeneration)
        assistantText.delete(assistantDisplayKey(scope));
    } finally {
      clearTimeout(timer);
    }
  }
  /**
   * One child's own transcript, read from its session while it runs and after: each attempt's tool
   * calls (one still open reads as running) and the assistant text recorded so far.
   */
  async function childEntries(
    childRunId: string,
  ): Promise<PrivateRuntimeSnapshot["transcript"] | undefined> {
    const snapshot = childSnapshots.get(childRunId);
    if (!snapshot) return undefined;
    const open = snapshot.lifecycle !== "terminal";
    const entries: PrivateRuntimeSnapshot["transcript"][number][] = [];
    const found = await journal.discoverSubmissions(snapshot.child.identity, null);
    for (const { scope } of found.submissions) {
      const conversation = { ...scope, profileId: snapshot.child.execution.profileId };
      for (const entry of await roundEntries(conversation, true))
        entries.push(open && entry.status === "unknown" ? { ...entry, status: "running" } : entry);
      const text = await journal.conversation.readLatestAssistantText(conversation);
      if (text !== undefined && text.length > 0)
        entries.push({
          id: `assistant-${scope.submissionId}`,
          kind: "assistant",
          status: "completed",
          title: "assistant",
          content: text.slice(0, MAX_HISTORY_TEXT),
        });
    }
    return entries
      .slice(-MAX_HISTORY_ENTRIES)
      .map((entry) => ({ ...entry, content: redactor.text("transcript", entry.content) }));
  }
  const startupRecovery = new Map<string, JournalDiscoveryBatch>();
  try {
    for (const profile of profileCatalog.listProfiles()) {
      const identity = sessionIdentity(stateDirectory, profile.id);
      const discovery = await journal.discoverSubmissions(identity, null);
      startupRecovery.set(profile.id, {
        submissions: discovery.submissions,
        truncated: discovery.truncated,
      });
    }
  } catch (error) {
    await journal.close().catch(() => undefined);
    throw new Error("could not discover private runtime journal submissions", { cause: error });
  }
  async function refreshAssistantWindow(current: SessionContext): Promise<void> {
    if (current !== session) return;
    const generation = ++assistantWindowGeneration;
    const visible = visibleTranscriptEntries(
      current.profile.id,
      views.loadSessionView(current.identity),
      new Set(current.projection.submissions.map((submission) => submission.submissionId)),
      startupRecovery.get(current.profile.id),
    );
    const needed = visible.flatMap(({ view }) =>
      view !== undefined && view.text === undefined ? [view] : [],
    );
    const keys = new Set(needed.map(assistantDisplayKey));
    for (const key of assistantText.keys()) if (!keys.has(key)) assistantText.delete(key);
    const userKeys = new Set(visible.map(({ scope }) => assistantDisplayKey(scope)));
    for (const key of userText.keys()) if (!userKeys.has(key)) userText.delete(key);
    for (const key of toolResults.keys()) if (!userKeys.has(key)) toolResults.delete(key);
    for (const view of needed) {
      if (generation !== assistantWindowGeneration) return;
      if (!assistantText.has(assistantDisplayKey(view)))
        await refreshAssistantText(view, generation);
    }
    for (const { scope } of visible) {
      if (generation !== assistantWindowGeneration) return;
      await refreshUserText(scope, generation);
    }
  }
  /** The submissions a session is running now: their saved views do not exist until the turn ends. */
  function runningScopes(current: SessionContext): ConversationScope[] {
    const saved = new Set(views.loadSessionView(current.identity).map((view) => view.submissionId));
    return current.projection.submissions
      .filter(
        (submission) =>
          submission.disposition === "started" &&
          submission.terminal === null &&
          !submission.submissionId.startsWith("ready-") &&
          !saved.has(submission.submissionId),
      )
      .map((submission) => ({
        identity: current.identity,
        clientId: submission.clientId,
        submissionId: submission.submissionId,
        profileId: current.profile.id,
      }));
  }
  /** Reads what a run in flight has shown so far, so a client that attaches mid-run sees it. */
  async function refreshRunningWindow(current: SessionContext): Promise<void> {
    if (current !== session) return;
    const generation = assistantWindowGeneration;
    for (const scope of runningScopes(current)) {
      await refreshUserText(scope, generation);
    }
  }
  /** The transcript rows of the runs in flight: the prompt and the tool calls so far (the reply streams as progress). */
  function runningEntries(current: SessionContext): PrivateRuntimeSnapshot["transcript"] {
    return runningScopes(current).flatMap((scope) => {
      const key = assistantDisplayKey(scope);
      const user = userText.get(key);
      return [
        ...(user === undefined
          ? []
          : [
              {
                id: `user-${scope.submissionId}`,
                canonicalMessage: true as const,
                kind: "user" as const,
                status: "completed" as const,
                title: "you",
                content: user,
              },
            ]),
        // A call with no outcome yet is the one in flight, not an unknown result.
        ...(toolResults.get(key) ?? []).map((entry) =>
          entry.status === "unknown" ? { ...entry, status: "running" as const } : entry,
        ),
      ];
    });
  }
  function snapshotFor(
    session: SessionContext,
    catalog: ReturnType<typeof openPrivateProfileCatalog>,
    viewStore: SessionViewStore,
    configuredProviders: readonly PrivateRuntimeProvider[],
    profileDraftClientId: string,
    pendingApproval?: PrivateRuntimeApproval,
    activeStop?: PrivateRuntimeSnapshot["activeStop"],
  ): PrivateRuntimeSnapshot {
    const snapshot = makeSnapshotFor(
      session,
      catalog,
      viewStore,
      configuredProviders,
      profileDraftClientId,
      { epoch: savedEpoch, sequence: savedSequence },
      pendingApproval,
      activeStop,
      startupRecovery.get(session.profile.id),
      assistantText,
      userText,
    );
    const todos = runToolsFor(journal)?.todos.read(todoSessionKey(session.identity));
    const asks = runToolsFor(journal)?.asks.pendingFor(session.identity) ?? [];
    return {
      ...snapshot,
      ...(todos === undefined || todos.length === 0 ? {} : { todos }),
      ...(asks.length === 0 ? {} : { asks: asks as unknown as readonly ControlValue[] }),
      // Saved publications have their own bound and cannot evict the conversation window.
      transcript: [
        ...viewStore
          .loadContributions(session.identity)
          .filter((item) => item.profileId === session.profile.id)
          .map((item) => ({
            id: `plugin-${item.deliveryId}`,
            kind: "tool" as const,
            status: "completed" as const,
            tool: "plugin",
            // The card header names the package and what it said first; the body is the content.
            title: redactor.text(
              "transcript",
              `${item.pluginId} · ${(item.content.split("\n", 1)[0] ?? "").slice(0, 200)}`,
            ),
            content: item.content,
          })),
        ...(() => {
          const conversation = [...snapshot.transcript, ...runningEntries(session)].flatMap(
            (entry) => {
              if (entry.kind !== "assistant" || !entry.id.startsWith("assistant-")) return [entry];
              const submissionId = entry.id.slice("assistant-".length);
              const scope = visibleTranscriptEntries(
                session.profile.id,
                viewStore.loadSessionView(session.identity),
                new Set(session.projection.submissions.map((item) => item.submissionId)),
                startupRecovery.get(session.profile.id),
              ).find((item) => item.scope.submissionId === submissionId)?.scope;
              return [...(scope ? (toolResults.get(assistantDisplayKey(scope)) ?? []) : []), entry];
            },
          );
          const marked = withCompactionMarkers(
            conversation,
            viewStore
              .loadMarkers(session.identity)
              .filter((marker) => marker.profileId === session.profile.id),
          );
          const rows = userShell.entries(session.identity.sessionId, marked.at(-1)?.id);
          return placeUserCommands(marked, rows).slice(-MAX_HISTORY_ENTRIES);
        })(),
      ].map((entry) =>
        entry.kind === "user"
          ? entry
          : { ...entry, content: redactor.text("transcript", entry.content) },
      ),
      ...(onboarding ? { onboarding } : {}),
      ...(snapshot.savedSidebar.state.status !== "unavailable" &&
      catalog.loadProfile(session.profile.id)?.status === "available"
        ? {
            selectionRevision: issueClientSelectionToken(
              trustedSelection(session, profileDraftClientId),
            ),
          }
        : {}),
      queue: queueSnapshot(),
    };
  }
  const activeDispatches = new Set<Promise<void>>();
  /** The queue-head runs inside `activeDispatches`: one per admitted turn. */
  const turnDispatches = new Set<Promise<void>>();
  const activeTurns = new Map<string, ActiveTurn>();
  const sideAsks = new Map<string, AbortController>();
  const sessions = new Map<string, SessionContext>();
  const clientInstances = new Map<string, string>();
  const queue = new Map<
    string,
    {
      profileId?: string;
      receipt: JournalQueueReceipt;
      resumeAfterStop?: boolean;
      run?: () => Promise<void>;
      lease?: GenerationLease;
      releaseCustomization?: () => void;
    }
  >();
  /** Profiles with a submission between request and queue entry; their plugin hosts must stay. */
  const submittingProfiles: string[] = [];
  const visibleQueue = new Map<string, JournalQueueReceipt>();
  const recentTerminal = new Map<string, JournalQueueReceipt>();
  const childSnapshots = new Map<string, ChildWorkSnapshot>();
  /** What each running child says it is doing, by the child's session ID. */
  const childIntents = new Map<string, string>();
  /** What each child's provider calls reported, by the child's session ID then call; kept after it ends. */
  const childUsage = new Map<string, Map<string, ReturnType<typeof neutralUsage>>>();
  function childUsageOf(sessionId: string): ChildUsage | undefined {
    const calls = childUsage.get(sessionId);
    if (calls === undefined) return undefined;
    let [inputTokens, outputTokens, cachedInputTokens] = [0, 0, 0];
    let cost: number | undefined;
    for (const call of calls.values()) {
      inputTokens += call.inputTokens ?? 0;
      outputTokens += call.outputTokens ?? 0;
      cachedInputTokens += call.cachedInputTokens ?? 0;
      if (call.costUsd !== null) cost = (cost ?? 0) + Math.round(call.costUsd * 1e6);
    }
    return {
      inputTokens,
      outputTokens,
      cachedInputTokens,
      ...(cost === undefined ? {} : { costMicroUsd: cost }),
    };
  }
  function indexQueue(receipt: JournalQueueReceipt): void {
    const key = JSON.stringify(receipt.scope);
    if (
      receipt.state === "queued" ||
      receipt.state === "running" ||
      receipt.state === "suspended"
    ) {
      visibleQueue.set(key, receipt);
      recentTerminal.delete(key);
    } else {
      visibleQueue.delete(key);
      recentTerminal.delete(key);
      recentTerminal.set(key, receipt);
      if (recentTerminal.size > 64) {
        const oldest = [...recentTerminal].reduce((a, b) =>
          BigInt(a[1].version) < BigInt(b[1].version) ? a : b,
        );
        recentTerminal.delete(oldest[0]);
      }
    }
  }
  async function restoreQueue(): Promise<void> {
    try {
      const identity = sessionIdentity(stateDirectory, "");
      let afterSequence: string | undefined;
      do {
        const page = await journal.pageQueue(identity, afterSequence);
        for (const receipt of page.receipts) {
          queue.set(JSON.stringify(receipt.scope), { receipt });
          indexQueue(receipt);
          const child = receipt.enqueue.child;
          if (child) {
            for (const snapshot of await journal.children.read(
              child.snapshot.parent.execution.runId,
            ))
              childSnapshots.set(snapshot.child.execution.runId, snapshot);
          }
        }
        afterSequence = page.nextSequence;
      } while (afterSequence !== undefined);
    } catch (error) {
      throw new Error("could not enumerate durable queue admissions", { cause: error });
    }
  }
  const mcpContextOperations = new Map<string, McpContextOperationOwner>();
  const retentionSettingsPath = join(stateDirectory, "original-retention.json");
  const originalCollector = createOriginalCollector({
    directory: join(stateDirectory, "originals"),
    journal,
    ...(options.originalRetentionClock ? { now: options.originalRetentionClock } : {}),
    retentionDays: () => originalRetentionSettings(retentionSettingsPath).retentionDays,
    // A queued conversation can reference any predecessor, including across a restart.
    protectedNow: (scope) => {
      const context = mcpContextOperations.get(scope.identity.sessionId);
      if (
        context?.scope.identity.runtimeId === scope.identity.runtimeId &&
        context.scope.identity.historyId === scope.identity.historyId
      )
        return true;
      return (
        [...visibleQueue.values()].some(
          (receipt) =>
            receipt.scope.identity.runtimeId === scope.identity.runtimeId &&
            receipt.scope.identity.historyId === scope.identity.historyId &&
            receipt.scope.identity.sessionId === scope.identity.sessionId,
        ) ||
        [...activeTurns.values()].some(
          (turn) => turn.identity.sessionId === scope.identity.sessionId,
        )
      );
    },
  });
  const queueEpoch = randomUUID();
  let queueCursor = 0n;
  /** A stop or a failed turn holds only its own session's queued messages. */
  const queuePauses = new Map<
    string,
    { readonly identity: EventHistoryIdentity; readonly reason: "stopped" | "blocked" }
  >();
  const pauseSession = (identity: EventHistoryIdentity, reason: "stopped" | "blocked") => {
    queuePauses.set(pauseKey(identity), { identity, reason });
  };
  /** The runtime-wide holds: a failed promotion with no known session, a detach, a quit. */
  const pauseAllSessions = () => {
    for (const entry of queue.values()) pauseSession(entry.receipt.scope.identity, "blocked");
    for (const active of activeTurns.values()) pauseSession(active.identity, "blocked");
  };
  let queueMode: "fifo" | "single-controller" = "fifo";
  let queueController: string | null = null;
  let queueBusy = false;
  const continueAfterStop = new Set<string>();
  let arbitration = Promise.resolve();
  let queueLocked = false;
  const committedPluginEvents: CommittedPluginEvent[] = [];
  const pluginOwners = new Map<string, Admitted>();
  const pluginSessions = new Map<
    string,
    {
      origin: CommittedPluginEvent["origin"];
      admittedConfig: PluginHostJson;
      context: Extract<PluginObserverInput["context"], { kind: "session" }>;
    }
  >();
  const pluginAttachments = new Map<string, Set<string>>();
  /**
   * The profile a package reads. A draft this client edited that a save elsewhere has overtaken
   * is in conflict with the saved base: that is the draft's to resolve when it is saved, so the
   * package reads the saved profile instead of every command and panel refusing until restart.
   */
  function admitPluginConfig(connectionId: string, profileId: string) {
    const captured = profileCatalog.admitFollowingSaved(connectionId, profileId);
    return captured.status === "conflict"
      ? profileCatalog.admit(`saved-${connectionId}`, profileId)
      : captured;
  }
  function pluginConfigRevision(connectionId: string, profileId: string): string {
    const captured = admitPluginConfig(connectionId, profileId);
    if (captured.status !== "admitted") throw new Error("profile changed");
    return `sha256:${digest(
      JSON.stringify([
        profileId,
        captured.snapshot.revisions,
        captured.snapshot.profile.sections,
        skillSettingsStore.read().revision,
        workspaceIdentity,
      ]),
    )}`;
  }
  function pluginLayout(connectionId: string, profileId: string) {
    const captured = admitPluginConfig(connectionId, profileId);
    if (captured.status !== "admitted") throw new Error("profile changed");
    const layout = captured.snapshot.profile.sections.appearance.values["hostLayout"];
    if (layout === undefined) return [];
    if (!isPluginSlotSelections(layout)) throw new TypeError("invalid host layout");
    return layout;
  }
  portable = options.pluginRoute?.contributions
    ? new AttachmentContributions(
        options.pluginRoute.dispatcher,
        options.pluginRoute.contributions.presentation,
        options.pluginRoute.contributions.mode,
        pluginConfigRevision,
        pluginLayout,
        (delivery) => retainContribution(views, delivery),
      )
    : undefined;
  const durableJournal = { ...journal, conversation: { ...journal.conversation } };
  let pluginLifecycleActive = false;
  const networkDestinations = new PrivateNetworkDestinations(stateDirectory, workspaceDirectory);
  /** The reviewed manifest of an installed package. */
  function installedManifest(origin: string, packageId: string): PluginManifest | undefined {
    return options.pluginManagement
      ?.list()
      .packages.find(
        ({ binding }) =>
          binding.manifest.identity.origin === origin && binding.manifest.identity.id === packageId,
      )?.binding.manifest;
  }
  function setProfilePackage(
    profileId: string,
    origin: string,
    packageId: string,
    enabled: boolean | null,
    captureRestore?: (restore: () => void) => void,
    manifest: PluginManifest | undefined = installedManifest(origin, packageId),
  ): void {
    const editor = `plugin-enablement-${randomUUID()}`;
    const draft = profileCatalog.openDraft(editor, profileId);
    try {
      const current = profilePluginPackages(profileCatalog.resolve(editor, profileId));
      const wasEnabled = current.some(
        (item) => item.origin === origin && item.packageId === packageId && item.enabled,
      );
      const packages = current.filter(
        (item) => item.origin !== origin || item.packageId !== packageId,
      );
      if (enabled !== null) packages.push({ origin, packageId, enabled });
      const section = draft.sections.pluginConfiguration;
      const local = { ...section?.local };
      if (enabled === null) Reflect.deleteProperty(local, "hostPackages");
      else local["hostPackages"] = controlValue(packages);
      // Turning a package on offers its tools to the model once (a tool the person later turns
      // off stays off); turning it off withdraws them.
      if (enabled === true ? !wasEnabled : local["hostSelections"] !== undefined)
        local["hostSelections"] = controlValue(
          withPackageTools(
            local["hostSelections"],
            origin,
            packageId,
            enabled === true
              ? (manifest?.tools.map((tool) => tool.contributionId) ?? [])
              : undefined,
          ),
        );
      if (enabled === true && !wasEnabled && manifest) {
        const roles = withDefaultChildRoles(
          local["hostChildWork"],
          manifest,
          draft.sections.authReferences?.local,
          filePolicy.grants
            .filter((grant) => grant.operations.includes("read"))
            .map(({ id }) => id),
        );
        if (roles !== local["hostChildWork"]) local["hostChildWork"] = controlValue(roles);
      }
      profileCatalog.updateDraft(editor, profileId, {
        ...draft.sections,
        pluginConfiguration: {
          ...section,
          local,
        },
      });
      // Saving can publish before lock cleanup throws; retain compensation before entering it.
      captureRestore?.(() => {
        profileCatalog.discardDraft(editor, profileId);
        const restoring = profileCatalog.openDraft(editor, profileId);
        try {
          const sections = { ...restoring.sections };
          const previous = draft.sections.pluginConfiguration;
          if (previous) sections.pluginConfiguration = previous;
          else Reflect.deleteProperty(sections, "pluginConfiguration");
          profileCatalog.updateDraft(editor, profileId, sections);
          if (profileCatalog.saveDraft(editor, profileId).status !== "saved")
            throw new Error("profile enablement restore failed");
          const saved = profileCatalog.loadProfile(profileId);
          if (
            saved?.status !== "available" ||
            !isDeepStrictEqual(saved.definition.sections.pluginConfiguration, previous)
          )
            throw new Error("profile enablement restoration unconfirmed");
          profileCatalog.rebaseUnchangedDrafts(profileId);
          publishSavedChange();
        } finally {
          profileCatalog.discardDraft(editor, profileId);
        }
      });
      if (profileCatalog.saveDraft(editor, profileId).status !== "saved")
        throw new Error("profile enablement changed; try again");
      profileCatalog.discardDraft(editor, profileId);
      profileCatalog.rebaseUnchangedDrafts(profileId);
      publishSavedChange();
    } finally {
      profileCatalog.discardDraft(editor, profileId);
    }
  }
  function installedForProfile() {
    const installed = options.pluginManagement?.list() ?? { generation: "initial", packages: [] };
    const packages = profilePluginPackages(
      profileCatalog.resolve("plugin-list", session.profile.id),
    );
    return {
      ...installed,
      packages: installed.packages.map((item) => {
        const identity = item.binding.manifest.identity;
        const enabled =
          item.enabled &&
          packages.some(
            (entry) =>
              entry.origin === identity.origin && entry.packageId === identity.id && entry.enabled,
          );
        return {
          ...item,
          enabled,
          // Only a running package reads as disabled for a profile that does not enable it;
          // failed or unfinished cleanup must stay visible.
          state: enabled || item.state !== "active" ? item.state : ("disabled" as const),
          label: `${item.label}. Current profile: ${enabled ? "enabled" : "inactive"}.`,
        };
      }),
    };
  }
  const runtimeProvisioner = new RuntimeProvisioner({ root: join(stateDirectory, "runtimes") });
  const networkSecrets = new NetworkSecrets(stateDirectory, workspaceDirectory);
  const pluginSecrets = new PluginSecrets(stateDirectory, workspaceDirectory);
  /** What packages get beyond their own state that belongs to a session: its job table and the clients' editor. */
  function pluginSessionServices(): Pick<PluginHostServices, "jobs" | "openFile" | "openUrl"> {
    const sessionOf = (identity: PluginSessionIdentity) =>
      [...sessions.values()].find(
        (candidate) =>
          candidate.identity.runtimeId === identity.runtimeId &&
          candidate.identity.historyId === identity.historyId &&
          candidate.identity.sessionId === identity.sessionId,
      );
    return {
      jobs: ({ identity, packageId, title, stop }) => {
        const submissionId = randomUUID();
        const snapshot = runTools.jobs.startExternal({
          sessionKey: todoSessionKey(identity),
          scope: { clientId: `plugin:${packageId}`, submissionId },
          callId: `plugin-${submissionId}`,
          label: redactor.text("transcript", title),
          // Looked up at each event: the session's context is replaced when it is reopened.
          sink: (event) => {
            const target = sessionOf(identity);
            if (target) appendEvent(target, event, fanout);
          },
          stop,
        });
        return (
          snapshot && { report: (update) => void runTools.jobs.report(snapshot.jobId, update) }
        );
      },
      openFile: ({ identity, path, line }) => {
        if (!sessionOf(identity)) return false;
        return notify(fanout, "runtime.plugin.workspace.open", {
          sessionId: identity.sessionId,
          path,
          ...(line === undefined ? {} : { line }),
        });
      },
      openUrl: ({ identity, url }) => {
        if (!sessionOf(identity)) return false;
        return notify(fanout, "runtime.plugin.url.open", { sessionId: identity.sessionId, url });
      },
    };
  }
  /** The connection id a channel message is submitted under: no screen needs to be attached. */
  const CHANNEL_CONNECTION = "channel-runtime";
  /** Longest a routed message may wait for its turn before the channel is told it could not be completed. */
  const CHANNEL_TURN_LIMIT_MS = 30 * 60_000;
  const channelSubmissions = new Map<string, () => void>();
  /** What the application does for channel packages: run a routed message, answer an approval once, show what happened. */
  function pluginChannelServices(): NonNullable<PluginHostServices["channels"]> {
    return {
      // A message becomes a turn of the open session, and only when that session is the routed profile's.
      redact: (text: string) => redactor.text("transcript", text),
      loopbackDevelopment: options.channelLoopbackDevelopment ?? false,
      deliver: async (input: ChannelDelivery, started) => {
        const current = session;
        if (current.profile.id !== input.instance.profileId) return undefined;
        const clientId = clientInstances.get(CHANNEL_CONNECTION) ?? CLIENT_ID;
        const submissionId = randomUUID();
        started(submissionId);
        let settle!: () => void;
        const completed = new Promise<void>((finish) => {
          settle = finish;
        });
        channelSubmissions.set(submissionId, settle);
        const limit = setTimeout(settle, CHANNEL_TURN_LIMIT_MS);
        try {
          const submitted = await dispatchCore(
            encodeRpcRequest("client.session.submit", submissionId, {
              sequenceId: submissionId,
              selectionRevision: issueClientSelectionToken(
                trustedSelection(current, CHANNEL_CONNECTION),
              ),
              payload: { text: input.text },
            }),
            "user",
            () => false,
            CHANNEL_CONNECTION,
          );
          const result = submitted && parseRpcEnvelope(submitted);
          if (!result || result.kind !== "response" || "error" in result) return undefined;
          await completed;
          if (
            views.readSessionView(current.identity, clientId, submissionId)?.status !== "completed"
          )
            return undefined;
          return await journal.conversation.readLatestAssistantText({
            identity: current.identity,
            clientId,
            submissionId,
            profileId: input.instance.profileId,
          });
        } finally {
          clearTimeout(limit);
          channelSubmissions.delete(submissionId);
        }
      },
      // Only once or deny, through the same consent path as the screen; never a saved grant.
      decide: (approvalId, decision) =>
        serializeQueue(async () => {
          const entry = approvalRecords.get(approvalId);
          const command = pendingCommandApprovals.has(approvalId);
          if (!entry || entry.receipt || (!command && !pendingApprovals.has(approvalId)))
            return false;
          const choice = decision === "approve" ? "allow-once" : "deny";
          if (!command) approvalReviews.admit(approvalId, choice, undefined);
          await grantRoutes(command ? "client.command.approval.decide" : "client.approval.decide", {
            [command ? "target" : "approval"]: entry.target,
            decision: choice,
          });
          return true;
        }).catch((error: unknown) => {
          // The channel tells a settled approval from a failed decision by the rejection.
          reportFailure("a remote approval decision failed", error);
          throw error;
        }),
      record: (entry: ChannelRecord, listed: boolean) => {
        notify(fanout, "runtime.plugin.channel.record", { ...entry });
        if (!listed || !entry.event.startsWith("approval-")) return;
        // The Jobs tray is where the person sees it: one finished line per remote answer.
        const target = sessions.get(entry.profileId) ?? session;
        const submissionId = randomUUID();
        const snapshot = runTools.jobs.startExternal({
          sessionKey: todoSessionKey(target.identity),
          scope: { clientId: `channel:${entry.channel}`, submissionId },
          callId: `channel-${submissionId}`,
          label: redactor.text(
            "transcript",
            `${entry.channel}: ${entry.detail}${entry.sender === undefined ? "" : ` (${entry.sender})`}`,
          ),
          sink: (event) => appendEvent(target, event, fanout),
          stop: undefined,
        });
        if (snapshot)
          void runTools.jobs.report(snapshot.jobId, {
            status: entry.event === "approval-refused" ? "failed" : "exited",
            exitCode: entry.event === "approval-refused" ? 1 : 0,
          });
      },
    };
  }
  /** Wake sessions waiting for the packages to be ready to serve (see `openWakeSession`). */
  const pluginReadyListeners = new Set<() => void>();
  const managedPlugins =
    options.pluginManagement || options.pluginRoute
      ? undefined
      : createPluginRuntime({
          stateDirectory,
          workspaceDirectory,
          managedRuntimes: runtimeProvisioner,
          runtimeId: sessionIdentity(stateDirectory, "").runtimeId,
          enableProfile: (profileId, origin, packageId, captureRestore, manifest) =>
            setProfilePackage(profileId, origin, packageId, true, captureRestore, manifest),
          services: {
            secrets: pluginSecrets,
            ...pluginSessionServices(),
            channels: pluginChannelServices(),
          },
          grants: journal.grants,
          credentials: async (reference, _destination, context) => {
            // A secret the user stored for this destination wins; it never leaves the host.
            const stored = networkSecrets.header(reference);
            if (stored) return stored;
            const captured = context.occurrence
              .admittedConfig as unknown as ProfileAdmissionSnapshot;
            const credentialBinding = providerBindingFor(captured.profile, providers);
            if (!credentialBinding || credentialBinding.credentialReference !== reference)
              throw new Error("credential reference unavailable for this profile");
            return { Authorization: `Bearer ${credentialBinding.selection.apiKey}` };
          },
          consent: {
            get enforcement() {
              return grantService.enforcement;
            },
            request: requestPluginConsent,
          },
          purgeProfiles: () => profileCatalog.listProfiles().map(({ id }) => id),
          hosted: (profileId) =>
            profileId === selectedId ||
            submittingProfiles.includes(profileId) ||
            [...queue.values()].some((entry) => entry.profileId === profileId) ||
            [...activeTurns.values()].some((turn) => turn.session.profile.id === profileId),
          profiles: () =>
            profileCatalog.listProfiles().flatMap(({ id }) => {
              const captured = profileCatalog.admit("plugin-runtime", id);
              if (captured.status !== "admitted") return [];
              return [
                {
                  profileId: id,
                  packages: profilePluginPackages(captured.snapshot.profile),
                  configRevision: `sha256:${digest(
                    JSON.stringify([
                      id,
                      captured.snapshot.revisions,
                      captured.snapshot.profile.sections,
                      skillSettingsStore.read().revision,
                      workspaceIdentity,
                    ]),
                  )}`,
                  config: controlValue(captured.snapshot) as PluginHostJson,
                },
              ];
            }),
          activate: (active) => {
            if (!managedPlugins) return;
            options = {
              ...options,
              pluginRoute: {
                dispatcher: managedPlugins.dispatcher,
                events: managedPlugins.events,
                contributions: managedPlugins.contributions,
                authenticateAttachment: (connectionId, _attachmentId, identity) =>
                  savedSubscribers.has(connectionId) &&
                  [...sessions.values()].some(
                    (current) => current.identity.sessionId === identity.sessionId,
                  ),
                permissions: (profile) => managedPlugins.permissions(profile.profileId),
                holds: (profileId, pkg, capability) =>
                  managedPlugins.holds(profileId, pkg, capability),
              },
            };
            managedPlugins.dispatcher.bindToolConsent(
              grantService.enforcement,
              requestPluginConsent,
            );
            portable ??= new AttachmentContributions(
              managedPlugins.dispatcher,
              managedPlugins.contributions.presentation,
              managedPlugins.contributions.mode,
              pluginConfigRevision,
              pluginLayout,
              (delivery) => retainContribution(views, delivery),
            );
            setPluginLifecycle(active);
            for (const listener of pluginReadyListeners) listener();
            if (active)
              for (const current of sessions.values()) rememberSession(current.profile.id, current);
          },
        });
  let installBaselineClient: string | undefined;
  const captureInstallRequestImpact: CapturePluginRequestImpact = async (input) => {
    if (input.profileId === undefined)
      return unavailableInstallImpact("profile request snapshot unavailable", async () => true);
    const profileId = input.profileId;
    const user = input.user;
    const baselineClient = (installBaselineClient ??= randomUUID());
    const read = () =>
      skillSettingsStore.withSnapshot((settings) => {
        const before = profileCatalog.admit(baselineClient, profileId);
        const after = profileCatalog.admit(user, profileId);
        const beforeProvider =
          before.status === "admitted"
            ? providerBindingFor(before.snapshot.profile, providers)
            : undefined;
        const selectedProvider =
          after.status === "admitted"
            ? providerBindingFor(after.snapshot.profile, providers)
            : undefined;
        return {
          settings,
          before,
          after,
          beforeProvider,
          selectedProvider,
          key: digest(
            JSON.stringify({
              before: installProfileIdentity(before),
              after: installProfileIdentity(after),
              settingsRevision: settings.revision,
              beforeProvider: installProviderIdentity(beforeProvider),
              selectedProvider: installProviderIdentity(selectedProvider),
            }),
          ),
        };
      });
    try {
      const captured = read();
      const capturedMcp = mcpConnections.references(profileId);
      const capturedMcpKey = JSON.stringify(capturedMcp);
      const capturedKey = captured.key;
      const current = async () => {
        try {
          return (
            workspaceIdentityIsCurrent() &&
            read().key === capturedKey &&
            JSON.stringify(mcpConnections.references(profileId)) === capturedMcpKey
          );
        } catch {
          return false;
        }
      };
      if (captured.before.status !== "admitted" || captured.after.status !== "admitted")
        return unavailableInstallImpact("resolved profile request snapshot unavailable", current);
      const before = captured.before.snapshot,
        after = captured.after.snapshot;
      const effective = (snapshot: ProfileAdmissionSnapshot) => {
        const revision = snapshot.revisions.find(
          (item) => item.profileId === profileId && item.status === "available",
        );
        if (!revision || revision.status !== "available")
          throw new Error("profile revision unavailable");
        const selected = resolveEffectiveSkillSettings({
          snapshot: captured.settings,
          workspaceIdentity,
          profileId,
          profileRevision: revision.revision,
          profileSkills: snapshot.profile.sections.skills,
          ...(cliSkillSelection === undefined ? {} : { cliSelection: cliSkillSelection }),
        });
        if (selected.disabledSkillIds.length) throw new Error("selected Skills unavailable");
        return selected.enabledSkillIds;
      };
      const beforeIds = effective(before),
        afterIds = effective(after);
      const authority = await grantService.enforcement.capture(profileId);
      const first = await runtime.capturePreviewSkills(beforeIds, profileId);
      const second =
        JSON.stringify(beforeIds) === JSON.stringify(afterIds)
          ? first
          : await runtime.capturePreviewSkills(afterIds, profileId);
      const firstSkillIdentity = digest(JSON.stringify(first.skills));
      const secondSkillIdentity =
        second === first ? firstSkillIdentity : digest(JSON.stringify(second.skills));
      const isCurrent = async () => {
        if (!first.hasCurrentAuthority() || !second.hasCurrentAuthority() || !(await current()))
          return false;
        // Installation evidence describes current files, unlike an admitted run's frozen guidance.
        const latestFirst = first.skills.length
          ? await runtime.capturePreviewSkills(beforeIds, profileId)
          : first;
        const latestSecond =
          second === first
            ? latestFirst
            : second.skills.length
              ? await runtime.capturePreviewSkills(afterIds, profileId)
              : second;
        return (
          latestFirst.status === "ready" &&
          latestSecond.status === "ready" &&
          digest(JSON.stringify(latestFirst.skills)) === firstSkillIdentity &&
          (latestSecond === latestFirst ||
            digest(JSON.stringify(latestSecond.skills)) === secondSkillIdentity) &&
          latestFirst.hasCurrentAuthority() &&
          (latestSecond === latestFirst || latestSecond.hasCurrentAuthority()) &&
          (await latestFirst.isCurrent()) &&
          (latestSecond === latestFirst || (await latestSecond.isCurrent())) &&
          grantService.enforcement.current(profileId, authority) &&
          (await current())
        );
      };
      if (first.status !== "ready" || second.status !== "ready" || !(await isCurrent()))
        return unavailableInstallImpact("selected Skill request snapshot unavailable", current);
      const instructions = (snapshot: ProfileAdmissionSnapshot, skills: typeof first) => {
        const text = snapshot.profile.sections.instructions.values["text"];
        if (typeof text !== "string") throw new Error("profile instructions unavailable");
        const result = composeInstructions(text, skills.skills, skills.skills.length > 0);
        if (
          providers.some(
            (binding) =>
              binding.selection.apiKey.length > 0 &&
              reflectsSelectedCredential(result, binding.selection.apiKey),
          )
        )
          throw new Error("request instructions unavailable");
        return result;
      };
      const configuration = after.profile.sections.pluginConfiguration;
      const prospective: ResolvedProfile = {
        ...after.profile,
        sections: {
          ...after.profile.sections,
          pluginConfiguration: {
            ...configuration,
            values: {
              ...configuration.values,
              hostPackages: [
                ...profilePluginPackages(after.profile)
                  .filter(
                    (pkg) =>
                      pkg.origin !== input.proposed.origin || pkg.packageId !== input.proposed.id,
                  )
                  .map((pkg) => ({ ...pkg })),
                { origin: input.proposed.origin, packageId: input.proposed.id, enabled: true },
              ],
            },
          },
        },
      };
      return {
        value: comparePluginRequests({
          provider: captured.selectedProvider,
          beforeProvider: captured.beforeProvider,
          before: {
            profile: before.profile,
            instructions: instructions(before, first),
            skillResources: first.skills.length > 0,
            manifests: input.before,
            enabled: input.enabled,
          },
          after: {
            profile: prospective,
            instructions: instructions(after, second),
            skillResources: second.skills.length > 0,
            manifests: input.after,
            enabled: input.enabled,
          },
          allowWrite: filePolicy.grants.some((grant) => grant.operations.includes("write")),
          allowCommand:
            options.commandPolicy !== undefined ||
            authority.grants.some(
              (grant) =>
                grant.profileId === profileId &&
                grant.status === "active" &&
                grant.selector.family === "command" &&
                (grant.scope.kind === "all-workspaces" ||
                  grant.scope.workspaceId === workspaceIdentity),
            ),
          externalTools: selectMcpTools !== undefined || Object.keys(capturedMcp).length > 0,
        }),
        isCurrent,
      };
    } catch {
      return unavailableInstallImpact("profile request composition unavailable", async () => false);
    }
  };
  if (managedPlugins)
    options = {
      ...options,
      pluginManagement: new PrivatePluginManagement({
        stateDirectory,
        workspaceDirectory,
        host: managedPlugins.host,
        captureRequestImpact: captureInstallRequestImpact,
        provisioner: runtimeProvisioner,
      }),
    };
  if (!managedPlugins) setPluginLifecycle(options.pluginRoute !== undefined);
  class SavedPluginReconciliationError extends Error {
    constructor(cause: unknown) {
      super(
        "Profile changes were saved, but plugin reconciliation failed; live plugin state may not match saved bindings. Inspect plugin status before retrying.",
        { cause },
      );
    }
  }
  const reconcilePluginHosts = async () => {
    try {
      await managedPlugins?.refresh({ retainUnchangedHosts: true });
    } catch (error) {
      throw new SavedPluginReconciliationError(error);
    }
  };
  const persistedProfileChanged = async () => {
    try {
      await reconcilePluginHosts();
    } finally {
      publishSavedChange();
    }
  };
  /**
   * A copy of a profile (a new session) keeps the packages enabled in it, so it also keeps the
   * capabilities their installs were approved for; without them every plugin effect is refused.
   */
  const copyPluginGrants = async (sourceId: string, copyId: string) => {
    const grants = (await journal.grants.read(sourceId)).grants.filter(
      (grant) => grant.family === "plugin" && grant.status === "active",
    );
    if (grants.length === 0) return;
    const target = await journal.grants.read(copyId);
    const consentId = randomUUID();
    await journal.grants.approve(
      grants.map((grant) => ({
        approvalId: randomUUID(),
        consentId,
        profileId: copyId,
        workspaceId: grant.scope.kind === "workspace" ? grant.scope.workspaceId : workspaceIdentity,
        incarnation: target.incarnation,
        expectedEpoch: target.epoch,
        userOrigin: "profile-copy",
        executionId: consentId,
        configRevision: `copied-from:${sourceId}`,
        operationDigest: grant.id,
        riskRevision: grant.id,
        scope: grant.scope,
        selector: grant.selector,
        grantId: randomUUID(),
        highRiskConfirmed: true,
      })),
      new Date().toISOString(),
    );
  };
  /** Applies a provider binding (and its controls) to the connection's draft of the profile. */
  const applyBinding = (
    connectionId: string,
    profileId: string,
    credentialReference: string,
    modelReference: string,
    binding: PrivateRuntimeProvider,
    controls: ModelControls,
  ): boolean => {
    const draft = profileCatalog.getDraft(connectionId, profileId);
    if (!draft) return false;
    const authReferences = draft.sections.authReferences ?? {};
    profileCatalog.updateDraft(connectionId, profileId, {
      ...draft.sections,
      authReferences: {
        ...authReferences,
        local: {
          ...authReferences.local,
          credentialReference,
          modelReference,
          providerChoice: { kind: "core", bindingId: providerBindingIdentity(binding) },
          modelControls: Object.keys(controls).length ? JSON.stringify(controls) : REMOVE,
        },
      },
    });
    return true;
  };
  /** A model chosen for the session before a restart is the draft's choice again once reopened. */
  const restoreSessionModel = (connectionId: string, profileId: string): void => {
    const remembered = modelSelection.read(profileId);
    const local = profileCatalog.getDraft(connectionId, profileId)?.sections.authReferences?.local;
    if (
      !remembered ||
      (local?.["credentialReference"] === remembered.credentialReference &&
        local["modelReference"] === remembered.modelReference)
    )
      return;
    const binding = providerBindingForReferences(
      remembered.credentialReference,
      remembered.modelReference,
      providers,
    );
    if (!binding) return;
    try {
      const controls = validateModelControls(
        providerFamily(binding),
        binding.selection.model,
        remembered.modelControls === undefined ? {} : JSON.parse(remembered.modelControls),
      );
      withModelControls(binding, controls);
      applyBinding(
        connectionId,
        profileId,
        remembered.credentialReference,
        remembered.modelReference,
        binding,
        controls,
      );
    } catch {
      // A choice that no longer validates is dropped; the picker asks again.
      modelSelection.forget(profileId);
    }
  };
  function sessionPluginEvent(
    sessionId: string,
    phase: "session.opened" | "session.attached" | "session.detached" | "session.closed",
  ): void {
    if (!pluginLifecycleActive || !options.pluginRoute?.events.hasConsumers) return;
    const captured = pluginSessions.get(sessionId);
    if (!captured) return;
    committedPluginEvents.push({
      origin: captured.origin,
      admittedConfig: captured.admittedConfig,
      event: {
        phase,
        eventId: randomUUID(),
        revision: randomUUID(),
        outcome: "completed",
        relatedId: null,
        subject: { kind: "none" },
        context: captured.context,
      },
    });
    publishPluginEvents();
  }
  function trackSessionAttachment(
    connectionId: string,
    sessionId: string,
    encoded: RpcEnvelope,
  ): void {
    if (!pluginLifecycleActive || encoded.kind !== "response" || !("result" in encoded)) return;
    let attached = pluginAttachments.get(connectionId);
    if (!attached) pluginAttachments.set(connectionId, (attached = new Set()));
    // A returned session replaces this connection's view, not another connection's attachment.
    for (const previous of attached) {
      if (previous === sessionId) continue;
      attached.delete(previous);
      sessionPluginEvent(previous, "session.detached");
    }
    if (!attached.has(sessionId)) {
      attached.add(sessionId);
      sessionPluginEvent(sessionId, "session.attached");
    }
  }
  function rememberSession(profileId: string, current: SessionContext): void {
    sessions.set(profileId, current);
    if (!pluginLifecycleActive) return;
    if (!pluginSessions.has(current.identity.sessionId)) {
      pluginSessions.set(current.identity.sessionId, {
        admittedConfig: controlValue(current.profile) as PluginHostJson,
        origin: {
          profileId: current.execution.profileId,
          configRevision: current.execution.configRevision,
          submissionId: null,
        },
        context: { kind: "session", ...current.identity },
      });
      sessionPluginEvent(current.identity.sessionId, "session.opened");
    }
  }
  function publishPluginEvents(): void {
    if (!options.pluginRoute || queueLocked) return;
    for (const event of committedPluginEvents.splice(0)) options.pluginRoute.events.publish(event);
  }
  function pluginEvent(
    admitted: Admitted,
    phase: PluginObserverPhase,
    outcome: PluginObserverInput["outcome"],
    relatedId: string | null = null,
    revision = admitted.admission.sequence,
    usage?: PluginModelUsage,
    message?: PluginCommittedMessage,
    tool?: PluginToolFinish,
  ): void {
    if (!pluginLifecycleActive || !options.pluginRoute?.events.hasConsumers) return;
    const { scope } = admitted.admission;
    const value: CommittedPluginEvent = {
      admittedConfig: controlValue(admitted.admission.profile) as PluginHostJson,
      origin: {
        profileId: admitted.admission.profileId,
        configRevision: admitted.execution.configRevision,
        submissionId: scope.submissionId,
      },
      event: {
        phase,
        eventId: randomUUID(),
        revision,
        outcome,
        relatedId,
        subject: { kind: "none" },
        context: {
          kind: "operation",
          scope: {
            ...scope.identity,
            ...admitted.execution,
            operationId: scope.submissionId,
          },
        },
        ...(usage ? { usage } : {}),
        ...(message ? { message } : {}),
        ...(tool ? { tool } : {}),
      },
    };
    options.pluginRoute.events.commit(value);
    if (phase === "approval.resolved") {
      for (let index = committedPluginEvents.length - 1; index >= 0; index--) {
        const pending = committedPluginEvents[index];
        if (!pending) continue;
        if (
          (pending.event.phase === "approval.waiting" || pending.event.phase === "run.blocked") &&
          pending.event.relatedId === relatedId &&
          JSON.stringify(pending.event.context) === JSON.stringify(value.event.context)
        )
          committedPluginEvents.splice(index, 1);
      }
    }
    committedPluginEvents.push(value);
    publishPluginEvents();
  }
  function setPluginLifecycle(active: boolean): void {
    if (active === pluginLifecycleActive) return;
    pluginLifecycleActive = active;
    if (!active) {
      Object.assign(journal, durableJournal);
      pluginSessions.clear();
      pluginAttachments.clear();
      pluginOwners.clear();
      committedPluginEvents.length = 0;
      return;
    }
    const durable = durableJournal;
    const messages = new WeakMap<Admitted, Set<string>>();
    const wrapped: typeof journal = {
      ...durable,
      async recordIntent(scope, effectId, operation) {
        const receipt = await durable.recordIntent(scope, effectId, operation);
        const owner = pluginOwners.get(JSON.stringify(scope));
        if (receipt.created && owner && classifyUsageRequest(effectId))
          pluginEvent(owner, "model.requested", "pending", effectId, receipt.sequence);
        return receipt;
      },
      async recordResult(scope, effectId, outcome) {
        const receipt = await durable.recordResult(scope, effectId, outcome);
        const owner = pluginOwners.get(JSON.stringify(scope));
        if (receipt.created && owner)
          pluginEvent(
            owner,
            classifyUsageRequest(effectId)
              ? "model.completed"
              : outcome === "completed"
                ? "tool.completed"
                : "tool.failed",
            outcome === "completed"
              ? "completed"
              : outcome === "cancelled"
                ? "cancelled"
                : "failed",
            effectId,
            receipt.sequence,
          );
        return receipt;
      },
      conversation: {
        ...durable.conversation,
        async appendRecord(input) {
          const record = await durable.conversation.appendRecord(input);
          const owner = pluginOwners.get(
            JSON.stringify({
              identity: input.identity,
              clientId: input.clientId,
              submissionId: input.submissionId,
            }),
          );
          if (owner && record.kind !== "tool-result") {
            let seen = messages.get(owner);
            if (!seen) {
              seen = new Set();
              messages.set(owner, seen);
            }
            if (!seen.has(record.sequence)) {
              seen.add(record.sequence);
              pluginEvent(
                owner,
                "message.committed",
                "completed",
                record.recordId,
                record.sequence,
                undefined,
                (record.kind === "user-message" || record.kind === "assistant-message") &&
                  options.pluginRoute?.events.wantsCommittedText()
                  ? committedMessage(
                      record.kind === "user-message" ? "user" : "assistant",
                      record.content,
                      (text) => redactor.text("transcript", text),
                    )
                  : undefined,
              );
            }
          }
          return record;
        },
      },
    };
    Object.assign(journal, wrapped);
  }
  const queueFollowers = new Set<string>();
  const committedApprovals = new Map<string, JournalApprovalReceipt>();
  const approvalRecords = new ChangeNotifyingMap<
    string,
    {
      readonly scope: JournalScope;
      readonly session: SessionContext;
      readonly execution: SessionContext["execution"];
      readonly target: ControlValue;
      readonly settle: (decision: JournalApprovalReceipt["decision"]) => void;
      receipt?: JournalApprovalReceipt;
    }
  >(() => updateIdle());
  const queueReplay: { cursor: string; frame: Uint8Array }[] = [];
  function serializeQueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = arbitration.then(async () => {
      queueLocked = true;
      try {
        return await operation();
      } finally {
        queueLocked = false;
        publishPluginEvents();
      }
    });
    arbitration = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  function queueSnapshot(): NonNullable<PrivateRuntimeSnapshot["queue"]> {
    const receipts = [...visibleQueue.values(), ...recentTerminal.values()].toSorted((a, b) =>
      BigInt(a.admissionSequence) < BigInt(b.admissionSequence) ? -1 : 1,
    );
    return {
      epoch: queueEpoch,
      cursor: queueCursor.toString(),
      providerCapacity: 1,
      pausedSessions: [...queuePauses.values()].map((pause) => pause.identity),
      mode: queueMode,
      approvals: [...committedApprovals.values()],
      waitingApprovals: [...approvalRecords].flatMap(([approvalId, entry]) =>
        entry.receipt ? [] : [{ approvalId, target: entry.target }],
      ),
      controller: queueController,
      children: [...childSnapshots.values()].map(
        ({ child, parent, role, lifecycle, outcome, retirement, result, handoffs, served }) => ({
          child,
          parent,
          roleLabel: role.label,
          // The binding reference is opaque (`credential-<id>:<digest>`); a client names the model.
          ...optionalModel(
            providerBindingForReferences(role.credentialReference, role.modelReference, providers),
          ),
          lifecycle,
          outcome,
          retirement,
          handoff: handoffs?.length ? "accepted" : result ? "available" : null,
          ...(childWork.isolated(child.execution.runId) ? { isolated: true } : {}),
          ...(served === undefined ? {} : { served }),
          ...(lifecycle === "terminal" || !childIntents.has(child.identity.sessionId)
            ? {}
            : { intent: childIntents.get(child.identity.sessionId) ?? "" }),
          ...(result === null ? {} : { resultText: result.text.slice(0, 16384) }),
          ...(childUsage.has(child.identity.sessionId)
            ? { usage: childUsageOf(child.identity.sessionId) as ChildUsage }
            : {}),
        }),
      ),
      rows: receipts.map(queueRow),
    };
  }
  function queueRow(receipt: JournalQueueReceipt) {
    return {
      scope: receipt.scope,
      admissionSequence: receipt.admissionSequence,
      state: receipt.state,
      version: receipt.version,
      profileId: receipt.enqueue.profileId,
      text:
        isRecord(receipt.enqueue.message) && typeof receipt.enqueue.message["text"] === "string"
          ? receipt.enqueue.message["text"].slice(0, 200)
          : "",
    };
  }
  function fanout(frame: Uint8Array): boolean {
    let sent = false;
    const notice = parseRpcEnvelope(frame);
    for (const [connectionId, send] of savedNoticeChannels) {
      try {
        let outgoing = frame;
        if (
          notice.kind === "notification" &&
          isRecord(notice.params) &&
          isRecord(notice.params["snapshot"])
        ) {
          const snapshot = notice.params["snapshot"];
          const profile = snapshot["profile"];
          if (isRecord(profile) && typeof profile["id"] === "string") {
            const { selectionRevision: _originSelection, ...retained } = snapshot;
            outgoing = encodeRpcNotification(
              notice.method,
              controlValue({
                ...notice.params,
                snapshot: {
                  ...retained,
                  ...(profileCatalog.loadProfile(profile["id"])?.status === "available"
                    ? { selectionRevision: selectionToken(profile["id"], connectionId) }
                    : {}),
                },
              }) as ControlObject,
            );
          }
        }
        sent = send(outgoing) || sent;
      } catch {
        /* Other recipients still receive the commit. */
      }
    }
    return sent;
  }
  function publishQueue(): void {
    queueCursor++;
    const frame = encodeRpcNotification(
      "runtime.queue.changed",
      controlValue(queueSnapshot()) as ControlObject,
    );
    queueReplay.push({ cursor: queueCursor.toString(), frame });
    if (queueReplay.length > 64) queueReplay.shift();
    for (const id of queueFollowers) {
      try {
        if (savedNoticeChannels.get(id)?.(frame)) continue;
      } catch {
        /* A dead client cannot roll back a queue commit. */
      }
      queueFollowers.delete(id);
    }
  }
  function trustedSelection(current: SessionContext, connectionId: string) {
    const admission = profileCatalog.admit(connectionId, current.profile.id);
    return {
      identity: current.identity,
      clientId: clientInstances.get(connectionId) ?? CLIENT_ID,
      profileDraftClientId: connectionId,
      execution: current.selectionExecution,
      selectionRevision: digest(JSON.stringify(admission)),
      selectionReferences: {
        workspace: workspaceIdentity,
        ...(selectMcpTools ? {} : mcpConnections.references(current.profile.id)),
        skills: String(skillSettingsGeneration),
        commandApproval: digest(JSON.stringify(commandApprovalOptionsFor(current.profile.id))),
        // A saved binding whose account was removed must not make the runtime unopenable;
        // admission reports it as unavailable instead of throwing.
        providerBinding: providerBindingIdentity(
          admission.status === "admitted"
            ? providerBindingFor(admission.snapshot.profile, providers)
            : undefined,
        ),
      },
    };
  }
  function selectionToken(profileId: string, connectionId: string): string {
    let current = sessions.get(profileId);
    if (!current) {
      const profile = profileCatalog.loadProfile(profileId);
      if (profile?.status !== "available") throw new Error("selection profile unavailable");
      current = initialSession(stateDirectory, profile.definition, providers.length > 0);
      rememberSession(profileId, current);
    }
    return issueClientSelectionToken(trustedSelection(current, connectionId));
  }
  function promoteQueue(): void {
    let attempted: { readonly receipt: JournalQueueReceipt } | undefined;
    void serializeQueue(async () => {
      if (closing || queueBusy || activeTurns.size >= MAX_ACTIVE_SESSIONS) return;
      const head = [...queue.values()]
        .filter((entry) => {
          if (entry.receipt.state !== "queued") return false;
          const pause = queuePauses.get(pauseKey(entry.receipt.scope.identity));
          return !pause || (pause.reason === "stopped" && entry.resumeAfterStop);
        })
        .toSorted((a, b) =>
          BigInt(a.receipt.admissionSequence) < BigInt(b.receipt.admissionSequence) ? -1 : 1,
        )[0];
      if (!head?.run) return;
      attempted = head;
      head.receipt = await journal.transitionQueue({
        scope: head.receipt.scope,
        expectedVersion: head.receipt.version,
        state: "running",
      });
      indexQueue(head.receipt);
      queueBusy = true;
      publishQueue();
      let work: Promise<void>;
      work = head
        .run()
        .then(
          () => undefined,
          () => {
            pauseSession(head.receipt.scope.identity, "blocked");
          },
        )
        .then(async () => {
          await serializeQueue(async () => {
            const view = views
              .loadSessionView(head.receipt.scope.identity)
              .find(
                (candidate) =>
                  candidate.clientId === head.receipt.scope.clientId &&
                  candidate.submissionId === head.receipt.scope.submissionId,
              );
            const state =
              view?.status === "completed"
                ? "completed"
                : view?.status === "stopped"
                  ? "cancelled"
                  : "failed";
            if (!view || view.status === "reconciliation-required")
              pauseSession(head.receipt.scope.identity, "blocked");
            head.receipt = await journal.transitionQueue({
              scope: head.receipt.scope,
              expectedVersion: head.receipt.version,
              state,
            });
            indexQueue(head.receipt);
            const stopKey =
              JSON.stringify(head.receipt.scope.identity) + head.receipt.scope.submissionId;
            if (
              continueAfterStop.delete(stopKey) &&
              view?.status === "stopped" &&
              controllingUsers.size > 0
            )
              queuePauses.delete(pauseKey(head.receipt.scope.identity));
            queueBusy = false;
            publishQueue();
          });
          return undefined;
        })
        .catch((error: unknown) => {
          reportFailure("a queued turn could not be completed; its session is paused", error);
          pauseSession(head.receipt.scope.identity, "blocked");
          queueBusy = false;
          publishQueue();
        })
        .finally(() => {
          head.lease?.release();
          head.releaseCustomization?.();
          delete head.releaseCustomization;
          delete head.lease;
          pluginOwners.delete(JSON.stringify(head.receipt.scope));
          activeDispatches.delete(work);
          turnDispatches.delete(work);
          promoteQueue();
          updateIdle();
        });
      activeDispatches.add(work);
      turnDispatches.add(work);
    }).catch((error: unknown) => {
      reportFailure("a queued turn could not be promoted; its session is paused", error);
      if (attempted) pauseSession(attempted.receipt.scope.identity, "blocked");
      else pauseAllSessions();
      publishQueue();
    });
  }
  async function commitApproval(
    approvalId: string,
    target: ControlValue,
    decision: JournalApprovalReceipt["decision"],
  ): Promise<JournalApprovalReceipt> {
    const committed = committedApprovals.get(approvalId);
    if (committed) {
      const targetDigest = digest(parseControlFrame(asJsonFrame(target)).logicalIdentity);
      if (committed.targetDigest !== targetDigest || committed.decision !== decision)
        throw new Error("approval decision conflict");
      return committed;
    }
    const entry = approvalRecords.get(approvalId);
    if (!entry || JSON.stringify(entry.target) !== JSON.stringify(target))
      throw new Error("approval target changed or unavailable");
    const receipt = await journal.resolveApproval({
      scope: entry.scope,
      approvalId,
      target,
      decision,
    });
    if (!entry.receipt) {
      entry.receipt = receipt;
      committedApprovals.set(approvalId, receipt);
      appendEvent(
        entry.session,
        {
          kind: "approval.resolved",
          approvalId,
          submissionId: entry.scope.submissionId,
          clientId: entry.scope.clientId,
          execution: entry.execution,
          decision: receipt.decision,
        },
        fanout,
      );
      const owner = pluginOwners.get(JSON.stringify(entry.scope));
      if (owner)
        pluginEvent(
          owner,
          "approval.resolved",
          receipt.decision === "approved" ? "completed" : "cancelled",
          approvalId,
        );
      entry.settle(receipt.decision);
      managedPlugins?.channels?.approvalSettled(approvalId);
      notify(fanout, "runtime.approval.resolved", receipt);
      publishQueue();
    }
    return receipt;
  }
  const pendingApprovals = new Map<string, PendingApproval>();
  const approvalReviews = new ApprovalReviews();
  const pendingCommandApprovals = new Map<string, PendingCommandApproval>();
  const commandConsentActions = new Map<string, CommandAction>();
  /** Commands the user allowed for the rest of the open session: exact action only, memory only. */
  const sessionCommandGrants = new Set<string>();
  const sessionCommandKey = (profileId: string, sessionId: string, action: CommandAction) =>
    JSON.stringify([
      profileId,
      sessionId,
      action.executable,
      action.argv,
      action.cwd,
      digest(
        JSON.stringify(
          Object.entries(action.environment).toSorted(([a], [b]) => a.localeCompare(b)),
        ),
      ),
    ]);
  const pendingMcpApprovals = new Map<string, McpConsentTarget | McpContextConsentTarget>();
  const pendingPluginApprovals = new Map<
    string,
    {
      target: PluginConsentTarget;
      settle(approved: boolean): void;
    }
  >();
  function requestPluginConsent(
    target: PluginConsentTarget,
    context: EffectBackendContext,
  ): Promise<boolean> {
    return runTools.awaitingApproval(target.execution.runId, askPluginConsent(target, context));
  }
  async function askPluginConsent(
    target: PluginConsentTarget,
    context: EffectBackendContext,
  ): Promise<boolean> {
    if (closing || context.signal.aborted) return false;
    return await new Promise<boolean>((resolveConsent) => {
      const settle = (approved: boolean) => {
        context.signal.removeEventListener("abort", abort);
        pendingPluginApprovals.delete(target.approvalId);
        updateIdle();
        notify(fanout, "runtime.plugin.approval.resolved", {
          approval: {
            approvalId: target.approvalId,
            execution: target.execution,
            binding: target.target.binding,
          },
          decision: approved ? "approved" : "denied",
        });
        resolveConsent(approved);
      };
      const abort = () => settle(false);
      context.signal.addEventListener("abort", abort, { once: true });
      pendingPluginApprovals.set(target.approvalId, { target: structuredClone(target), settle });
      updateIdle();
      notify(fanout, "runtime.plugin.approval.pending", target.target);
    });
  }
  const legacyProfileId = `legacy-command:${digest(workspaceIdentity)}`;
  const grantService = createGrantService({
    store: journal.grants,
    workspaceId: workspaceIdentity,
    legacyProfileId,
    notify: (method, value) => notify(fanout, method, value),
    fence: (profileId) => {
      for (const pending of pendingPluginApprovals.values())
        if (pending.target.execution.profileId === profileId) pending.settle(false);
      for (const active of activeTurns.values())
        if (active.execution.profileId === profileId) active.controller.abort();
      for (const entry of approvalRecords.values()) {
        if (!entry.receipt && entry.execution.profileId === profileId) entry.settle("denied");
      }
    },
  });
  const starterProfiles = new Map<string, "General" | "Review" | "Planning">();
  const grantRoutes = createGrantRoutes({
    service: grantService,
    file: (target) => {
      const supplied = encodeApprovalBinding(target);
      const pending = supplied && pendingApprovals.get(supplied.approvalId);
      if (
        !supplied ||
        !pending ||
        JSON.stringify(publicApproval(supplied.approvalId, pending.request, redactor)) !==
          JSON.stringify(supplied)
      )
        return undefined;
      const refreshOwner = packageSubmissions.get(
        pending.request.target.journalScope.submissionId,
      )?.owner;
      return {
        approvalId: supplied.approvalId,
        target: supplied,
        execution: pending.request.target.execution,
        ...(refreshOwner ? { refreshOwner } : {}),
        selectors: fileConsentSelectors(pending.request.operation, pending.request.target.path),
        ...(pending.request.target.addedRoot === true
          ? {
              persistentUnavailableReason:
                "Persistent consent is unavailable for added directories; each file call asks.",
            }
          : {}),
      };
    },
    command: (target) => {
      const supplied = commandApprovalTarget(target);
      const pending = supplied && pendingCommandApprovals.get(supplied.approvalId);
      const action = supplied && commandConsentActions.get(supplied.approvalId);
      const record = supplied && approvalRecords.get(supplied.approvalId);
      if (
        !supplied ||
        !pending ||
        !action ||
        !record ||
        JSON.stringify(record.target) !== JSON.stringify(controlValue(supplied))
      )
        return undefined;
      return {
        approvalId: supplied.approvalId,
        target: supplied,
        execution: pending.request.execution,
        selectors: commandConsentSelectors(action, workspaceDirectory),
        ...(pending.request.action["redacted"] || pending.request.action["truncated"]
          ? {
              persistentUnavailableReason:
                "Persistent consent is unavailable for redacted or truncated command arguments.",
            }
          : {}),
      };
    },
    plugin: (target) => {
      if (!isRecord(target) || typeof target["approvalId"] !== "string") return undefined;
      const pending = pendingPluginApprovals.get(target["approvalId"]);
      return pending && isDeepStrictEqual(pending.target.target, structuredClone(target))
        ? structuredClone(pending.target)
        : undefined;
    },
    mcp: (target) => {
      if (
        !target ||
        typeof target !== "object" ||
        !("approvalId" in target) ||
        typeof target.approvalId !== "string"
      )
        return undefined;
      const pending = pendingMcpApprovals.get(target.approvalId);
      return pending && isDeepStrictEqual(structuredClone(pending.target), target)
        ? structuredClone(pending)
        : undefined;
    },
    isPending: (approvalId) => {
      if (pendingPluginApprovals.has(approvalId)) return true;
      const entry = approvalRecords.get(approvalId);
      if (
        entry &&
        isRecord(entry.target) &&
        isRecord(entry.target["selector"]) &&
        (entry.target["selector"]["family"] === "mcp" ||
          entry.target["selector"]["family"] === "mcp-context") &&
        !pendingMcpApprovals.has(approvalId)
      )
        return false;
      return entry !== undefined && entry.receipt === undefined;
    },
    profileAvailable: (profileId) => profileCatalog.loadProfile(profileId)?.status === "available",
    commit: (approvalId, target, decision) => {
      const pending = pendingPluginApprovals.get(approvalId);
      // The grant service has already committed and verified this exact receipt, including retries.
      if (
        isRecord(target) &&
        isRecord(target["selector"]) &&
        target["selector"]["family"] === "plugin"
      ) {
        if (pending && isDeepStrictEqual(pending.target.target, structuredClone(target)))
          pending.settle(decision === "approved");
        return Promise.resolve();
      }
      return commitApproval(approvalId, controlValue(target), decision);
    },
  });
  if (managedPlugins && options.pluginManagement) {
    const startupProfileId = selectedId;
    options.pluginManagement.migrateProfiles(startupProfileId, (origin, packageId) =>
      setProfilePackage(startupProfileId, origin, packageId, true),
    );
  }
  if (managedPlugins && options.pluginManagement)
    await managedPlugins.initialize(
      options.pluginManagement
        .list()
        .packages.filter((item) => !item.enabled)
        .map(({ binding }) => ({
          origin: binding.manifest.identity.origin,
          id: binding.manifest.identity.id,
        })),
    );
  options.pluginRoute?.bindConsent?.(grantService.enforcement, requestPluginConsent);
  /** A committed compaction leaves a durable marker in the session's transcript. */
  function recordCompaction(value: unknown): void {
    if (
      !isRecord(value) ||
      value["state"] !== "committed" ||
      typeof value["summary"] !== "string" ||
      value["summary"] === "" ||
      typeof value["profileId"] !== "string" ||
      typeof value["requestId"] !== "string"
    )
      return;
    const turn = [...activeTurns.values()].find(
      (active) => active.execution.runId === value["runId"],
    );
    const offer = isRecord(value["offer"]) ? value["offer"] : undefined;
    const plan = offer && isRecord(offer["plan"]) ? offer["plan"] : undefined;
    try {
      views.saveMarker((turn?.session ?? session).identity, {
        id: `compaction-${value["requestId"]}`,
        profileId: value["profileId"],
        submissionId: turn?.submissionId ?? null,
        replaced: Array.isArray(plan?.["sourceSequences"]) ? plan["sourceSequences"].length : 0,
        summary: value["summary"].slice(0, 65_536),
      });
    } catch {
      // The marker is a transcript convenience; failing to save it never affects the compaction.
    }
  }
  const contextControl = createContextControl({
    journal,
    providers,
    publish: (method, value) => {
      notify(fanout, method, value);
      if (method === "runtime.context.changed") recordCompaction(value);
      if (method !== "runtime.context.consent.pending" || !isRecord(value)) return;
      const target = value["target"];
      if (!isRecord(target)) return;
      const owner = [...pluginOwners.values()].find(
        (admitted) =>
          admitted.execution.runId === target["runId"] &&
          admitted.admission.profileId === target["profileId"],
      );
      if (owner && typeof target["planId"] === "string")
        pluginEvent(owner, "compaction.waiting", "pending", target["planId"]);
    },
    originalsDirectory: join(stateDirectory, "originals"),
    retentionDays: () => originalRetentionSettings(retentionSettingsPath).retentionDays,
  });
  options.pluginRoute?.dispatcher.bindToolConsent(grantService.enforcement, requestPluginConsent);
  const approvalChannels = new Map<
    string,
    { readonly sendFrame: (frame: Uint8Array) => boolean; readonly signal: AbortSignal }
  >();
  const commandApprovalChannels = new Map<
    string,
    {
      readonly sendFrame: (frame: Uint8Array) => boolean;
      readonly signal: AbortSignal;
      readonly scope: JournalScope;
    }
  >();
  const commandExecution = new RuntimeCommandExecutionOwner({
    workspaceRoot: workspaceDirectory,
    originalsDirectory: join(stateDirectory, "originals"),
    registry: sessionRegistryDirectory(stateDirectory),
    ...(options.commandPolicy === undefined ? {} : { policy: options.commandPolicy }),
  });
  // Commands and jobs a killed predecessor left running have no one to answer to.
  void reapStaleSessions(sessionRegistryDirectory(stateDirectory)).catch(() => 0);
  const legacySources = (await journal.grants.read(legacyProfileId)).legacySources;
  for (const grant of commandExecution.settingsSummary({}).grants) {
    const old = legacySources.find((source) => source.sourceId === grant.id);
    if (!old)
      await journal.grants.recordLegacy(legacyProfileId, {
        sourceId: grant.id,
        executable: grant.executable,
        directory: grant.directory,
        requireUserApproval: grant.requireUserApproval,
        status: "configured",
      });
    else if (
      old.executable !== grant.executable ||
      old.directory !== grant.directory ||
      old.requireUserApproval !== grant.requireUserApproval
    )
      throw new Error("legacy configured command source changed; choose a new source id");
    else if (old.status !== "configured") commandExecution.revokeGrant(grant.id);
  }
  const commandModes = new Map<string, RuntimeCommandApprovalOptions["mode"]>();
  for (const profile of profileCatalog.listProfiles()) {
    const authority = await journal.grants.read(profile.id);
    commandModes.set(
      profile.id,
      authority.commandApprovalMode ?? options.commandPolicy?.approval?.mode ?? "always-ask",
    );
  }
  const commandApprovalOptionsFor = (profileId: string): RuntimeCommandApprovalOptions =>
    commandExecution.approvalOptions({
      ...options.commandPolicy?.approval,
      mode: commandModes.get(profileId) ?? "always-ask",
    });
  const commandApprovalSettingsSnapshot = (): RuntimeCommandSettingsSummary =>
    commandExecution.settingsSummary(commandApprovalOptionsFor(session.profile.id));
  const pendingApprovalSnapshot = (): PrivateRuntimeApproval | undefined => {
    for (const [approvalId, pending] of pendingApprovals) {
      return publicApproval(approvalId, pending.request, redactor);
    }
    return undefined;
  };
  const pendingCommandApprovalSnapshot = (): PrivateRuntimeCommandApproval | undefined => {
    for (const pending of pendingCommandApprovals.values()) return pending.request;
    return undefined;
  };
  const fileApprovalCeiling = (
    target: Pick<
      ManagedFileApprovalRequest,
      "grantId" | "resourcePath" | "ceilingGrantId" | "workspaceRoot" | "addedRoot"
    >,
    operation: PrivateRuntimeApprovalOperation,
  ): string | undefined => {
    if (!target.grantId.startsWith("consent:")) return target.grantId;
    // The tool names the grant it actually used (e.g. a Skill's admitting grant).
    if (target.ceilingGrantId !== undefined) return target.ceilingGrantId;
    const permission = operation === "read" ? "read" : operation === "edit" ? "edit" : "write";
    return filePolicy.grants.find((grant) => {
      const directory = resolve(
        target.addedRoot === true ? target.workspaceRoot : workspaceDirectory,
        grant.directory,
      );
      return (
        grant.operations.includes(permission) &&
        (target.resourcePath === directory || target.resourcePath.startsWith(`${directory}${sep}`))
      );
    })?.id;
  };
  /** The physical roots added to the workspace, as every session there sees them now. */
  const addedRoots = async (): Promise<readonly string[]> => {
    try {
      return await resolveAddedRoots(
        workspaceDirectories.read(),
        workspaceDirectory,
        stateDirectory,
      );
    } catch (error) {
      // Fail closed: no root is added while the saved list cannot be read.
      reportFailure("the added directories cannot be read; none are applied", error);
      return [];
    }
  };
  const requestApproval = (
    target: ManagedFileApprovalRequest | ManagedFileWriteApprovalRequest,
    operation: PrivateRuntimeApprovalOperation,
    signal?: AbortSignal,
  ): Promise<ManagedFileApprovalDecision | undefined> =>
    runTools.awaitingApproval(target.execution.runId, askFileApproval(target, operation, signal));
  const askFileApproval = (
    target: ManagedFileApprovalRequest | ManagedFileWriteApprovalRequest,
    operation: PrivateRuntimeApprovalOperation,
    signal?: AbortSignal,
  ): Promise<ManagedFileApprovalDecision | undefined> => {
    const selectedProvider = [...activeTurns.values()].find(
      (active) => active.execution.runId === target.execution.runId,
    )?.provider;
    const principal = approvalPrincipal(selectedProvider);
    if (!principal) return Promise.resolve(undefined);
    const request: RuntimeApprovalRequest = Object.freeze({ operation, principal, target });
    return new Promise((resolveApproval, rejectApproval) => {
      const channel = approvalChannels.get(target.execution.runId);
      const ceiling = fileApprovalCeiling(target, operation);
      if (
        !channel ||
        channel.signal.aborted ||
        signal?.aborted ||
        !ceiling ||
        revokedFileGrantIds.has(ceiling)
      ) {
        resolveApproval(undefined);
        return;
      }
      const approvalId = randomUUID();
      const projected = publicApproval(approvalId, request, redactor);
      const abort = () => {
        void serializeQueue(async () => {
          await commitApproval(approvalId, controlValue(projected), "denied");
        }).catch(rejectApproval);
      };
      pendingApprovals.set(approvalId, {
        request,
        replacementDigest: projected.replacementDigest,
        resolve: resolveApproval,
      });
      const active = [...activeTurns.values()].find((turn) =>
        sameExecution(turn.execution, target.execution),
      );
      if (!active) {
        pendingApprovals.delete(approvalId);
        resolveApproval(undefined);
        return;
      }
      signal?.addEventListener("abort", abort, { once: true });
      approvalRecords.set(approvalId, {
        scope: target.journalScope,
        session: active.session,
        execution: active.execution,
        target: controlValue(projected),
        settle: (decision) => {
          pendingApprovals.delete(approvalId);
          signal?.removeEventListener("abort", abort);
          const kept = approvalReviews.take(approvalId);
          resolveApproval(
            decision === "approved"
              ? {
                  approvalId,
                  approvalBinding: projected.approvalBinding,
                  ...(kept === undefined
                    ? {}
                    : { selected: { replacement: kept.replacement, review: kept.review } }),
                }
              : undefined,
          );
        },
      });
      appendEvent(
        active.session,
        {
          kind: "approval.waiting",
          approvalId,
          submissionId: active.submissionId,
          clientId: target.journalScope.clientId,
          execution: active.execution,
        },
        fanout,
      );
      const owner = pluginOwners.get(JSON.stringify(target.journalScope));
      if (owner) {
        pluginEvent(owner, "approval.waiting", "pending", approvalId);
        pluginEvent(owner, "run.blocked", "pending", approvalId);
      }
      notify(fanout, "runtime.approval.pending", projected);
      managedPlugins?.channels?.offerApproval({
        submissionId: target.journalScope.submissionId,
        approvalId,
        summary: redactor.text("transcript", `${operation} ${request.target.path}`),
      });
      publishQueue();
    });
  };
  const mcpConnectionRequests = new Map<string, Set<AbortController>>();
  function cancelMcpConnectionRequests(connectionId?: string): void {
    for (const [owner, controllers] of mcpConnectionRequests) {
      if (connectionId !== undefined && owner !== connectionId) continue;
      for (const controller of controllers)
        controller.abort(new Error("MCP connection requester closed or runtime is shutting down"));
    }
    for (const operation of mcpContextOperations.values()) {
      if (connectionId === undefined || operation.connectionId === connectionId)
        operation.controller.abort(
          new Error("MCP context requester closed or runtime is shutting down"),
        );
    }
  }
  const mcpCommandOperations = new Map<
    string,
    Pick<ActiveTurn, "session" | "execution" | "submissionId">
  >();
  const requestCommandApproval = (
    prompt: RuntimeCommandApprovalPrompt,
    consentAction: CommandAction,
  ) => runTools.awaitingApproval(prompt.execution.runId, askCommandApproval(prompt, consentAction));
  const askCommandApproval = (
    prompt: RuntimeCommandApprovalPrompt,
    consentAction: CommandAction,
  ): Promise<{
    readonly status: "approved" | "denied";
    readonly binding: string;
    readonly approvalId?: string;
  }> =>
    new Promise((resolveDecision) => {
      const channel = commandApprovalChannels.get(prompt.execution.runId);
      const denied = { status: "denied" as const, binding: prompt.bindings.decision };
      if (!channel || channel.signal.aborted) {
        resolveDecision(denied);
        return;
      }
      const active =
        [...activeTurns.values()].find((turn) => sameExecution(turn.execution, prompt.execution)) ??
        mcpCommandOperations.get(prompt.execution.runId);
      // Allowed for this session: the exact same action runs again without asking.
      if (
        active &&
        !prompt.action["redacted"] &&
        !prompt.action["truncated"] &&
        sessionCommandGrants.has(
          sessionCommandKey(prompt.execution.profileId, session.identity.sessionId, consentAction),
        )
      ) {
        resolveDecision({
          status: "approved",
          binding: prompt.bindings.decision,
          approvalId: randomUUID(),
        });
        return;
      }
      const request: PrivateRuntimeCommandApproval = Object.freeze({
        ...prompt,
        approvalId: randomUUID(),
      });
      commandConsentActions.set(request.approvalId, consentAction);
      pendingCommandApprovals.set(request.approvalId, {
        request,
        resolve: resolveDecision,
      });
      if (!active) {
        pendingCommandApprovals.delete(request.approvalId);
        resolveDecision(denied);
        return;
      }
      approvalRecords.set(request.approvalId, {
        scope: channel.scope,
        session: active.session,
        execution: active.execution,
        target: controlValue({
          approvalId: request.approvalId,
          callId: request.callId,
          execution: request.execution,
          binding: request.bindings.decision,
        }),
        settle: (decision) => {
          pendingCommandApprovals.delete(request.approvalId);
          commandConsentActions.delete(request.approvalId);
          notify(fanout, "runtime.command.approval.resolved", {
            approval: {
              approvalId: request.approvalId,
              callId: request.callId,
              execution: request.execution,
              binding: request.bindings.decision,
            },
            decision,
          });
          resolveDecision({
            status: decision === "approved" ? "approved" : "denied",
            binding: prompt.bindings.decision,
            approvalId: request.approvalId,
          });
        },
      });
      appendEvent(
        active.session,
        {
          kind: "approval.waiting",
          approvalId: request.approvalId,
          submissionId: active.submissionId,
          clientId: channel.scope.clientId,
          execution: active.execution,
        },
        fanout,
      );
      const owner = pluginOwners.get(JSON.stringify(channel.scope));
      if (owner) {
        pluginEvent(owner, "approval.waiting", "pending", request.approvalId);
        pluginEvent(owner, "run.blocked", "pending", request.approvalId);
      }
      notify(fanout, "runtime.command.approval.pending", request);
      managedPlugins?.channels?.offerApproval({
        submissionId: channel.scope.submissionId,
        approvalId: request.approvalId,
        summary: redactor.text(
          "transcript",
          commandApprovalSummary(consentAction, workspaceDirectory),
        ),
        partial: Boolean(prompt.action["redacted"] || prompt.action["truncated"]),
      });
      publishQueue();
    });
  const mcpAdmission = new RuntimeSubmissionAdmission({ profiles: profileCatalog, journal });
  const mcpCredentials = new McpCredentials(stateDirectory, workspaceDirectory);
  const mcpOAuth = new McpOAuth({ credentials: mcpCredentials });
  const mcpConnections = new McpConnectionRuntime({
    workspaceIdentity,
    credential: (profileId, server) => mcpCredentials.read(profileId, server),
    settings: (profileId) => {
      if (!workspaceIdentityIsCurrent()) throw new Error("runtime workspace identity changed");
      return resolveEffectiveMcpSettings(mcpSettingsStore.read(), workspaceIdentity, profileId);
    },
    launch: async ({ profileId, server, signal, isCurrent, onStdout }) => {
      const loaded = profileCatalog.loadProfile(profileId);
      if (loaded?.status !== "available") throw new Error("profile is unavailable");
      const identity = {
        runtimeId: session.identity.runtimeId,
        historyId: `mcp-control:${randomUUID()}`,
        sessionId: randomUUID(),
      };
      const scope = { identity, clientId: "mcp-control", submissionId: randomUUID() };
      const message = {
        text: `Connect configured MCP server ${server.id}. This launches the configured command, not a model conversation.`,
      };
      const result = await mcpAdmission.admit({ scope, profileId, message });
      if (result.status !== "admitted") throw new Error("MCP control admission failed");
      const control = initialSession(stateDirectory, loaded.definition, false, identity);
      const execution = control.execution;
      const admitted = {
        admission: result.admission,
        execution,
        grantAuthority: await grantService.enforcement.capture(profileId),
      };
      const conversation = { ...scope, profileId };
      await journal.conversation.appendRecord({
        ...conversation,
        recordId: "connect",
        kind: "user-message",
        content: message,
      });
      await journal.conversation.captureRequestCut({
        ...conversation,
        requestId: "connect",
        providerId: "mcp-control",
        accountBindingId: "private-user-control",
      });
      appendEvent(control, {
        kind: "submission.accepted",
        submissionId: scope.submissionId,
        clientId: scope.clientId,
        disposition: "started",
        execution,
      });
      mcpCommandOperations.set(execution.runId, {
        session: control,
        execution,
        submissionId: scope.submissionId,
      });
      commandApprovalChannels.set(execution.runId, { scope, sendFrame: fanout, signal });
      const cancel = () => {
        for (const [id, record] of approvalRecords) {
          if (record.execution.runId !== execution.runId || record.receipt !== undefined) continue;
          record.settle("denied");
          approvalRecords.delete(id);
        }
      };
      signal.addEventListener("abort", cancel, { once: true });
      let acquired = false;
      let resolveSession!: (session: OwnedSession) => void;
      let rejectSession!: (reason: unknown) => void;
      const ready = new Promise<OwnedSession>((resolveReady, rejectReady) => {
        resolveSession = resolveReady;
        rejectSession = rejectReady;
      });
      const executor = commandExecution.createTurnExecutor({
        admitted,
        journal,
        approval: commandApprovalOptionsFor(profileId),
        grants: grantService.enforcement,
        ...(usageReceipts === undefined ? {} : { usageReceipts }),
        requestUserApproval: requestCommandApproval,
        isCurrentOperation: () => !signal.aborted && isCurrent(),
        session: {
          maxPendingStdinBytes: 1024 * 1024,
          onStdout,
          onSession: (owned) => {
            acquired = true;
            resolveSession(owned);
          },
        },
      });
      let commandOutcome: "completed" | "unknown" = "unknown";
      const settled = (async () => {
        try {
          const outcome = await executor.execute({
            requestId: "connect",
            signal,
            call: {
              kind: "command",
              callId: scope.submissionId,
              executable: server.transport.command,
              argv: server.transport.argv,
              secretEnvironment: mcpCredentials.readEnv(profileId, server),
              cwd: ".",
              why: message.text,
            },
          });
          if (!acquired) rejectSession(new Error(`MCP command launch ${outcome.status}`));
          commandOutcome = outcome.status === "reconcile" ? "unknown" : "completed";
          return commandOutcome;
        } finally {
          cancel();
          signal.removeEventListener("abort", cancel);
          mcpCommandOperations.delete(execution.runId);
          commandApprovalChannels.delete(execution.runId);
          // An interrupted server can be cleaned up while its command effects remain unknown.
          if (commandOutcome === "completed")
            await journal.conversation.completeSubmission(conversation);
        }
      })();
      void settled.catch(rejectSession);
      try {
        return { session: await ready, settled };
      } catch (error) {
        await settled;
        throw error;
      }
    },
  });
  /** The one `!` command the user has running; Stop on it cancels this controller. */
  let userShellRun: { readonly id: string; readonly controller: AbortController } | undefined;
  let userShellNotice: ReturnType<typeof setTimeout> | undefined;
  const announceUserShell = (now: boolean): void => {
    if (now) clearTimeout(userShellNotice);
    else if (userShellNotice !== undefined) return;
    const send = () => {
      userShellNotice = undefined;
      notify(fanout, "runtime.shell.updated", {});
    };
    if (now) send();
    else userShellNotice = setTimeout(send, 100);
  };
  /** Denies the command approvals still waiting for the operation `runId`, so nothing blocks on them. */
  const denyPendingApprovals = (runId: string): void => {
    for (const [approvalId, record] of approvalRecords) {
      if (record.execution.runId !== runId || record.receipt !== undefined) continue;
      record.settle("denied");
      approvalRecords.delete(approvalId);
    }
  };
  /**
   * Runs the user's own shell line through the same command path as the model's commands: the
   * grants and the approval mode decide whether it runs, and output streams into the transcript.
   * The line goes to `/bin/sh -c` with the empty environment every command here gets.
   */
  async function startUserShell(
    command: string,
    addToContext: boolean,
  ): Promise<
    | { readonly status: "started"; readonly id: string }
    | { readonly status: "refused"; readonly reason: string }
  > {
    if (command.trim() === "" || command.length > MAX_SHELL_COMMAND || command.includes("\0"))
      return refusedShell("that is not a valid shell command");
    if (options.commandPolicy === undefined || process.platform === "win32")
      return refusedShell("this runtime does not run commands");
    if (userShellRun !== undefined) return refusedShell("a shell command is already running");
    const profileId = session.profile.id;
    const sessionId = session.identity.sessionId;
    const loaded = profileCatalog.loadProfile(profileId);
    if (loaded?.status !== "available") return refusedShell("the profile is unavailable");
    const id = randomUUID();
    const controller = new AbortController();
    const signal = controller.signal;
    userShellRun = { id, controller };
    let runId: string | undefined;
    try {
      const identity = {
        runtimeId: session.identity.runtimeId,
        historyId: `user-shell:${randomUUID()}`,
        sessionId: randomUUID(),
      };
      const scope = { identity, clientId: "user-shell", submissionId: id };
      const message = { text: `Run the user's shell command: ${command}` };
      const result = await mcpAdmission.admit({ scope, profileId, message });
      if (result.status !== "admitted") throw new Error("shell command admission failed");
      const control = initialSession(stateDirectory, loaded.definition, false, identity);
      const execution = control.execution;
      runId = execution.runId;
      const admitted = {
        admission: result.admission,
        execution,
        grantAuthority: await grantService.enforcement.capture(profileId),
      };
      const conversation = { ...scope, profileId };
      await journal.conversation.appendRecord({
        ...conversation,
        recordId: "shell",
        kind: "user-message",
        content: message,
      });
      await journal.conversation.captureRequestCut({
        ...conversation,
        requestId: "shell",
        providerId: "user-shell",
        accountBindingId: "private-user-control",
      });
      appendEvent(control, {
        kind: "submission.accepted",
        submissionId: id,
        clientId: scope.clientId,
        disposition: "started",
        execution,
      });
      mcpCommandOperations.set(execution.runId, { session: control, execution, submissionId: id });
      commandApprovalChannels.set(execution.runId, { scope, sendFrame: fanout, signal });
      const denyPending = () => denyPendingApprovals(execution.runId);
      signal.addEventListener("abort", denyPending, { once: true });
      const decoder = new TextDecoder();
      const executor = commandExecution.createTurnExecutor({
        admitted,
        journal,
        approval: commandApprovalOptionsFor(profileId),
        grants: grantService.enforcement,
        ...(usageReceipts === undefined ? {} : { usageReceipts }),
        requestUserApproval: requestCommandApproval,
        isCurrentOperation: () => !signal.aborted,
        session: {
          maxPendingStdinBytes: 1,
          onStdout: (chunk) => {
            userShell.append(
              id,
              readableOutput(sanitizeCommandOutput(decoder.decode(chunk, { stream: true })).text),
            );
            announceUserShell(false);
          },
          // The line is the whole input; nothing is typed to it afterwards.
          onSession: (owned) => owned.closeInput(),
        },
      });
      userShell.start({ id, sessionId, command, addToContext });
      announceUserShell(true);
      const startedAt = Date.now();
      void (async () => {
        let settled: {
          status: "completed" | "failed" | "cancelled";
          exitCode: number | null;
          output?: string;
        } = {
          status: "failed",
          exitCode: null,
        };
        try {
          const outcome = await executor.execute({
            requestId: "shell",
            signal,
            call: {
              kind: "command",
              callId: id,
              executable: realpathSync("/bin/sh"),
              argv: ["-c", command],
              cwd: ".",
              why: message.text,
            },
          });
          if (outcome.status === "completed") {
            settled = {
              status: outcome.exitCode === 0 ? "completed" : "failed",
              exitCode: outcome.exitCode,
              output: readableOutput(`${outcome.stdout}${outcome.stderr}`),
            };
            await journal.conversation.completeSubmission(conversation);
          } else if (outcome.status === "failed") {
            settled = {
              status: "failed",
              exitCode: null,
              output: readableOutput(`${outcome.stdout}${outcome.stderr}`),
            };
          } else if (outcome.status === "denied") {
            settled = {
              status: signal.aborted ? "cancelled" : "failed",
              exitCode: null,
              output: `Not run: denied by ${outcome.reason}.`,
            };
          } else {
            settled = { status: signal.aborted ? "cancelled" : "failed", exitCode: null };
          }
        } catch {
          settled = { status: signal.aborted ? "cancelled" : "failed", exitCode: null };
        } finally {
          denyPendingApprovals(execution.runId);
          signal.removeEventListener("abort", denyPending);
          mcpCommandOperations.delete(execution.runId);
          commandApprovalChannels.delete(execution.runId);
          userShell.finish(id, { ...settled, durationMs: Date.now() - startedAt });
          if (userShellRun?.id === id) userShellRun = undefined;
          announceUserShell(true);
        }
      })();
      return { status: "started", id };
    } catch {
      if (runId !== undefined) {
        denyPendingApprovals(runId);
        mcpCommandOperations.delete(runId);
        commandApprovalChannels.delete(runId);
      }
      if (userShellRun?.id === id) userShellRun = undefined;
      return refusedShell("the runtime could not start the command");
    }
  }
  const activeStopSnapshot = (): PrivateRuntimeSnapshot["activeStop"] => {
    for (const active of activeTurns.values()) {
      return {
        identity: active.identity,
        submissionId: active.submissionId,
        execution: active.execution,
        status: active.controller.signal.aborted ? "stopping" : "active",
      };
    }
    return undefined;
  };
  const modelCatalogueControllers = new Set<AbortController>();
  let closing = false;
  const controllingUsers = new Set<string>();
  const attachedClients = new Set<string>();
  let idleTimer: NodeJS.Timeout | undefined;
  let idleWait: { timeoutMs: number; resolve(): void } | undefined;
  let approvalWindowMs = options.approvalUnattendedMs ?? 3_600_000;
  /** When the runtime lost its last client; undefined while one is attached. */
  let unattendedSince: number | undefined;
  /** When each pending approval first appeared, so an approval raised unattended gets its own window. */
  const approvalSince = new Map<string, number>();
  /** Set by a user's retire request: the runtime exits as soon as nothing is attached or running. */
  let retiring = false;
  const pendingApprovalIds = (turn: ActiveTurn): string[] => [
    ...[...approvalRecords]
      .filter(
        ([, record]) =>
          record.receipt === undefined && sameExecution(record.execution, turn.execution),
      )
      .map(([id]) => id),
    ...[...pendingPluginApprovals]
      .filter(([, pending]) => pending.target.execution.runId === turn.execution.runId)
      .map(([id]) => id),
  ];
  /**
   * A run that waits only for an approval is live work for the unattended window, then it
   * stops counting. Infinity: the window is 0 and the approval waits for ever.
   */
  const approvalDeadline = (ids: readonly string[]): number =>
    approvalWindowMs === 0
      ? Infinity
      : Math.max(...ids.map((id) => Math.max(approvalSince.get(id) ?? 0, unattendedSince ?? 0))) +
        approvalWindowMs;
  /** Milliseconds until the runtime counts as idle, or undefined while live work holds it. */
  function idleEligible(): number | undefined {
    if (
      closing ||
      !idleWait ||
      attachedClients.size > 0 ||
      mcpConnectionRequests.size > 0 ||
      // Turn dispatches are judged by their turns below; every other dispatch is live work.
      activeDispatches.size > turnDispatches.size ||
      turnDispatches.size > activeTurns.size
    )
      return undefined;
    const now = Date.now();
    let wait = 0;
    for (const turn of activeTurns.values()) {
      const ids = pendingApprovalIds(turn);
      if (ids.length === 0) return undefined;
      if (!retiring) wait = Math.max(wait, approvalDeadline(ids) - now);
    }
    if (wait === Infinity) return undefined;
    for (const entry of queue.values())
      if (
        entry.receipt.state === "queued" &&
        !queuePauses.has(pauseKey(entry.receipt.scope.identity))
      )
        return undefined;
    return wait;
  }
  function updateIdle() {
    clearTimeout(idleTimer);
    idleTimer = undefined;
    const now = Date.now();
    if (attachedClients.size > 0) unattendedSince = undefined;
    else unattendedSince ??= now;
    const live = new Set([...approvalRecords.keys(), ...pendingPluginApprovals.keys()]);
    for (const id of approvalSince.keys()) if (!live.has(id)) approvalSince.delete(id);
    for (const id of live) if (!approvalSince.has(id)) approvalSince.set(id, now);
    const wait = idleEligible();
    if (wait === undefined) return;
    idleTimer = setTimeout(
      () => {
        idleTimer = undefined;
        // An approval may have been answered after the timer was armed.
        const left = idleEligible();
        if (left === undefined) return;
        if (left > 0) return updateIdle();
        idleWait?.resolve();
        idleWait = undefined;
      },
      retiring ? 0 : wait + (idleWait?.timeoutMs ?? 0),
    );
  }
  let detachTimer: ReturnType<typeof setTimeout> | undefined;
  let detachGeneration = 0;
  const clearDetachTimer = () => {
    detachGeneration++;
    if (detachTimer !== undefined) clearTimeout(detachTimer);
    detachTimer = undefined;
  };
  const stopActiveTurn = async (active: ActiveTurn): Promise<boolean> => {
    pauseSession(active.identity, "stopped");
    revokeContinuationAllowance(active.identity);
    // Another Stop also pauses messages admitted after the previous Stop.
    for (const entry of queue.values())
      if (pauseKey(entry.receipt.scope.identity) === pauseKey(active.identity))
        delete entry.resumeAfterStop;
    publishQueue();
    const startedStopping = !active.controller.signal.aborted;
    if (startedStopping) active.controller.abort();
    // A stopped session leaves no command running behind it.
    await runTools.jobs.cancelSession(todoSessionKey(active.identity));
    childWork.stop(active.execution.runId);
    for (const [approvalId, entry] of approvalRecords) {
      if (!entry.receipt && sameExecution(entry.execution, active.execution))
        await commitApproval(approvalId, entry.target, "cancelled");
    }
    return startedStopping;
  };
  const stopAllWork = async () => {
    for (const pending of pendingPluginApprovals.values()) pending.settle(false);
    for (const consent of consentPrompts) consent.abort();
    await serializeQueue(async () => {
      pauseAllSessions();
      for (const active of activeTurns.values()) await stopActiveTurn(active);
      publishQueue();
    });
    while (activeDispatches.size > 0) await Promise.all(activeDispatches);
  };
  const stopDetachedWork = () => {
    pauseAllSessions();
    void serializeQueue(async () => {
      for (const active of activeTurns.values()) await stopActiveTurn(active);
    }).catch(pauseAllSessions);
  };
  const connectionAuthenticated = (
    connectionId: string,
    principal: PrivateLocalPrincipal,
    clientInstanceId: string,
  ) => {
    attachedClients.add(connectionId);
    updateIdle();
    if (closing || principal !== "user") return;
    controllingUsers.add(connectionId);
    clientInstances.set(connectionId, clientInstanceId);
    clearDetachTimer();
  };
  const connectionClosed = (connectionId: string, principal: PrivateLocalPrincipal | undefined) => {
    cancelMcpConnectionRequests(connectionId);
    attachedClients.delete(connectionId);
    updateIdle();
    for (const sessionId of pluginAttachments.get(connectionId) ?? [])
      sessionPluginEvent(sessionId, "session.detached");
    pluginAttachments.delete(connectionId);
    portable?.disconnect(connectionId);
    options.pluginManagement?.disconnect(connectionId);
    savedSubscribers.delete(connectionId);
    savedNoticeChannels.delete(connectionId);
    queueFollowers.delete(connectionId);
    clientInstances.delete(connectionId);
    if (
      closing ||
      principal !== "user" ||
      !controllingUsers.delete(connectionId) ||
      detachSettings.behavior !== "stop" ||
      controllingUsers.size !== 0
    ) {
      return;
    }
    const generation = ++detachGeneration;
    detachTimer = setTimeout(() => {
      if (generation !== detachGeneration || closing || controllingUsers.size !== 0) {
        return;
      }
      detachTimer = undefined;
      stopDetachedWork();
    }, detachSettings.graceMs);
    detachTimer.unref();
  };
  const selectedEntry = profileCatalog.loadProfile(selectedId);
  if (selectedEntry?.status !== "available")
    throw new Error("selected private profile is unavailable");
  if (rememberedProfileId !== selectedId) profileSelection.remember(selectedId);
  let session = initialSession(stateDirectory, selectedEntry.definition, providers.length > 0);
  const historyPages = new SessionHistoryPages();
  let historySelectionGeneration = 0;
  rememberSession(session.profile.id, session);
  await refreshAssistantWindow(session);
  let skillSettingsGeneration = 0;
  const workspaceIdentityIsCurrent = (): boolean => {
    try {
      return canonicalSkillProjectIdentity(workspaceDirectory) === workspaceIdentity;
    } catch {
      return false;
    }
  };
  const runtime = new RuntimeFileExecutionOwner({
    workspaceRoot: workspaceDirectory,
    originalsDirectory: join(stateDirectory, "originals"),
    policy: filePolicy,
    profiles: profileCatalog,
    journal,
    skillSettings: skillSettingsStore,
    workspaceIdentity,
    grants: grantService.enforcement,
    addedRoots,
    commandPolicyConfigured: options.commandPolicy !== undefined,
    generations: () => options.pluginRoute?.dispatcher.generations,
    captureCustomization: (snapshot) => {
      for (const role of resolveChildWork(
        snapshot.profile.sections.pluginConfiguration.values["hostChildWork"],
      ).roles)
        assertChildProviderBinding(role, providers);
      const resolved = resolvePluginCustomization(
        snapshot.profile,
        options.pluginRoute?.dispatcher.discover(snapshot.profile.profileId) ?? [],
      );
      if (resolved.provider && !providerBindingFor(snapshot.profile, providers))
        throw new TypeError("selected provider binding is unavailable; request was not admitted");
      return resolved;
    },
    checkResumeBindings: async (snapshot) =>
      providerBindingFor(snapshot.profile, providers) !== undefined,
    ...(cliSkillSelection === undefined ? {} : { selectedSkillIds: cliSkillSelection }),
    owner: {
      requestRead: async (request, signal) => {
        const approval = await requestApproval(request, "read", signal);
        return approval ? { approvalId: approval.approvalId } : undefined;
      },
      requestEdit: async (request) => {
        const approval = await requestApproval(request, "edit");
        return approval
          ? {
              approvalId: approval.approvalId,
              ...(approval.selected === undefined ? {} : { selected: approval.selected }),
            }
          : undefined;
      },
      requestWrite: (request) => requestApproval(request, request.operation),
      isRevoked: (grantId) => revokedFileGrantIds.has(grantId),
      isRevokedNow: (...grantIds) => grantIds.some((grantId) => revokedFileGrantIds.has(grantId)),
    } satisfies ManagedFileOwnerPort,
  });
  const providerPermits = new ProviderPermits(2);
  let childFallbacks: HostChildWork["fallbacks"];
  let childParallel: number | undefined;
  let editFormats: EditFormatPolicy | undefined;
  /** The role's provider, else the profile's own; both come from the admitted profile alone. */
  const providerForRole = (profile: ResolvedProfile, role: ModelRole | undefined) =>
    routeForRole(providerBindingFor(profile, providers), rolesOf(profile), providers, role);
  const childWorktrees = new ChildWorktrees(workspaceDirectory, join(stateDirectory, "worktrees"));
  // Worktrees a crashed predecessor left behind: settled ones are gone, the rest await the user.
  const worktreeLeftovers = new Map<string, ChildWorktreeLeftover>();
  const leftoversSwept = (async () => {
    try {
      for (const leftover of await childWorktrees.sweep())
        worktreeLeftovers.set(leftover.id, leftover);
    } catch (error) {
      reportFailure("the leftover worktree sweep failed; none are offered", error);
    }
  })();
  const childWork = new RuntimeChildWork({
    fallbacks: () => childFallbacks,
    taskModel: (parent) => rolesOf(parent.admission.profile.profile).task,
    parallel: () => childParallel,
    worktrees: childWorktrees,
    runtime,
    validateRole: (role) => assertChildProviderBinding(role, providers),
    journal,
    publish: (snapshot) => {
      const previous = childSnapshots.get(snapshot.child.execution.runId);
      childSnapshots.set(snapshot.child.execution.runId, snapshot);
      if (snapshot.lifecycle === "terminal") childIntents.delete(snapshot.child.identity.sessionId);
      publishQueue();
      if (
        snapshot.lifecycle === "terminal" &&
        previous?.lifecycle !== "terminal" &&
        (snapshot.outcome === "completed" ||
          snapshot.outcome === "failed" ||
          snapshot.outcome === "denied")
      ) {
        for (const parent of pluginOwners.values()) {
          if (parent.execution.runId !== snapshot.parent.execution.runId) continue;
          pluginEvent(
            parent,
            snapshot.outcome === "completed" ? "child.finished" : "child.failed",
            snapshot.outcome === "completed" ? "completed" : "failed",
            snapshot.child.execution.runId,
            snapshot.version,
          );
          break;
        }
      }
    },
    execute: async (admitted, role, signal) => {
      const childSession = initialSession(
        stateDirectory,
        {
          id: admitted.execution.profileId,
          displayName: role.label,
          revision: admitted.execution.configRevision,
          sections: {},
        },
        false,
        admitted.admission.scope.identity,
      );
      appendEvent(childSession, {
        kind: "submission.accepted",
        clientId: admitted.admission.scope.clientId,
        submissionId: admitted.admission.scope.submissionId,
        disposition: "queued",
        execution: admitted.execution,
      });
      const parentRunId =
        admitted.admission.receipt.queue?.enqueue.child?.snapshot.parent.execution.runId;
      const parent = [...activeTurns.values()].find((turn) => turn.execution.runId === parentRunId);
      if (!parent) throw new Error("admitted child parent is unavailable");
      const family = childFamilies.get(parent.execution.runId);
      if (!family) throw new Error("admitted child configuration is unavailable");
      const narrowed = family.tools.filter((tool) =>
        role.tools.some((target) =>
          "plugin" in tool
            ? target.kind === "extension" &&
              target.reference.registrationId === tool.plugin.registrationId &&
              target.reference.expectedRevision === tool.plugin.registrationRevision
            : target.kind === "mcp" &&
              target.selectionId === tool.alias &&
              target.toolId === tool.entry.descriptor["name"],
        ),
      );
      const route = options.pluginRoute;
      const releaseChildTools = route?.dispatcher.retainCustomizationRun(
        admitted.execution.runId,
        admitted.execution.profileId,
        [
          ...narrowed.flatMap((tool) =>
            "plugin" in tool
              ? [
                  {
                    registrationId: tool.plugin.registrationId,
                    revision: tool.plugin.registrationRevision,
                  },
                ]
              : [],
          ),
          // The child's captured request/tool transforms run as they would for its parent.
          ...(admitted.customization?.bindings ?? []).flatMap((binding) => {
            const reference = {
              registrationId: binding.registrationId,
              revision: binding.revision,
            };
            if (!route || parentRunId === undefined) return [];
            const descriptor = route.dispatcher.customizationDescriptor(parentRunId, {
              registrationId: binding.registrationId,
              expectedRevision: binding.revision,
            });
            // Layout selections are presentation only and are not retained for execution.
            const layout = admitted.customization?.layout.some((slot) =>
              slot.contents.some(
                (selector) =>
                  selector.origin === binding.key.origin &&
                  selector.packageId === binding.key.packageId &&
                  selector.contributionId === binding.key.contributionId,
              ),
            );
            if (!descriptor && !layout)
              throw new Error("captured child customization is unavailable");
            return descriptor?.kind === "transforming-hook" &&
              descriptor.phase !== "tool.after_result"
              ? [reference]
              : [];
          }),
        ],
        undefined,
        parentRunId,
      );
      if (route) bindRequestTransforms(admitted, route.dispatcher);
      try {
        const childTools: SelectedModelTool[] = [
          ...narrowed
            .filter((tool): tool is SelectedMcpTool => !("plugin" in tool))
            .map((tool) => ({ ...tool, execution: admitted.execution })),
          ...(route
            ? selectPluginTools({
                dispatcher: route.dispatcher,
                selectors: narrowed.flatMap((tool) => ("plugin" in tool ? [tool.plugin.key] : [])),
                bindings: narrowed.flatMap((tool) =>
                  "plugin" in tool
                    ? [
                        {
                          registrationId: tool.plugin.registrationId,
                          revision: tool.plugin.registrationRevision,
                        },
                      ]
                    : [],
                ),
                originals: createOriginalStore({
                  directory: join(stateDirectory, "originals"),
                  scope: admitted.admission.scope,
                  journal,
                }),
                scope: {
                  ...admitted.admission.scope.identity,
                  ...admitted.execution,
                  operationId: admitted.admission.scope.submissionId,
                },
                owner: {
                  identity: admitted.admission.scope.identity,
                  profileId: admitted.execution.profileId,
                  configRevision: admitted.execution.configRevision,
                  submissionId: admitted.admission.scope.submissionId,
                  clientId: admitted.admission.scope.clientId,
                  admittedConfig: controlValue(admitted.admission.profile) as PluginHostJson,
                  permissionCeiling: route.permissions(admitted.admission.profile.profile),
                },
              })
            : []),
        ];
        await executeQueued(
          childSession,
          admitted,
          parent.connectionId,
          fanout,
          family.approval,
          childTools,
          signal,
        );
      } finally {
        releaseChildTools?.();
      }
      const view = views
        .loadSessionView(admitted.admission.scope.identity)
        .find((entry) => entry.submissionId === admitted.admission.scope.submissionId);
      return {
        outcome:
          view?.status === "completed"
            ? "completed"
            : view?.status === "stopped"
              ? "interrupted"
              : !view || view.status === "reconciliation-required"
                ? "unknown"
                : "failed",
        text: view?.status === "completed" ? (view.text ?? null) : null,
        retirement: !view || view.status === "reconciliation-required" ? "unknown" : "quiescent",
        // Only the provider's own refusal lets the role's fallback chain move to another model.
        ...(view?.status !== "provider-failed" || view.failure === "no-model-bound"
          ? {}
          : {
              failure:
                view.failure === "provider-rate-limited"
                  ? ("rate-limit" as const)
                  : ("provider-error" as const),
            }),
      };
    },
  });
  const childFamilies = new Map<
    string,
    {
      tools: readonly SelectedModelTool[];
      approval: RuntimeCommandApprovalOptions;
    }
  >();
  const releaseChildOwner = options.pluginRoute?.dispatcher.children.bind(
    childWork,
    options.pluginRoute.dispatcher.generations,
  );
  let service: PrivateLocalService | undefined;
  const packageDelegations = new Map<
    string,
    {
      roleId: string;
      roleRevision: string;
      session: SessionContext;
      selection: TrustedClientSubmitContext;
      captured: CapturedSubmissionConfiguration;
      approvalSettings: RuntimeCommandApprovalOptions;
      signal: AbortSignal;
      task: string;
      /** The package's own tool the model-free run invokes instead of starting a child. */
      handoff?: { tool: string; input: PluginHostJson };
      caller: { origin: string; packageId: string; contributionId: string };
      retirement: "quiescent" | "unknown";
      settle(): void;
    }
  >();
  type Admitted = NonNullable<ClientSubmitResult["admitted"]>;
  async function executeQueued(
    current: SessionContext,
    admitted: Admitted,
    connectionId: string,
    sendFrame: (frame: Uint8Array) => boolean,
    approvalSettingsForRequest: RuntimeCommandApprovalOptions,
    mcpTools?: readonly SelectedModelTool[],
    childSignal?: AbortSignal,
  ): Promise<void> {
    if (generatedConversationProfiles.has(current.execution.profileId))
      registerPrivateConversationOrigin(admitted, {
        profileId: current.execution.profileId,
        runtimeId: current.identity.runtimeId,
      });
    const actualExecution = executionOf(admitted);
    const priorSubmission = current.projection.submissions.find(
      (submission) =>
        submission.clientId === admitted.admission.scope.clientId &&
        submission.submissionId === admitted.admission.scope.submissionId,
    );
    if (
      priorSubmission &&
      priorSubmission.terminal !== null &&
      priorSubmission.execution !== null &&
      sameExecution(actualExecution, priorSubmission.execution)
    ) {
      return;
    }
    const commandExecutor = (() => {
      if (!admitted.commandAuthorityAvailable) return undefined;
      const owned = commandExecution.createTurnExecutor({
        admitted,
        journal,
        jobs: {
          manager: runTools.jobs,
          sink: () => runToolsFor(journal)?.sinkFor(admitted.admission.scope),
        },
        approval: approvalSettingsForRequest,
        ...(usageReceipts === undefined ? {} : { usageReceipts }),
        requestUserApproval: requestCommandApproval,
        grants: grantService.enforcement,
      });
      return Object.freeze({
        timeoutMs: commandExecution.commandTimeoutMs,
        execute: async (input: Parameters<typeof owned.execute>[0]) => {
          const result = await owned.execute(input);
          // A started job has no result to show yet; its `job.updated` events carry it.
          if (result.status === "started") return result;
          try {
            notify(
              sendFrame,
              "runtime.command.result",
              projectRuntimeCommandResult({
                identity: current.identity,
                submissionId: admitted.admission.scope.submissionId,
                call: input.call,
                execution: actualExecution,
                result,
                workspaceRoot: workspaceDirectory,
              }),
            );
          } catch {
            // A result presentation failure cannot change the recorded command outcome.
          }
          return result;
        },
      });
    })();
    if (
      current.projection.submissions.some(
        (entry) => entry.submissionId === current.readyId && entry.terminal === null,
      )
    ) {
      appendEvent(
        current,
        {
          kind: "submission.terminal",
          clientId: CLIENT_ID,
          submissionId: current.readyId,
          outcome: "completed",
        },
        sendFrame,
      );
      appendEvent(current, { kind: "stream.completed", execution: current.execution }, sendFrame);
    }
    appendEvent(
      current,
      {
        kind: "submission.started",
        submissionId: admitted.admission.scope.submissionId,
        clientId: admitted.admission.scope.clientId,
        execution: actualExecution,
      },
      sendFrame,
    );
    pluginEvent(admitted, "run.started", "pending");
    const admittedProfile = admitted.admission.profile.profile;
    const submitted = packageSubmissions.get(admitted.admission.scope.submissionId);
    const prompt = admitted.admission.message;
    const turnRole: ModelRole | undefined =
      submitted?.role ??
      (isRecord(prompt) && typeof prompt["text"] === "string" && userImages(prompt["text"])
        ? "vision"
        : undefined);
    const selectedProvider = providerForRole(admittedProfile, turnRole);
    // A bound vision model that is gone must not hand the images to a model that cannot read them.
    const roleGone =
      turnRole === "vision" &&
      rolesOf(admittedProfile).vision !== undefined &&
      bindingForRole(rolesOf(admittedProfile), providers, "vision") === undefined;
    const selection = selectionFor(roleGone ? undefined : selectedProvider);
    if (!selection || !selectedProvider) {
      let status: "context-unavailable" | "reconciliation-required" = "context-unavailable";
      try {
        await appendAdmittedUserMessage(journal, admitted);
        if (!(await completeRefusedConversationIfSafe(journal, admitted))) {
          status = "reconciliation-required";
        }
      } catch {
        status = "reconciliation-required";
      }
      await storeView(
        current,
        admitted,
        status,
        undefined,
        journal,
        views,
        roleGone ? "role-unavailable" : "no-model-bound",
      );
      finishTurn(current, admitted, actualExecution, "failed", undefined, sendFrame, connectionId);
      return;
    }
    const activeTurn: ActiveTurn = {
      identity: current.identity,
      submissionId: admitted.admission.scope.submissionId,
      execution: actualExecution,
      controller: new AbortController(),
      connectionId,
      sendFrame,
      session: current,
      provider: selectedProvider,
    };
    activeTurns.set(activeTurn.submissionId, activeTurn);
    let childStop: Promise<boolean> | undefined;
    const stopChild = () => {
      childStop = stopActiveTurn(activeTurn);
    };
    childSignal?.addEventListener("abort", stopChild, { once: true });
    if (childSignal?.aborted) stopChild();
    approvalChannels.set(actualExecution.runId, {
      sendFrame,
      signal: activeTurn.controller.signal,
    });
    commandApprovalChannels.set(actualExecution.runId, {
      scope: admitted.admission.scope,
      sendFrame,
      signal: activeTurn.controller.signal,
    });
    notify(sendFrame, "runtime.session.stop.state", {
      snapshot: snapshotFor(
        current,
        profileCatalog,
        views,
        providers,
        connectionId,
        pendingApprovalSnapshot(),
        activeStopSnapshot(),
      ),
    });
    notify(sendFrame, "runtime.command.stop.state", {
      activeStop: activeStopSnapshot() ?? null,
    });
    let outcome: ClientTurnDisplayResult | undefined;
    let capturedText: string | undefined;
    const warningPrefix = (admitted.customization?.warnings ?? [])
      .map((warning) => `[SyPi warning] ${warning}\n`)
      .join("");
    if (warningPrefix)
      notify(sendFrame, "runtime.session.progress", {
        identity: admitted.admission.scope.identity,
        submissionId: admitted.admission.scope.submissionId,
        profileId: admitted.execution.profileId,
        execution: actualExecution,
        text: warningPrefix,
      });
    const observed: { rejection?: SessionViewFailure; detail?: string } = {};
    const turnSettings = contextSettings(
      admitted.admission.profile.profile.sections.context?.values ?? {},
    );
    const credentials = providers.map((item) => item.selection.apiKey);
    const peerOptions = {
      ...(options.pluginRoute ? { pluginDispatcher: options.pluginRoute.dispatcher } : {}),
      ...(mcpTools === undefined
        ? {}
        : {
            selectMcpTools: () => [
              ...mcpTools.filter((tool) => "plugin" in tool),
              ...consentMcpTools(
                mcpTools.filter((tool): tool is SelectedMcpTool => !("plugin" in tool)),
                {
                  execution: actualExecution,
                  scope: admitted.admission.scope,
                },
                grantService.enforcement,
                (target) =>
                  runTools.awaitingApproval(
                    actualExecution.runId,
                    (async () => {
                      const { signal } = activeTurn.controller;
                      if (signal.aborted) return false;
                      let resolveConsent!: (value: boolean) => void;
                      const promise = new Promise<boolean>((settle) => {
                        resolveConsent = settle;
                      });
                      pendingMcpApprovals.set(target.approvalId, target);
                      const abort = () => {
                        pendingMcpApprovals.delete(target.approvalId);
                        resolveConsent(false);
                      };
                      signal.addEventListener("abort", abort, { once: true });
                      approvalRecords.set(target.approvalId, {
                        scope: admitted.admission.scope,
                        session: current,
                        execution: actualExecution,
                        target: controlValue(target.target),
                        settle: (decision) => {
                          signal.removeEventListener("abort", abort);
                          pendingMcpApprovals.delete(target.approvalId);
                          resolveConsent(decision === "approved");
                        },
                      });
                      appendEvent(
                        current,
                        {
                          kind: "approval.waiting",
                          approvalId: target.approvalId,
                          submissionId: admitted.admission.scope.submissionId,
                          clientId: admitted.admission.scope.clientId,
                          execution: actualExecution,
                        },
                        fanout,
                      );
                      notify(fanout, "runtime.mcp.approval.pending", target.target);
                      publishQueue();
                      return await promise;
                    })(),
                  ),
                admitted.grantAuthority,
              ),
            ],
          }),
      recordContributors: (observation: ContributorObservation) => {
        contributorReceipts?.record(observation);
      },
      recordUsage: (observation: UsageObservation) => {
        usageReceipts?.record(observation);
        if (admitted.admission.receipt.queue?.enqueue.child) {
          const calls = childUsage.get(current.identity.sessionId) ?? new Map();
          calls.set(
            `${observation.effectId}:${observation.resultSequence}`,
            neutralUsage(observation.call),
          );
          childUsage.set(current.identity.sessionId, calls);
          publishQueue();
        }
        const owner = pluginOwners.get(JSON.stringify(observation.scope));
        if (owner) {
          const usage = neutralUsage(observation.call);
          const spent = debitContinuationAllowance(admitted.admission.scope.identity, usage);
          if (spent === "unreported")
            noteAllowance(
              admitted.admission.scope.identity,
              admitted.admission.profileId,
              "a model call reported no usage, so the continuation allowance ended; the turn stops at the profile limit",
            );
          pluginEvent(
            owner,
            "model.usage",
            "completed",
            observation.effectId,
            observation.resultSequence,
            { modelId: selection.selection.model, ...usage },
          );
        }
      },
      journal,
      maxModelRequests: requestBudget(
        childSignal === undefined
          ? turnSettings.maxModelRequestsPerTurn
          : turnSettings.maxModelRequestsPerChild,
      ),
      publish: (result: ClientTurnDisplayResult) => {
        outcome = result;
        return true;
      },
      publishProgress: (progress: ClientTurnProgress) => {
        capturedText = warningPrefix + progress.text;
        return notify(sendFrame, "runtime.session.progress", {
          identity: progress.identity,
          submissionId: progress.submissionId,
          profileId: progress.profileId,
          execution: progress.actualExecution,
          text: warningPrefix + progress.text,
        });
      },
      publishUsage: (usage: ClientTurnUsage) =>
        notify(sendFrame, "runtime.session.usage", {
          identity: usage.identity,
          submissionId: usage.submissionId,
          execution: usage.execution,
          calls: usage.calls,
        }),
      fetcher: (
        (permitted: typeof fetch): typeof fetch =>
        async (input, init) => {
          let reply: Response;
          try {
            reply = await permitted(input, init);
          } catch (error) {
            if (!activeTurn.controller.signal.aborted) {
              observed.detail = describeTransportFailure(error, credentials);
              if (connectionNeverMade(error)) observed.rejection = "provider-unreachable";
            }
            throw error;
          }
          if (reply.status === 401 || reply.status === 403)
            observed.rejection = "provider-unauthorized";
          else if (reply.status === 429) observed.rejection = "provider-rate-limited";
          if (reply.ok) delete observed.detail;
          else observed.detail = await describeRejection(reply, credentials);
          return reply;
        }
      )(
        providerPermits.wrap(
          selectedProvider.fetcher,
          Math.max(
            resolveChildWork(admittedProfile.sections.pluginConfiguration.values["hostChildWork"])
              .limits.providerRequests,
            childParallel ?? 0,
          ),
        ),
      ),
      ...(selectedProvider.toolDescriptions === undefined
        ? {}
        : { toolDescriptions: selectedProvider.toolDescriptions }),
      ...(commandExecutor === undefined ? {} : { commandExecutor }),
      signal: activeTurn.controller.signal,
    };
    const releaseActivity = runToolsFor(journal)?.bind(
      admitted.admission.scope,
      (event) => {
        // A child's stated intent is what the client's agent tray shows for it while it runs.
        if (event.kind === "run.intent" && admitted.admission.receipt.queue?.enqueue.child) {
          childIntents.set(current.identity.sessionId, event.text);
          publishQueue();
        }
        return appendEvent(current, event, sendFrame);
      },
      (call) => {
        const { callId, outcome: done } = call;
        // Reads and searches are not journaled; plugins still hear that they completed.
        if (!call.journaled && (done === "completed" || done === "failed"))
          pluginEvent(
            admitted,
            done === "completed" ? "tool.completed" : "tool.failed",
            done,
            callId,
          );
        pluginEvent(
          admitted,
          "tool.finished",
          done === "completed" ? "completed" : done === "failed" ? "failed" : "cancelled",
          callId,
          undefined,
          undefined,
          undefined,
          {
            name: call.kind || "tool",
            outcome: done,
            durationMs: Math.max(0, Math.round(call.elapsedMs)),
            files: call.files,
            lines: call.lines,
          },
        );
      },
    );
    const editFormat = resolveEditFormat({
      model: selection.selection.model,
      profileId: admitted.execution.profileId,
      policy: editFormats,
    });
    setRunEditFormat(admitted.execution.runId, editFormat);
    const editDescription = editToolDescription(editFormat);
    const turnPeer = createRuntimeClientPeer({
      ...peerOptions,
      ...selection,
      toolDescriptions: Object.freeze({
        ...selectedProvider.toolDescriptions,
        ...(editDescription === undefined ? {} : { edit: editDescription }),
      }),
    });
    const root = admitted.admission.receipt.queue?.enqueue.child === undefined;
    try {
      if (root) {
        childFamilies.set(actualExecution.runId, {
          tools: mcpTools ?? [],
          approval: approvalSettingsForRequest,
        });
        childWork.bind(admitted, [
          ...toolDefinitionsWithDescriptions(
            captureFileToolDescriptions(undefined, selection.selection.apiKey || "\0"),
            admitted.tools.write !== undefined,
            commandExecutor !== undefined,
            admitted.skillResources !== undefined,
            "openai",
          ).map((definition) => {
            const name = (definition as ControlObject)["name"];
            if (typeof name !== "string") throw new Error("builtin tool has no name");
            return { kind: "core" as const, id: name };
          }),
          ...(mcpTools ?? []).map((tool) => {
            if ("plugin" in tool)
              return {
                kind: "extension" as const,
                reference: {
                  registrationId: tool.plugin.registrationId,
                  expectedRevision: tool.plugin.registrationRevision,
                },
              };
            const name = tool.entry.descriptor["name"];
            if (typeof name !== "string") throw new Error("selected tool has no name");
            return { kind: "mcp" as const, selectionId: tool.alias, toolId: name };
          }),
        ]);
      }
      const delegation = packageDelegations.get(admitted.admission.scope.submissionId);
      const route = options.pluginRoute;
      if (delegation?.handoff && route) {
        await appendAdmittedUserMessage(journal, admitted);
        const result = await handoffTool({
          dispatcher: route.dispatcher,
          caller: delegation.caller,
          tool: delegation.handoff.tool,
          input: delegation.handoff.input,
          owner: {
            identity: admitted.admission.scope.identity,
            profileId: admitted.execution.profileId,
            configRevision: admitted.execution.configRevision,
            submissionId: admitted.admission.scope.submissionId,
            clientId: admitted.admission.scope.clientId,
            admittedConfig: controlValue(admitted.admission.profile) as PluginHostJson,
            permissionCeiling: route.permissions(admitted.admission.profile.profile),
          },
          runId: actualExecution.runId,
          signal: activeTurn.controller.signal,
        });
        const text = `[Tool ${delegation.handoff.tool}; untrusted result]\n${result}`;
        const conversationScope = {
          ...admitted.admission.scope,
          profileId: admitted.execution.profileId,
        };
        await journal.conversation.appendRecord({
          ...conversationScope,
          recordId: "delegated-handoff",
          kind: "assistant-message",
          content: { text },
          provider: {
            providerId: selectedProvider.kind ?? "responses",
            accountBindingId: selectedProvider.selection.accountId,
          },
        });
        if (!(await journal.conversation.completeSubmission(conversationScope)))
          throw new Error("Tool handoff could not complete");
        outcome = {
          identity: current.identity,
          clientId: admitted.admission.scope.clientId,
          submissionId: admitted.admission.scope.submissionId,
          profileId: admitted.execution.profileId,
          sequence: admitted.admission.sequence,
          status: "completed",
          text,
        };
      } else if (delegation) {
        await appendAdmittedUserMessage(journal, admitted);
        const offered = childWork.roles(actualExecution.runId, delegation.caller);
        const role = offered.roles.find(
          (entry) =>
            entry.roleId === delegation.roleId && entry.revision === delegation.roleRevision,
        );
        if (!role) throw new Error("Child role was not offered to this command");
        delegation.retirement = "unknown";
        const started = await childWork.start(
          {
            kind: "child.start",
            parentRunId: actualExecution.runId,
            expectedContextRevision: offered.contextRevision,
            delegationKey: admitted.admission.scope.submissionId,
            roleId: role.roleId,
            expectedRoleBindingRevision: role.revision,
            task: delegation.task,
            context: [],
          },
          delegation.caller,
          () => activeTurn.controller.signal.throwIfAborted(),
        );
        const child = await childWork.awaitChild(
          actualExecution.runId,
          started.child.execution.runId,
          delegation.caller,
          activeTurn.controller.signal,
        );
        if (child.outcome !== "completed" || !child.result)
          throw new Error("Delegated child did not complete");
        const disclosure = `Effective limits: ${JSON.stringify(offered.effectiveLimits)}. One level; parent joins; Stop cascades; no automatic resume.`;
        const text =
          `[Child ${role.label}; untrusted handoff]\n${disclosure}\n${child.result.text}`.slice(
            0,
            16384,
          );
        await childWork.handoff(
          {
            kind: "child.handoff",
            parentRunId: actualExecution.runId,
            childRunId: child.child.execution.runId,
            expectedContextRevision: offered.contextRevision,
            expectedResultRevision: child.result.revision,
            handoffKey: admitted.admission.scope.submissionId,
            summary: text,
          },
          delegation.caller,
          () => activeTurn.controller.signal.throwIfAborted(),
        );
        const conversationScope = {
          ...admitted.admission.scope,
          profileId: admitted.execution.profileId,
        };
        const childProvider = providerBindingForReferences(
          role.credentialReference,
          role.modelReference,
          providers,
        );
        if (!childProvider) throw new Error("Child provider binding is unavailable");
        await journal.conversation.appendRecord({
          ...conversationScope,
          recordId: "delegated-handoff",
          kind: "assistant-message",
          content: { text },
          provider: {
            providerId: childProvider.kind ?? "responses",
            accountBindingId: childProvider.selection.accountId,
          },
        });
        if (!(await journal.conversation.completeSubmission(conversationScope)))
          throw new Error("Delegated handoff could not complete");
        outcome = {
          identity: current.identity,
          clientId: admitted.admission.scope.clientId,
          submissionId: admitted.admission.scope.submissionId,
          profileId: admitted.execution.profileId,
          sequence: admitted.admission.sequence,
          status: "completed",
          text,
        };
      } else {
        await turnPeer.runAdmitted(admitted);
      }
      if (root) await childWork.join(actualExecution.runId);
    } catch {
      outcome = {
        identity: current.identity,
        clientId: admitted.admission.scope.clientId,
        submissionId: admitted.admission.scope.submissionId,
        profileId: admitted.admission.profileId,
        sequence: admitted.admission.sequence,
        status:
          packageDelegations.has(admitted.admission.scope.submissionId) &&
          activeTurn.controller.signal.aborted
            ? "stopped"
            : "reconciliation-required",
      };
    } finally {
      releaseActivity?.();
      turnPeer.dispose();
      clearRunEditFormat(admitted.execution.runId);
      if (root) {
        childWork.stop(actualExecution.runId);
        try {
          await childWork.join(actualExecution.runId);
          const delegation = packageDelegations.get(admitted.admission.scope.submissionId);
          if (delegation) delegation.retirement = "quiescent";
        } catch {
          outcome = undefined;
        }
        childFamilies.delete(actualExecution.runId);
      }
      childSignal?.removeEventListener("abort", stopChild);
      await childStop;
      approvalChannels.delete(actualExecution.runId);
      commandApprovalChannels.delete(actualExecution.runId);
      if (activeTurns.get(activeTurn.submissionId) === activeTurn)
        activeTurns.delete(activeTurn.submissionId);
      notify(sendFrame, "runtime.command.stop.state", {
        activeStop: activeStopSnapshot() ?? null,
      });
    }
    const result = outcome;
    const refusal = takeRequestRefusal(admitted);
    if (
      refusal !== undefined &&
      (result?.status === "context-unavailable" || result?.status === "provider-failed")
    ) {
      // A hook kept the request back: say who and why (redacted, within the saved-detail bound).
      observed.rejection = "request-refused";
      observed.detail = redactor.text("transcript", refusal).slice(0, 400);
    }
    const stopped = result?.status === "stopped";
    const interrupted = stopped || activeTurn.controller.signal.aborted;
    const status = stopped
      ? "stopped"
      : interrupted
        ? "reconciliation-required"
        : observed.rejection === "provider-unreachable" && result?.status !== "completed"
          ? "provider-failed"
          : (result?.status ?? "reconciliation-required");
    const text =
      result?.status === "completed"
        ? warningPrefix + result.text
        : stopped
          ? (capturedText ?? "")
          : interrupted
            ? capturedText
            : undefined;
    const saved = await storeView(
      current,
      admitted,
      status,
      status === "completed" || status === "stopped" ? text : undefined,
      journal,
      views,
      observed.rejection,
      observed.detail,
    );
    await refreshAssistantWindow(current);
    if (!saved) {
      finishTurn(
        current,
        admitted,
        actualExecution,
        interrupted ? "cancelled" : "failed",
        text,
        sendFrame,
        connectionId,
        interrupted && !stopped,
      );
      return;
    }
    finishTurn(
      current,
      admitted,
      actualExecution,
      interrupted ? "cancelled" : status === "completed" ? "completed" : "failed",
      text,
      sendFrame,
      connectionId,
      interrupted && !stopped,
    );
    return;
  }

  const packageSubmissions = new Map<
    string,
    {
      settle(): void;
      role?: ModelRole;
      owner: {
        execution: { profileId: string; runId: string; generation: string; configRevision: string };
        operationId: string;
      };
    }
  >();
  const dispatchCore = async (
    frame: Uint8Array,
    principal: PrivateLocalPrincipal,
    sendFrame: (frame: Uint8Array) => boolean,
    connectionId: string,
  ): Promise<Uint8Array | undefined> => {
    let call: RpcCallEnvelope;
    try {
      const parsed = parseRpcEnvelope(frame);
      if (parsed.kind !== "request" && parsed.kind !== "notification") return undefined;
      call = parsed;
    } catch {
      return undefined;
    }
    if (call.kind !== "request") return undefined;
    if (
      closing &&
      call.method !== "client.approval.decide" &&
      call.method !== "client.command.approval.decide" &&
      call.method !== "client.command.approval.session" &&
      call.method !== "client.context.consent.decide" &&
      call.method !== "client.session.stop"
    )
      return rpcError(call, -32011, "runtime is draining admitted work");
    const userOnly = new Set([
      "client.runtime.quitState",
      "client.runtime.quitChoice.set",
      "client.runtime.quit",
      "client.runtime.retire",
      "client.worktrees.leftovers",
      "client.worktrees.settle",
      "client.runtime.open",
      "client.command.grant.migrate",
      "client.command.invoke",
      "client.contributions.snapshot",
      "client.session.subscribe",
      "client.session.unsubscribe",
      "client.view.action",
      "client.plugins.list",
      "client.plugins.remove",
      "client.plugins.update.settle",
      "client.plugins.review",
      "client.plugins.approve",
      "client.plugins.enabled.set",
      "client.plugins.restart",
      "client.network.destinations.list",
      "client.network.destinations.set",
      "client.network.destinations.remove",
      "client.network.credential.set",
      "client.network.credential.status",
      "client.network.credential.clear",
      "client.plugin.secret.set",
      "client.plugin.secret.status",
      "client.plugin.secret.clear",
      "client.mcp.connection.list",
      "client.mcp.connection.connect",
      "client.mcp.connection.disconnect",
      "client.mcp.connection.refresh",
      "client.mcp.settings.get",
      "client.mcp.settings.set",
      "client.mcp.settings.clear",
      "client.mcp.credential.set",
      "client.mcp.credential.clear",
      "client.mcp.env.set",
      "client.mcp.env.status",
      "client.mcp.env.clear",
      "client.mcp.credential.status",
      "client.mcp.oauth.begin",
      "client.mcp.oauth.complete",
      "client.mcp.oauth.status",
      "client.mcp.oauth.cancel",
      "client.mcp.oauth.signout",
      "client.skills.settings.get",
      "client.skills.settings.set",
      "client.skills.settings.clear",
      "client.profile.list",
      "client.profile.providerBindings.list",
      "client.provider.models.list",
      "client.provider.auth",
      "client.profile.open",
      "client.profile.authReferences.select",
      "client.profile.name.set",
      "client.profile.theme.set",
      "client.profile.appearance.settings.set",
      "client.profile.context.settings.set",
      "client.context.state.get",
      "client.context.consent.decide",
      "client.context.compact.request",
      "client.side.ask",
      "client.side.cancel",
      "client.handoff.summarize",
      "client.ask.answer",
      "client.job.cancel",
      "client.job.output",
      "client.profile.authReferences.follow",
      "client.profile.authReferences.freeze",
      "client.profile.authReferences.detach",
      "client.profile.appearance.follow",
      "client.profile.appearance.freeze",
      "client.profile.appearance.detach",
      "client.profile.pluginConfiguration.follow",
      "client.profile.pluginConfiguration.freeze",
      "client.profile.pluginConfiguration.detach",
      "client.profile.pluginSettings.get",
      "client.profile.pluginSettings.set",
      "client.profile.instructions.preview",
      "client.profile.instructions.set",
      "client.profile.instructions.follow",
      "client.profile.instructions.freeze",
      "client.profile.instructions.detach",
      "client.profile.skills.set",
      "client.profile.skills.clear",
      "client.profile.skills.follow",
      "client.profile.skills.freeze",
      "client.profile.skills.detach",
      "client.profile.theme.revert",
      "client.profile.discard",
      "client.profile.save",
      "client.profile.export",
      "client.profile.import.preview",
      "client.profile.import",
      "client.profile.create",
      "client.profile.starter.offer",
      "client.profile.starter.confirm",
      "client.profile.copy",
      "client.profile.delete",
      "client.profile.select",
      "client.session.submit",
      "client.session.stop",
      "client.session.stopAndContinue",
      "client.subscription.state",
      "client.subscription.resume",
      "client.subscription.cancel",
      "client.child.stop",
      "client.child.entries",
      "client.runtime.policy.set",
      "client.session.shell",
      "client.session.shell.stop",
      "client.queue.snapshot",
      "client.queue.read",
      "client.queue.follow",
      "client.queue.policy.set",
      "client.queue.continue",
      "client.queue.remove",
      "client.queue.resume",
      "client.session.original.get",
      "client.session.original.range.get",
      "client.session.original.pin",
      "client.session.original.lifetime.get",
      "client.originals.settings.get",
      "client.originals.settings.set",
      "client.session.usage.get",
      "client.session.usage.requests.list",
      "client.session.usage.requests.page",
      "client.session.fork",
      "client.session.forks.list",
      "client.workspace.directories",
      "client.session.handoff.link",
      "client.session.catalog.page",
      "client.session.metadata.update",
      "client.session.metadata.get",
      "client.session.recorded.page",
      "client.session.recorded.summaries.page",
      "client.session.recorded.preview",
      "client.session.history.page",
      "client.session.recorded.messages.page",
      "client.session.recorded.messages.search",
      "client.session.recorded.filtered.page",
      "client.session.recorded.admissions.page",
      "client.session.admission.metadata.get",
      "client.session.contributors.get",
      "client.approval.decide",
      "client.approval.review",
      "client.command.approval.decide",
      "client.command.approval.session",
      "client.command.approval.mode.set",
      "client.command.grant.revoke",
      "client.file.grant.revoke",
      "client.command.state.get",
    ]);
    if (
      (userOnly.has(call.method) ||
        call.method.startsWith("client.profile.context.") ||
        call.method.startsWith("client.mcp.context.")) &&
      principal !== "user"
    )
      return rpcError(call, -32001, "user principal required");
    if (call.method === "client.context.state.get") {
      const params = objectParams(call.params, ["profileId"]);
      if (!params || !identifier(params["profileId"]))
        return rpcError(call, -32602, "invalid Context profile");
      return response(call, { context: contextControl.state(params["profileId"]) });
    }
    if (call.method === "client.context.compact.request") {
      const params = objectParamsWithOptional(
        call.params,
        ["profileId"],
        ["instructions", "cancel"],
      );
      const instructions = params?.["instructions"] ?? "";
      if (
        !params ||
        !identifier(params["profileId"]) ||
        typeof instructions !== "string" ||
        Buffer.byteLength(instructions) > 4096 ||
        (params["cancel"] !== undefined && params["cancel"] !== true) ||
        profileCatalog.loadProfile(params["profileId"])?.status !== "available"
      )
        return rpcError(call, -32602, "invalid manual compaction request");
      if (params["cancel"] === true)
        return response(call, { staged: contextControl.unstageManual(params["profileId"]) });
      contextControl.stageManual(params["profileId"], instructions.trim());
      return response(call, { staged: true });
    }
    if (call.method === "client.side.ask" || call.method === "client.handoff.summarize") {
      // A handoff summary is a side request with the caller's own instructions and a larger body.
      const handoff = call.method === "client.handoff.summarize";
      const params = handoff
        ? objectParams(call.params, ["profileId", "askId", "instructions", "material", "role"])
        : objectParams(call.params, ["profileId", "askId", "question"]);
      const question = params?.[handoff ? "material" : "question"];
      const instructions = params?.["instructions"];
      if (
        !params ||
        !identifier(params["profileId"]) ||
        !identifier(params["askId"]) ||
        typeof question !== "string" ||
        question.trim() === "" ||
        Buffer.byteLength(question) > (handoff ? MAX_HANDOFF_BYTES : 16_384) ||
        (handoff &&
          (typeof instructions !== "string" ||
            instructions.trim() === "" ||
            Buffer.byteLength(instructions) > 16_384 ||
            !identifier(params["role"]))) ||
        sideAsks.has(params["askId"])
      )
        return rpcError(
          call,
          -32602,
          handoff ? "invalid handoff request" : "invalid side question",
        );
      const admission = profileCatalog.admit(connectionId, params["profileId"]);
      const selected =
        admission.status === "admitted"
          ? providerForRole(
              admission.snapshot.profile,
              // A handoff names its role; any other value ("default") means the profile's own model.
              handoff ? (isModelRole(params["role"]) ? params["role"] : undefined) : "fast",
            )
          : undefined;
      const peer = selectionFor(selected);
      if (!selected || !peer)
        return response(call, { status: "failed", reason: "no model is selected" });
      if (
        selected.kind === "xai-responses" ||
        selected.kind === "meta-responses" ||
        selected.kind === "azure-responses"
      )
        return response(call, {
          status: "failed",
          reason: handoff
            ? "handoff summaries are not available for this provider"
            : "side questions are not available for this provider",
        });
      const { provider: family, selection, ...rest } = peer;
      const controller = new AbortController();
      sideAsks.set(params["askId"], controller);
      try {
        const answer = await askSide({
          provider: family,
          selection,
          question,
          ...(handoff
            ? { system: instructions as string, outputTokens: HANDOFF_OUTPUT_TOKENS }
            : {}),
          fetcher: selected.fetcher,
          signal: controller.signal,
          ...("maxOutputTokens" in rest ? { maxOutputTokens: rest.maxOutputTokens } : {}),
          ...(family === "chat-completions"
            ? { chat: rest as NonNullable<Parameters<typeof askSide>[0]["chat"]> }
            : {}),
        });
        return response(call, answer as unknown as ControlValue);
      } finally {
        sideAsks.delete(params["askId"]);
      }
    }
    if (call.method === "client.side.cancel") {
      const params = objectParams(call.params, ["askId"]);
      if (!params || !identifier(params["askId"]))
        return rpcError(call, -32602, "invalid side question");
      const pending = sideAsks.get(params["askId"]);
      pending?.abort();
      return response(call, { cancelled: pending !== undefined });
    }
    if (call.method === "client.ask.answer") {
      const params = objectParams(call.params, ["askId", "answer"]);
      const answer = params?.["answer"];
      const shape =
        isRecord(answer) &&
        exactKeys(answer, ["selected", "text"]) &&
        typeof answer["text"] === "string" &&
        Array.isArray(answer["selected"]) &&
        answer["selected"].every((label) => typeof label === "string");
      if (!params || !identifier(params["askId"]) || (answer !== null && !shape))
        return rpcError(call, -32602, "invalid answer");
      const verdict = runTools.asks.answer(
        params["askId"],
        answer === null ? null : (answer as unknown as AskAnswer),
      );
      if (verdict === "invalid") return rpcError(call, -32602, "invalid answer");
      return verdict === "accepted"
        ? response(call, { status: "ok" })
        : rpcError(call, -32008, "that question is no longer waiting");
    }
    if (call.method === "client.job.cancel") {
      const params = objectParams(call.params, ["jobId"]);
      if (!params || !identifier(params["jobId"])) return rpcError(call, -32602, "invalid job");
      const owner = runTools.jobs.owner(params["jobId"]);
      if (owner !== undefined && runTools.jobs.cancel(owner, params["jobId"]))
        return response(call, { status: "cancelling" });
      // A package's job without a stop handler is still running; it just has nothing to stop it with.
      return rpcError(
        call,
        -32008,
        runTools.jobs.get(owner ?? "", params["jobId"])?.status === "running"
          ? "that job has no stop; its package ends it"
          : "that job is not running",
      );
    }
    if (call.method === "client.job.output") {
      const params = objectParams(call.params, ["jobId", "offset", "limit"]);
      const { offset, limit } = params ?? {};
      if (
        !params ||
        !identifier(params["jobId"]) ||
        typeof offset !== "number" ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        typeof limit !== "number" ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 256 * 1024
      )
        return rpcError(call, -32602, "invalid job output range");
      const owner = runTools.jobs.owner(params["jobId"]);
      const range =
        owner === undefined
          ? undefined
          : runTools.jobs.output(owner, params["jobId"], { offset, limit });
      return range ? response(call, range) : rpcError(call, -32008, "that job is gone");
    }
    if (call.method === "client.context.consent.decide") {
      const params = objectParams(call.params, ["target", "choice"]);
      if (!params) return rpcError(call, -32602, "invalid Context decision");
      try {
        return response(call, {
          choice: contextControl.decide(params["target"], params["choice"]),
        });
      } catch {
        return rpcError(call, -32006, "Context decision is invalid, stale or not offered");
      }
    }
    if (call.method === "client.command.approval.session") {
      if (principal !== "user") return rpcError(call, -32001, "user principal required");
      return serializeQueue(async () => {
        const params = objectParams(call.params, [
          "target",
          "offerId",
          "revision",
          "expectedEpoch",
          "highRiskConfirmed",
        ]);
        const target = params && commandApprovalTarget(params["target"]);
        const pending = target && pendingCommandApprovals.get(target.approvalId);
        const action = target && commandConsentActions.get(target.approvalId);
        const owner = target && approvalRecords.get(target.approvalId);
        if (!params || !pending || !action || !owner)
          return rpcError(call, -32602, "that command approval is not waiting");
        // Opaque (redacted or truncated) arguments cannot be named exactly, so they never persist.
        if (pending.request.action["redacted"] || pending.request.action["truncated"])
          return rpcError(call, -32007, "this command cannot be allowed for the session");
        try {
          const committed = committedApprovals.has(target.approvalId);
          if (committed) await commitApproval(target.approvalId, controlValue(target), "approved");
          const decided = committed
            ? { approvalId: target.approvalId, decision: "allow-once" }
            : await grantRoutes("client.command.approval.decide", {
                ...params,
                decision: "allow-once",
              });
          sessionCommandGrants.add(
            sessionCommandKey(
              pending.request.execution.profileId,
              session.identity.sessionId,
              action,
            ),
          );
          return response(call, decided);
        } catch {
          return rpcError(call, -32007, "command approval decision conflicts or could not commit");
        }
      });
    }
    if (call.method === "client.approval.review") {
      return serializeQueue(async () => {
        const params = objectParams(call.params, ["approval", "selection"]);
        const target = params && encodeApprovalBinding(params["approval"]);
        const pending = target && pendingApprovals.get(target.approvalId);
        const entry = target && approvalRecords.get(target.approvalId);
        if (
          !params ||
          !target ||
          !pending ||
          !entry ||
          entry.receipt !== undefined ||
          JSON.stringify(entry.target) !== JSON.stringify(controlValue(target))
        )
          return rpcError(call, -32602, "that approval is not waiting");
        const outcome = approvalReviews.select({
          approvalId: target.approvalId,
          target: pending.request.target,
          replacementDigest: target.replacementDigest,
          masked: target.preview?.masked ?? [],
          selection: params["selection"],
        });
        return outcome.status === "kept"
          ? response(call, { digest: outcome.digest, review: outcome.review })
          : rpcError(call, -32602, outcome.reason);
      });
    }
    if (Object.hasOwn(GRANT_ROUTES, call.method)) {
      if (principal !== "user") return rpcError(call, -32001, "user principal required");
      return serializeQueue(async () => {
        try {
          let routed = call.params;
          if (call.method === "client.approval.decide" && isRecord(call.params)) {
            // The digest of a hunk selection travels with the decision and is not a grant field.
            const { selectionDigest, ...rest } = call.params;
            const named = call.params["approval"];
            const id = isRecord(named) ? named["approvalId"] : undefined;
            if (
              typeof id !== "string" ||
              !approvalReviews.admit(id, call.params["decision"], selectionDigest)
            )
              return rpcError(call, -32007, "approval decision conflicts or could not commit");
            routed = rest as typeof routed;
          }
          if (
            call.method === "client.approval.decide" ||
            call.method === "client.command.approval.decide"
          ) {
            const command = call.method === "client.command.approval.decide";
            const params = objectParams(routed, [command ? "target" : "approval", "decision"]);
            const target =
              params &&
              (command
                ? commandApprovalTarget(params["target"])
                : encodeApprovalBinding(params["approval"]));
            if (
              target &&
              (params?.["decision"] === "allow-once" || params?.["decision"] === "deny") &&
              committedApprovals.has(target.approvalId)
            ) {
              await commitApproval(
                target.approvalId,
                controlValue(target),
                params["decision"] === "deny" ? "denied" : "approved",
              );
              return response(call, {
                approvalId: target.approvalId,
                decision: params["decision"],
              });
            }
          }
          return response(call, await grantRoutes(call.method, routed));
        } catch {
          return rpcError(
            call,
            -32007,
            call.method === "client.approval.decide"
              ? "approval decision conflicts or could not commit"
              : call.method === "client.command.approval.decide"
                ? "command approval decision conflicts or could not commit"
                : "consent identity changed or could not commit",
          );
        }
      });
    }

    const readRetainedOriginal = async (
      submissionId: string,
      effectId: string,
      captured?: { readonly identity: SessionContext["identity"]; readonly profileId: string },
    ) => {
      const selected = session;
      const current = () => captured !== undefined || session === selected;
      const profileId = captured?.profileId ?? selected.execution.profileId;
      const submission = await journal.readUserSubmission(
        captured?.identity ?? selected.identity,
        submissionId,
      );
      if (!submission) return undefined;
      const scope = submission.scope;
      const effect = submission?.effects.find((item) => item.effectId === effectId);
      if (!current() || !effect || (effect.outcome !== "completed" && effect.outcome !== null))
        return undefined;
      const value = await createOriginalStore({
        directory: join(stateDirectory, "originals"),
        scope,
        journal,
      }).read(effect);
      if (!current() || value === undefined) return undefined;
      const retainedInput = {
        value,
        effect,
        scope,
        profileId: profileId,
        root: realpathSync(workspaceDirectory),
        policy: filePolicy,
      };
      const workspace = retainedWorkspaceSearchOriginal(retainedInput);
      if (workspace) {
        const authorities: (() => boolean)[] = [];
        for (const child of submission.effects) {
          if (!child.effectId.startsWith(`${effectId}:file:`) || child.outcome !== "completed")
            continue;
          const childValue = await createOriginalStore({
            directory: join(stateDirectory, "originals"),
            scope,
            journal,
          }).read(child);
          if (childValue === undefined) return undefined;
          const source = retainedSearchOriginal({
            ...retainedInput,
            value: childValue,
            effect: child,
          });
          if (!source || source.operation["diagnoseEncoding"] !== true) return undefined;
          const consent = source.operation["grantId"];
          const claim =
            typeof consent === "string" && consent.startsWith("consent:")
              ? await grantService.enforcement.retained(
                  {
                    profileId,
                    runId: source.operation["runId"] as string,
                    generation: source.operation["generation"] as string,
                    configRevision: source.operation["configRevision"] as string,
                  },
                  consent,
                  { family: "file", operation: "read", path: source.operation["path"] as string },
                )
              : undefined;
          authorities.push(
            () =>
              !revokedFileGrantIds.has(source.grantId) &&
              (!(typeof consent === "string" && consent.startsWith("consent:")) ||
                claim?.current() === true),
          );
        }
        const isCurrent = () => authorities.every((check) => check());
        if (!current() || !isCurrent()) return undefined;
        return {
          bytes: Buffer.from(JSON.stringify(value), "utf8"),
          origin: workspace,
          reference: { submissionId: scope.submissionId, effectId: effect.effectId },
          selected,
          isCurrent,
          expired: isExpiredOriginal(value),
        };
      }
      const retained =
        retainedSearchOriginal(retainedInput) ??
        retainedFileReadOriginal(retainedInput) ??
        retainedFileEditOriginal(retainedInput);
      const command = retained
        ? undefined
        : commandExecution.retainedOriginal({
            value,
            effect,
            profileId: profileId,
          });
      const retainedId = retained?.operation["grantId"];
      const consentBound = typeof retainedId === "string" && retainedId.startsWith("consent:");
      const consentClaim =
        retained && consentBound
          ? await grantService.enforcement.retained(
              {
                profileId: profileId,
                runId: retained.operation["runId"] as string,
                generation: retained.operation["generation"] as string,
                configRevision: retained.operation["configRevision"] as string,
              },
              retained.operation["grantId"] as string,
              {
                family: "file",
                operation: retained.operation["kind"] === "managed-file-edit" ? "edit" : "read",
                path: retained.operation["path"] as string,
              },
            )
          : undefined;
      const origin = retained?.operation ?? command?.operation;
      const isCurrent = retained
        ? () =>
            !revokedFileGrantIds.has(retained.grantId) &&
            (!consentBound || consentClaim?.current() === true)
        : command?.isCurrent;
      if (!origin || !isCurrent || !isCurrent()) return undefined;
      const bytes = Buffer.from(JSON.stringify(value), "utf8");
      if (!current() || !isCurrent()) return undefined;
      const storedResult =
        value !== null && typeof value === "object" && !Array.isArray(value)
          ? (value as ControlObject)["result"]
          : undefined;
      const capture =
        storedResult && typeof storedResult === "object" && !Array.isArray(storedResult)
          ? (storedResult as ControlObject)
          : undefined;
      return {
        bytes,
        origin,
        reference: { submissionId: scope.submissionId, effectId: effect.effectId },
        selected,
        isCurrent,
        expired: isExpiredOriginal(value),
        ...(capture?.["captureStatus"] === "partial"
          ? {
              captureStatus: "partial",
              storageLimitBytes:
                typeof capture["storageLimitBytes"] === "number"
                  ? capture["storageLimitBytes"]
                  : null,
            }
          : {}),
      };
    };
    const prepareQueuedPlugins = (
      admitted: Parameters<typeof executeQueued>[1],
      retained: SessionContext,
    ) => {
      const key = JSON.stringify(admitted.admission.scope);
      const route = options.pluginRoute;
      let releaseOriginals: (() => void) | undefined;
      const releaseRetainedCustomization = route?.dispatcher.retainCustomizationRun(
        admitted.execution.runId,
        admitted.execution.profileId,
        admitted.customization?.bindings ?? [],
        () =>
          serializeQueue(async () => {
            const entry = queue.get(key);
            if (!entry || entry.receipt.state !== "queued") return;
            entry.receipt = await journal.transitionQueue({
              scope: entry.receipt.scope,
              expectedVersion: entry.receipt.version,
              state: "removed",
            });
            indexQueue(entry.receipt);
            entry.lease?.release();
            entry.releaseCustomization?.();
            delete entry.releaseCustomization;
            delete entry.lease;
            delete entry.run;
            pluginOwners.delete(key);
            appendEvent(
              retained,
              {
                kind: "submission.removed",
                submissionId: admitted.admission.scope.submissionId,
                clientId: admitted.admission.scope.clientId,
              },
              fanout,
            );
            publishQueue();
          }),
        undefined,
        admitted.admission.generationLease,
      );
      let released = false;
      const releaseCustomization = () => {
        if (released) return;
        released = true;
        releaseOriginals?.();
        releaseRetainedCustomization?.();
      };
      try {
        if (route) {
          for (const binding of admitted.customization?.bindings ?? []) {
            const descriptor = route.dispatcher.customizationDescriptor(admitted.execution.runId, {
              registrationId: binding.registrationId,
              expectedRevision: binding.revision,
            });
            const layout = admitted.customization?.layout.some((slot) =>
              slot.contents.some(
                (selector) =>
                  selector.origin === binding.key.origin &&
                  selector.packageId === binding.key.packageId &&
                  selector.contributionId === binding.key.contributionId,
              ),
            );
            if (!descriptor && !layout)
              throw new Error("captured execution binding is unavailable");
          }
        }
        if (
          route &&
          admitted.customization?.bindings.some((binding) => {
            const descriptor = route.dispatcher.customizationDescriptor(admitted.execution.runId, {
              registrationId: binding.registrationId,
              expectedRevision: binding.revision,
            });
            return (
              descriptor?.kind === "transforming-hook" && descriptor.phase === "tool.after_result"
            );
          })
        ) {
          const captured = {
            identity: admitted.admission.scope.identity,
            profileId: admitted.execution.profileId,
          };
          releaseOriginals = route.dispatcher.turns.bindOriginals(
            admitted.execution.runId,
            admitted.execution.profileId,
            admitted.execution.configRevision,
            async (effect) => {
              const original = await readRetainedOriginal(
                effect.submissionId,
                effect.effectId,
                captured,
              );
              if (original?.expired) return { status: "expired" };
              if (!original || effect.offset > original.bytes.length || !original.isCurrent())
                return { status: "unavailable" };
              const end = Math.min(effect.offset + effect.length, original.bytes.length);
              const bytes = original.bytes.subarray(effect.offset, end);
              return {
                status: "available",
                format: "stored-json",
                encoding: "base64",
                offset: effect.offset,
                byteLength: bytes.length,
                totalBytes: original.bytes.length,
                ...(original.captureStatus
                  ? {
                      captureStatus: original.captureStatus,
                      storageLimitBytes: original.storageLimitBytes ?? null,
                    }
                  : {}),
                partial: effect.offset !== 0 || end < original.bytes.length,
                final: end === original.bytes.length,
                base64: bytes.toString("base64"),
                reference: original.reference,
                origin: original.origin as PluginHostJson,
              };
            },
          );
          bindResultProjection(admitted, route.dispatcher, async (effectId) => {
            const original = await readRetainedOriginal(
              admitted.admission.scope.submissionId,
              effectId,
              captured,
            );
            return original !== undefined && !original.expired && original.isCurrent();
          });
        }
        if (route) bindRequestTransforms(admitted, route.dispatcher, route.events);
        const pluginTools =
          route && admitted.customization
            ? selectPluginTools({
                dispatcher: route.dispatcher,
                selectors: admitted.customization.tools,
                bindings: admitted.customization.bindings,
                originals: createOriginalStore({
                  directory: join(stateDirectory, "originals"),
                  scope: admitted.admission.scope,
                  journal,
                }),
                scope: {
                  ...admitted.admission.scope.identity,
                  ...admitted.execution,
                  operationId: admitted.admission.scope.submissionId,
                },
                owner: {
                  identity: admitted.admission.scope.identity,
                  profileId: admitted.execution.profileId,
                  configRevision: admitted.execution.configRevision,
                  submissionId: admitted.admission.scope.submissionId,
                  clientId: admitted.admission.scope.clientId,
                  admittedConfig: controlValue(admitted.admission.profile) as PluginHostJson,
                  permissionCeiling: route.permissions(admitted.admission.profile.profile),
                },
              })
            : [];
        return { release: releaseCustomization, tools: pluginTools };
      } catch (error) {
        releaseCustomization();
        throw error;
      }
    };

    try {
      if (
        [
          "client.profile.save",
          "client.profile.create",
          "client.profile.copy",
          "client.profile.import",
          "client.profile.delete",
        ].includes(call.method) &&
        savedSequence > Number.MAX_SAFE_INTEGER - (call.method === "client.profile.delete" ? 2 : 1)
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
          if (call.method === "client.profile.save") {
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
            modelSelection.forget(profileId);
            await persistedProfileChanged();
            skillSettingsGeneration++;
          } else if (call.method === "client.profile.discard") {
            profileCatalog.discardDraft(connectionId, profileId);
            modelSelection.forget(profileId);
            status = "discarded";
            skillSettingsGeneration++;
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
                    profiles: profileCatalog.listProfiles().map(profileSummary),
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
          profileCatalog.getEditorState(connectionId, params["profileId"])?.sidebar.status ===
            "invalid"
        )
          return response(
            call,
            resolvedView(
              profileCatalog,
              connectionId,
              params["profileId"],
              providers,
              selectionToken,
            ),
          );
      }
      switch (call.method) {
        case "client.runtime.quitState": {
          if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
          return response(call, {
            active:
              activeTurns.size > 0 ||
              [...queue.values()].some((entry) => entry.receipt.state === "queued"),
            choice: quitSettings.read(),
            // Minutes a run waiting on an approval outlives the client (0: for ever); null when none waits.
            approvalWaitMinutes: [...activeTurns.values()].some(
              (turn) => pendingApprovalIds(turn).length > 0,
            )
              ? Math.ceil(approvalWindowMs / 60_000)
              : null,
          });
        }
        case "client.runtime.quitChoice.set": {
          const params = objectParams(call.params, ["choice"]);
          const choice = params?.["choice"];
          if (choice !== null && choice !== "continue" && choice !== "stop")
            return rpcError(call, -32602, "invalid quit choice");
          quitSettings.write(choice);
          return response(call, { choice });
        }
        case "client.worktrees.leftovers": {
          if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
          await leftoversSwept;
          return response(call, {
            leftovers: [...worktreeLeftovers.values()].map(({ id, branch, files, stat }) => ({
              id,
              branch,
              files,
              stat,
            })),
          });
        }
        case "client.worktrees.settle": {
          const params = objectParams(call.params, ["id", "action"]);
          const leftover =
            typeof params?.["id"] === "string" ? worktreeLeftovers.get(params["id"]) : undefined;
          const action = params?.["action"];
          if (!leftover || (action !== "apply" && action !== "discard"))
            return rpcError(call, -32602, "unknown leftover worktree or action");
          const tree = { ...leftover, root: leftover.path };
          try {
            if (action === "apply") await childWorktrees.apply(tree, leftover.base);
            await childWorktrees.remove(tree);
          } catch (error) {
            if (error instanceof WorktreeError) return rpcError(call, -32009, error.message);
            throw error;
          }
          worktreeLeftovers.delete(leftover.id);
          return response(call, { status: action === "apply" ? "applied" : "discarded" });
        }
        case "client.runtime.retire": {
          if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
          const busy =
            activeTurns.size > 0 ||
            [...queue.values()].some((entry) => entry.receipt.state === "queued")
              ? "a run is active or queued"
              : controllingUsers.size > 1
                ? "another client is attached to this runtime"
                : undefined;
          if (busy !== undefined) return response(call, { status: "busy", reason: busy });
          retiring = true;
          return response(call, { status: "retiring" });
        }
        case "client.runtime.quit": {
          const params = objectParams(call.params, ["behavior"]);
          const behavior = params?.["behavior"];
          if (behavior !== "continue" && behavior !== "stop")
            return rpcError(call, -32602, "invalid quit behavior");
          clearDetachTimer();
          detachSettings.behavior = behavior;
          if (behavior === "stop") await stopAllWork();
          return response(call, { status: behavior === "stop" ? "stopped" : "continuing" });
        }
        case "client.network.destinations.list": {
          if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
          return response(call, { destinations: networkDestinations.listFromUser() });
        }
        case "client.network.destinations.set": {
          const params = objectParams(call.params, ["destination"]);
          if (!params || !isRecord(params["destination"]))
            return rpcError(call, -32602, "invalid destination");
          try {
            networkDestinations.setFromUser(
              params["destination"] as unknown as Parameters<
                PrivateNetworkDestinations["setFromUser"]
              >[0],
            );
            return response(call, { destinations: networkDestinations.listFromUser() });
          } catch {
            return rpcError(call, -32602, "invalid destination");
          }
        }
        case "client.network.credential.set":
        case "client.network.credential.status":
        case "client.network.credential.clear": {
          const set = call.method === "client.network.credential.set";
          const params = objectParams(
            call.params,
            set ? ["reference", "value", "scheme"] : ["reference"],
          );
          if (
            !params ||
            !identifier(params["reference"]) ||
            (set &&
              (typeof params["value"] !== "string" ||
                !/^[\x21-\x7e]{1,8192}$/u.test(params["value"]) ||
                !(NETWORK_SECRET_SCHEMES as readonly unknown[]).includes(params["scheme"]) ||
                (params["scheme"] === "basic" && !/^[^:]+:./u.test(params["value"]))))
          )
            return rpcError(call, -32602, "invalid network credential");
          if (set)
            networkSecrets.set(
              params["reference"],
              params["value"] as string,
              params["scheme"] as NetworkSecretScheme,
            );
          else if (call.method === "client.network.credential.clear")
            networkSecrets.clear(params["reference"]);
          return response(call, { stored: networkSecrets.has(params["reference"]) });
        }
        case "client.plugin.secret.set":
        case "client.plugin.secret.status":
        case "client.plugin.secret.clear": {
          const set = call.method === "client.plugin.secret.set";
          const params = objectParams(
            call.params,
            set
              ? ["origin", "packageId", "secretId", "name", "value"]
              : ["origin", "packageId", "secretId", "name"],
          );
          const setting =
            params && identifier(params["origin"]) && identifier(params["packageId"])
              ? managedPlugins?.declaredSecret(
                  params["origin"],
                  params["packageId"],
                  String(params["secretId"]),
                )
              : undefined;
          if (
            !params ||
            !setting ||
            typeof params["name"] !== "string" ||
            !PLUGIN_SECRET_NAME.test(params["name"]) ||
            (!setting.keyed && params["name"] !== "") ||
            (set &&
              (typeof params["value"] !== "string" || !PLUGIN_SECRET_VALUE.test(params["value"])))
          )
            return rpcError(call, -32602, "invalid plugin secret");
          const key = {
            origin: params["origin"] as string,
            packageId: params["packageId"] as string,
            secretId: setting.id,
            name: params["name"],
          };
          if (set) pluginSecrets.set(key, params["value"] as string);
          else if (call.method === "client.plugin.secret.clear") pluginSecrets.clear(key);
          // The values are never read back: only which names have one.
          return response(call, {
            names: pluginSecrets.names(key.origin, key.packageId, key.secretId),
          });
        }
        case "client.network.destinations.remove": {
          const params = objectParams(call.params, ["id"]);
          if (!params || !identifier(params["id"]))
            return rpcError(call, -32602, "invalid destination");
          networkDestinations.removeFromUser(params["id"]);
          return response(call, { destinations: networkDestinations.listFromUser() });
        }
        case "client.plugins.list": {
          if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
          return response(call, installedForProfile());
        }
        case "client.plugins.update.settle": {
          const params = objectParams(call.params, ["origin", "packageId", "mode"]);
          if (
            !params ||
            !identifier(params["origin"]) ||
            !identifier(params["packageId"]) ||
            (params["mode"] !== "drain" && params["mode"] !== "cancel")
          )
            return rpcError(call, -32602, "invalid plugin update mode");
          if (!options.pluginManagement) return rpcError(call, -32601, "plugin update unavailable");
          await options.pluginManagement.settleUpdate(
            params["origin"],
            params["packageId"],
            params["mode"],
            connectionId,
            session.profile.id,
          );
          return response(call, installedForProfile());
        }
        case "client.plugins.review": {
          const params = objectParams(call.params, ["artifactPath", "sha256"]);
          if (
            !params ||
            typeof params["artifactPath"] !== "string" ||
            typeof params["sha256"] !== "string"
          )
            return rpcError(call, -32602, "local artifact and digest required");
          if (!options.pluginManagement)
            return rpcError(call, -32601, "plugin activation unavailable");
          try {
            return response(
              call,
              await options.pluginManagement.review(
                connectionId,
                params["artifactPath"],
                params["sha256"],
                session.profile.id,
              ),
            );
          } catch (error) {
            // The review's own refusals (a bad manifest, a digest mismatch) are what the person must see to fix the archive; a system error (it has a code) stays generic.
            if (error instanceof Error && !("code" in error))
              return rpcError(call, -32010, `review refused: ${error.message}`);
            throw error;
          }
        }
        case "client.plugins.approve": {
          const params = objectParams(call.params, ["reviewId"]);
          if (!params || !identifier(params["reviewId"]))
            return rpcError(call, -32602, "review required");
          if (!options.pluginManagement)
            return rpcError(call, -32601, "plugin activation unavailable");
          try {
            await options.pluginManagement.approve(
              connectionId,
              params["reviewId"],
              session.profile.id,
            );
          } catch (error) {
            if (error instanceof PluginApprovalRestorationError)
              return rpcError(call, -32006, error.message);
            throw error;
          }
          portable?.changed();
          return response(call, installedForProfile());
        }
        case "client.plugins.restart": {
          const params = objectParams(call.params, ["origin", "packageId"]);
          if (!params || !identifier(params["origin"]) || !identifier(params["packageId"]))
            return rpcError(call, -32602, "invalid plugin restart");
          if (!options.pluginManagement || !managedPlugins)
            return rpcError(call, -32601, "plugin activation unavailable");
          if (
            !options.pluginManagement
              .list()
              .packages.some(
                ({ binding }) =>
                  binding.manifest.identity.origin === params["origin"] &&
                  binding.manifest.identity.id === params["packageId"],
              )
          )
            return rpcError(call, -32602, "package not installed");
          await managedPlugins.restart(params["origin"], params["packageId"]);
          portable?.changed();
          return response(call, installedForProfile());
        }
        case "client.plugins.enabled.set": {
          const params = objectParams(call.params, ["origin", "packageId", "scope", "enabled"]);
          if (
            !params ||
            !identifier(params["origin"]) ||
            !identifier(params["packageId"]) ||
            (params["scope"] !== "profile" &&
              params["scope"] !== "global" &&
              params["scope"] !== "project") ||
            (params["enabled"] !== null && typeof params["enabled"] !== "boolean")
          )
            return rpcError(call, -32602, "invalid plugin enablement");
          if (!options.pluginManagement)
            return rpcError(call, -32601, "plugin activation unavailable");
          const profileId = session.profile.id;
          if (params["scope"] === "profile") {
            if (
              !options.pluginManagement
                .list()
                .packages.some(
                  ({ binding }) =>
                    binding.manifest.identity.origin === params["origin"] &&
                    binding.manifest.identity.id === params["packageId"],
                )
            )
              return rpcError(call, -32602, "package not installed");
            setProfilePackage(profileId, params["origin"], params["packageId"], params["enabled"]);
            await persistedProfileChanged();
            portable?.changed();
            return response(call, installedForProfile());
          }
          await options.pluginManagement.setEnabled(
            params["origin"],
            params["packageId"],
            params["scope"],
            params["enabled"],
          );
          if (params["enabled"] === true) {
            setProfilePackage(profileId, params["origin"], params["packageId"], true);
            await persistedProfileChanged();
          }
          portable?.changed();
          return response(call, installedForProfile());
        }
        case "client.plugins.remove": {
          const params = objectParamsWithOptional(
            call.params,
            ["origin", "packageId", "mode"],
            ["uninstall", "purge"],
          );
          if (
            !params ||
            !identifier(params["origin"]) ||
            !identifier(params["packageId"]) ||
            (params["mode"] !== "drain" && params["mode"] !== "cancel") ||
            (params["uninstall"] !== undefined && typeof params["uninstall"] !== "boolean") ||
            (params["purge"] !== undefined && typeof params["purge"] !== "boolean") ||
            (params["purge"] === true && params["uninstall"] === false)
          )
            return rpcError(call, -32602, "invalid plugin removal");
          if (!options.pluginManagement)
            return rpcError(call, -32601, "plugin removal unavailable");
          const result = await options.pluginManagement.remove(
            params["origin"],
            params["packageId"],
            params["mode"],
            params["uninstall"] !== false,
            params["purge"] === true,
          );
          portable?.changed();
          return response(call, result);
        }
        case "client.session.unsubscribe": {
          const params = objectParams(call.params, ["subscriptionId"]);
          if (!params || !identifier(params["subscriptionId"]))
            return rpcError(call, -32602, "invalid subscription");
          return response(
            call,
            portable?.unsubscribeConnection(connectionId, params["subscriptionId"]) ?? {
              status: "already-unsubscribed",
            },
          );
        }
        case "client.contributions.snapshot":
        case "client.session.subscribe":
        case "client.view.action": {
          const route = options.pluginRoute;
          if (!route?.contributions || !portable)
            return rpcError(call, -32601, "contributions unavailable");
          const request = parsePublicRequest(frame, undefined, {
            protocol: { major: 1, minor: 1 },
            features: ["plugin.contributions.v1"],
            contributionMode: route.contributions.mode,
          });
          if (
            request.method !== "client.contributions.snapshot" &&
            request.method !== "client.session.subscribe" &&
            request.method !== "client.view.action"
          )
            return rpcError(call, -32602, "invalid portable request");
          const attachmentId = request.params.attachmentId;
          if (!route.authenticateAttachment(connectionId, attachmentId, session.identity))
            return rpcError(call, -32001, "attachment is not authorized");
          portable.attach(
            connectionId,
            attachmentId,
            session.identity,
            session.profile.id,
            (outgoing) => savedNoticeChannels.get(connectionId)?.(outgoing) ?? false,
          );
          if (request.method === "client.contributions.snapshot")
            return response(
              call,
              portable.snapshot(
                connectionId,
                attachmentId,
                request.params.richKinds,
                request.params.page,
              ),
            );
          if (request.method === "client.session.subscribe") {
            if (!sameHistoryIdentity(session.identity, request.params.identity))
              return rpcError(call, -32001, "session changed");
            return response(call, portable.subscribe(connectionId, attachmentId));
          }
          return response(call, await portable.action(connectionId, request.params));
        }
        case "client.command.invoke": {
          const params = objectParamsWithOptional(
            call.params,
            [
              "attachmentId",
              "command",
              "submissionId",
              "profileId",
              "expectedConfigRevision",
              "arguments",
            ],
            ["interactive"],
          );
          const route = options.pluginRoute;
          if (
            !route ||
            !params ||
            (params["interactive"] !== undefined && params["interactive"] !== true) ||
            !identifier(params["attachmentId"]) ||
            !identifier(params["submissionId"]) ||
            !identifier(params["profileId"]) ||
            !identifier(params["expectedConfigRevision"]) ||
            !isRecord(params["command"]) ||
            !exactKeys(params["command"], ["registrationId", "expectedRevision"]) ||
            !identifier(params["command"]["registrationId"]) ||
            !identifier(params["command"]["expectedRevision"])
          )
            return rpcError(call, -32602, "invalid command admission");
          if (!route.authenticateAttachment(connectionId, params["attachmentId"], session.identity))
            return rpcError(call, -32001, "attachment is not authorized");
          const captured = admitPluginConfig(connectionId, params["profileId"]);
          if (captured.status !== "admitted" || session.profile.id !== params["profileId"])
            return rpcError(call, -32008, "profile changed");
          const commandSkillSettings = skillSettingsStore.read();
          const commandApprovalSettings = commandApprovalOptionsFor(session.profile.id);
          const configRevision = `sha256:${digest(
            JSON.stringify([
              params["profileId"],
              captured.snapshot.revisions,
              captured.snapshot.profile.sections,
              commandSkillSettings.revision,
              workspaceIdentity,
            ]),
          )}`;
          if (params["expectedConfigRevision"] !== configRevision)
            return rpcError(call, -32008, "configuration changed");
          const commandSession = session;
          const commandSelection = trustedSelection(commandSession, connectionId);
          const dispatched = route.dispatcher.invoke(
            params["command"] as unknown as ContributionReference,
            params["arguments"] as PluginHostJson,
            {
              identity: session.identity,
              clientId: clientInstances.get(connectionId) ?? connectionId,
              submissionId: params["submissionId"],
              profileId: params["profileId"],
              configRevision,
              admittedConfig: controlValue(captured.snapshot) as PluginHostJson,
              permissionCeiling: route.permissions(captured.snapshot.profile),
            },
            async (text, signal, instance, scope, role) => {
              if (
                signal.aborted ||
                session !== commandSession ||
                issueClientSelectionToken(trustedSelection(session, connectionId)) !==
                  issueClientSelectionToken(commandSelection)
              )
                throw new Error("Package submission is no longer current");
              const submissionId = randomUUID();
              let settled!: () => void;
              const completed = new Promise<void>((finish) => {
                settled = finish;
              });
              packageSubmissions.set(submissionId, {
                ...(role === undefined ? {} : { role }),
                settle: settled,
                owner: {
                  operationId: scope.operationId,
                  execution: {
                    profileId: scope.profileId,
                    runId: scope.runId,
                    generation: scope.generation,
                    configRevision: scope.configRevision,
                  },
                },
              });
              const cancel = () => {
                void (async () => {
                  const active = activeTurns.get(submissionId);
                  if (active) {
                    await stopActiveTurn(active);
                    return;
                  }
                  const entry = [...queue.values()].find(
                    ({ receipt }) => receipt.scope.submissionId === submissionId,
                  );
                  if (entry) {
                    await dispatchCore(
                      encodeRpcRequest("client.queue.remove", randomUUID(), {
                        scope: controlValue(entry.receipt.scope),
                        expectedVersion: entry.receipt.version,
                      }),
                      "user",
                      sendFrame,
                      connectionId,
                    );
                  }
                  settled();
                })().catch(settled);
              };
              try {
                const submitted = await dispatchCore(
                  encodeRpcRequest("client.session.submit", submissionId, {
                    sequenceId: submissionId,
                    selectionRevision: issueClientSelectionToken(
                      trustedSelection(session, connectionId),
                    ),
                    payload: {
                      text: `[Package ${instance.package.origin}/${instance.package.id}]\n${text}`,
                      admission: "read-only",
                    },
                  }),
                  "user",
                  sendFrame,
                  connectionId,
                );
                const result = submitted && parseRpcEnvelope(submitted);
                if (!result || result.kind !== "response" || "error" in result)
                  throw new Error("Package model submission was refused");
                signal.addEventListener("abort", cancel, { once: true });
                if (signal.aborted) cancel();
                await completed;
                if (
                  signal.aborted ||
                  views.readSessionView(
                    commandSession.identity,
                    commandSelection.clientId,
                    submissionId,
                  )?.status !== "completed"
                )
                  throw new Error("Package model submission did not complete");
                const saved = await journal.conversation.readLatestAssistantText({
                  identity: commandSession.identity,
                  clientId: commandSelection.clientId,
                  submissionId,
                  profileId: instance.profileId,
                });
                if (!saved) throw new Error("Package model submission produced no assistant text");
                return saved;
              } finally {
                signal.removeEventListener("abort", cancel);
                packageSubmissions.delete(submissionId);
              }
            },
            async (request, signal, instance, contributionId) => {
              const selection = commandSelection;
              if (signal.aborted || selection.execution.profileId !== instance.profileId)
                return { value: null, completed: false, retirement: "quiescent" };
              const handoff = "tool" in request ? request : undefined;
              const roleId = handoff ? "" : (request as { roleId: string }).roleId;
              const task = handoff
                ? `[Package ${instance.package.origin}/${instance.package.id}; ${handoff.tool}]\n${JSON.stringify(handoff.input)}`.slice(
                    0,
                    16384,
                  )
                : (request as { task: string }).task;
              const roles = resolveChildWork(
                captured.snapshot.profile.sections.pluginConfiguration.values["hostChildWork"],
              ).roles;
              const role = handoff
                ? { revision: "" }
                : roles.find(
                    (candidate) =>
                      candidate.roleId === roleId &&
                      candidate.origin === instance.package.origin &&
                      candidate.packageId === instance.package.id &&
                      candidate.contributionId === contributionId,
                  );
              if (!role) return { value: null, completed: false, retirement: "quiescent" };
              const submissionId = randomUUID();
              let settle!: () => void;
              const completed = new Promise<void>((finish) => {
                settle = finish;
              });
              packageDelegations.set(submissionId, {
                roleId,
                roleRevision: role.revision,
                session: commandSession,
                selection,
                captured: { profile: captured.snapshot, skillSettings: commandSkillSettings },
                approvalSettings: commandApprovalSettings,
                // A handed-off run lives by its own Stop, not by the command's effect ending.
                signal: handoff ? new AbortController().signal : signal,
                task,
                ...(handoff ? { handoff: { tool: handoff.tool, input: handoff.input } } : {}),
                retirement: "quiescent",
                settle,
                caller: {
                  origin: instance.package.origin,
                  packageId: instance.package.id,
                  contributionId,
                },
              });
              const cancel = () => {
                void (async () => {
                  const active = activeTurns.get(submissionId);
                  if (active) {
                    await stopActiveTurn(active);
                    return;
                  }
                  const entry = [...queue.values()].find(
                    ({ receipt }) => receipt.scope.submissionId === submissionId,
                  );
                  if (entry) {
                    const removed = await dispatchCore(
                      encodeRpcRequest("client.queue.remove", randomUUID(), {
                        scope: controlValue(entry.receipt.scope),
                        expectedVersion: entry.receipt.version,
                      }),
                      "user",
                      sendFrame,
                      connectionId,
                    );
                    const result = removed && parseRpcEnvelope(removed);
                    if (result && result.kind === "response" && !("error" in result)) settle();
                  }
                })().catch(settle);
              };
              let detached = false;
              try {
                const submitted = await dispatchCore(
                  encodeRpcRequest("client.session.submit", submissionId, {
                    sequenceId: submissionId,
                    selectionRevision: issueClientSelectionToken(selection),
                    payload: {
                      text: handoff
                        ? task
                        : `[Package ${instance.package.origin}/${instance.package.id}; delegate ${roleId}]\n${task}`,
                    },
                  }),
                  "user",
                  sendFrame,
                  connectionId,
                );
                const result = submitted && parseRpcEnvelope(submitted);
                if (!result || result.kind !== "response" || "error" in result)
                  throw new Error("Delegation admission was refused");
                if (handoff) {
                  // The run outlives the command: Stop on the run, not the command ending, cancels it.
                  detached = true;
                  void completed.finally(() => packageDelegations.delete(submissionId));
                  return { value: { status: "started" }, completed: true, retirement: "quiescent" };
                }
                signal.addEventListener("abort", cancel, { once: true });
                if (signal.aborted) cancel();
                await completed;
                const view = views.readSessionView(
                  commandSession.identity,
                  selection.clientId,
                  submissionId,
                );
                return {
                  value: { text: view?.text ?? "" },
                  completed: !signal.aborted && view?.status === "completed",
                  retirement: packageDelegations.get(submissionId)?.retirement ?? "unknown",
                };
              } catch {
                return {
                  value: null,
                  completed: false,
                  retirement: packageDelegations.get(submissionId)?.retirement ?? "unknown",
                };
              } finally {
                signal.removeEventListener("abort", cancel);
                if (!detached) packageDelegations.delete(submissionId);
              }
            },
          );
          const outcome = (fields: Record<string, unknown>): void => {
            try {
              notify(sendFrame, "runtime.command.outcome", {
                operationId: dispatched.operationId,
                invocationId: dispatched.invocationId,
                ...fields,
              });
            } catch {
              // The caller left or the answer cannot be encoded: the command's effects stand.
            }
          };
          const completion = dispatched.completed.then(
            (result) => {
              if (result.status === "completed") {
                // The host never arms from this answer: a request goes to the person as a prompt.
                void askContinuationConsent({
                  scope: {
                    identity: commandSession.identity,
                    clientId: clientInstances.get(connectionId) ?? connectionId,
                    submissionId: params["submissionId"] as string,
                  },
                  profileId: params["profileId"] as string,
                  from: dispatched.package,
                  answer: result.output,
                  interactive:
                    params["interactive"] === true && !connectionId.startsWith("runtime-wake-"),
                  holdsCapability:
                    route.holds?.(
                      params["profileId"] as string,
                      dispatched.package,
                      "run.continue",
                    ) ?? false,
                  asks: runTools.asks,
                  prompts: consentPrompts,
                  sink: (event) => {
                    try {
                      appendEvent(commandSession, event, sendFrame);
                    } catch {
                      // The prompt also reaches a client that attaches later, through the snapshot.
                    }
                  },
                  note: (text) =>
                    noteAllowance(commandSession.identity, params["profileId"] as string, text),
                });
              }
              const output =
                result.output === undefined ? undefined : JSON.stringify(result.output);
              outcome({
                status: result.status,
                ...(result.reason === undefined ? {} : { reason: result.reason.slice(0, 512) }),
                // The package's own answer, when small enough to be worth carrying.
                ...(output === undefined || output.length > 4096 ? {} : { output }),
              });
              return undefined;
            },
            (error: unknown) =>
              outcome({
                status: "failed",
                reason: (error instanceof Error ? error.message : String(error)).slice(0, 512),
              }),
          );
          activeDispatches.add(completion);
          void completion.finally(() => {
            activeDispatches.delete(completion);
            updateIdle();
          });
          return response(call, {
            operationId: dispatched.operationId,
            invocationId: dispatched.invocationId,
            status: dispatched.status,
          });
        }
        case "client.queue.snapshot": {
          if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
          return response(call, queueSnapshot());
        }
        case "client.subscription.state": {
          if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
          return response(call, { pauses: accounts.pause.pauses() });
        }
        case "client.child.entries": {
          const childRunId = objectParams(call.params, ["childRunId"])?.["childRunId"];
          if (typeof childRunId !== "string") return rpcError(call, -32602, "invalid parameters");
          const entries = await childEntries(childRunId);
          return entries === undefined
            ? rpcError(call, -32008, "that subagent is unknown")
            : response(call, { entries });
        }
        case "client.child.stop": {
          const childRunId = objectParams(call.params, ["childRunId"])?.["childRunId"];
          if (typeof childRunId !== "string") return rpcError(call, -32602, "invalid parameters");
          return childWork.stopChild(childRunId)
            ? response(call, { status: "ok" })
            : rpcError(call, -32008, "that subagent is not running");
        }
        case "client.subscription.resume":
        case "client.subscription.cancel": {
          const params = objectParams(call.params, ["key"]);
          const key = params?.["key"];
          if (typeof key !== "string") return rpcError(call, -32602, "invalid parameters");
          const done =
            call.method === "client.subscription.resume"
              ? accounts.pause.resume(key)
              : accounts.pause.cancel(key);
          return done
            ? response(call, { status: "ok" })
            : rpcError(call, -32008, "that subscription is no longer paused");
        }
        case "client.runtime.policy.set": {
          const params = objectParamsWithOptional(
            call.params,
            ["resumeJitterSeconds", "redaction"],
            [
              "childFallbacks",
              "unstatedBackoffSeconds",
              "editFormats",
              "ask",
              "approvals",
              "pluginToolDeadlines",
              "childParallel",
            ],
          );
          const backoff = params?.["unstatedBackoffSeconds"];
          const rules = params?.["redaction"];
          const seconds = params?.["resumeJitterSeconds"];
          let fallbacks: HostChildWork["fallbacks"];
          try {
            fallbacks = resolveFallbacks(params?.["childFallbacks"]);
          } catch {
            return rpcError(call, -32602, "invalid child fallbacks");
          }
          let formats: EditFormatPolicy | undefined;
          try {
            formats = parseEditFormatPolicy(params?.["editFormats"]);
          } catch {
            return rpcError(call, -32602, "invalid edit formats");
          }
          const ask = params?.["ask"];
          if (
            ask !== undefined &&
            (!isRecord(ask) ||
              !exactKeys(ask, ["enabled", "timeoutSeconds", "unattendedMinutes"]) ||
              typeof ask["enabled"] !== "boolean" ||
              typeof ask["timeoutSeconds"] !== "number" ||
              !Number.isInteger(ask["timeoutSeconds"]) ||
              ask["timeoutSeconds"] < 0 ||
              ask["timeoutSeconds"] > 3600 ||
              typeof ask["unattendedMinutes"] !== "number" ||
              !Number.isInteger(ask["unattendedMinutes"]) ||
              ask["unattendedMinutes"] < 0 ||
              ask["unattendedMinutes"] > 1440)
          )
            return rpcError(call, -32602, "invalid ask settings");
          const approvals = params?.["approvals"];
          if (
            approvals !== undefined &&
            (!isRecord(approvals) ||
              !exactKeys(approvals, ["unattendedMinutes"]) ||
              typeof approvals["unattendedMinutes"] !== "number" ||
              !Number.isInteger(approvals["unattendedMinutes"]) ||
              approvals["unattendedMinutes"] < 0 ||
              approvals["unattendedMinutes"] > 1440)
          )
            return rpcError(call, -32602, "invalid approval settings");
          const parallel = params?.["childParallel"];
          if (
            parallel !== undefined &&
            (typeof parallel !== "number" ||
              !Number.isInteger(parallel) ||
              parallel < 1 ||
              parallel > 16)
          )
            return rpcError(call, -32602, "invalid child parallelism");
          const rawDeadlines = params?.["pluginToolDeadlines"];
          const deadlines =
            rawDeadlines === undefined ? undefined : parseToolDeadlinePolicy(rawDeadlines);
          if (rawDeadlines !== undefined && deadlines === undefined)
            return rpcError(call, -32602, "invalid plugin tool deadlines");
          if (
            !isRecord(rules) ||
            !exactKeys(rules, ["transcript", "log", "patterns", "secretFiles"]) ||
            typeof rules["transcript"] !== "boolean" ||
            typeof rules["log"] !== "boolean" ||
            !Array.isArray(rules["patterns"]) ||
            rules["patterns"].length > 32 ||
            !rules["patterns"].every((pattern) => typeof pattern === "string") ||
            !Array.isArray(rules["secretFiles"]) ||
            rules["secretFiles"].length > 32 ||
            !rules["secretFiles"].every((glob) => typeof glob === "string") ||
            typeof seconds !== "number" ||
            !Number.isInteger(seconds) ||
            seconds < 0 ||
            seconds > 600
          )
            return rpcError(call, -32602, "invalid parameters");
          try {
            if (backoff !== undefined) accounts.pause.setUnstatedBackoff(backoff as number[]);
          } catch {
            return rpcError(call, -32602, "invalid backoff schedule");
          }
          accounts.pause.setJitter(seconds * 1000);
          childFallbacks = fallbacks;
          childParallel = parallel;
          editFormats = formats;
          if (deadlines)
            (managedPlugins?.dispatcher ?? options.pluginRoute?.dispatcher)?.setToolDeadlines(
              deadlines,
            );
          if (isRecord(approvals)) {
            approvalWindowMs = (approvals["unattendedMinutes"] as number) * 60_000;
            updateIdle();
          }
          if (isRecord(ask))
            runTools.asks.configure({
              enabled: ask["enabled"] as boolean,
              timeoutSeconds: ask["timeoutSeconds"] as number,
              unattendedMinutes: ask["unattendedMinutes"] as number,
            });
          redactor.configure({
            surfaces: { transcript: rules["transcript"], log: rules["log"] },
            patterns: rules["patterns"] as string[],
            secretFiles: rules["secretFiles"] as string[],
          });
          return response(call, { invalidPatterns: redactor.invalidPatterns });
        }
        case "client.queue.read": {
          const params = objectParams(call.params, ["scope"]);
          const target = params?.["scope"];
          if (
            !isRecord(target) ||
            !exactKeys(target, ["identity", "clientId", "submissionId"]) ||
            !isRecord(target["identity"]) ||
            !exactKeys(target["identity"], ["runtimeId", "historyId", "sessionId"]) ||
            !Object.values(target["identity"]).every(identifier) ||
            !identifier(target["clientId"]) ||
            !identifier(target["submissionId"])
          )
            return rpcError(call, -32602, "invalid queue target");
          const scope: JournalScope = {
            identity: {
              runtimeId: target["identity"]["runtimeId"] as string,
              historyId: target["identity"]["historyId"] as string,
              sessionId: target["identity"]["sessionId"] as string,
            },
            clientId: target["clientId"],
            submissionId: target["submissionId"],
          };
          const local = sessionIdentity(stateDirectory, scope.identity.sessionId);
          if (
            scope.identity.runtimeId !== local.runtimeId ||
            scope.identity.historyId !== local.historyId
          )
            return rpcError(call, -32001, "queue target unavailable");
          const receipt = await journal.readQueue(scope);
          return response(call, receipt ? queueRow(receipt) : null);
        }
        case "client.queue.follow": {
          const params = objectParams(call.params, ["epoch", "cursor"]);
          if (
            !params ||
            typeof params["cursor"] !== "string" ||
            !/^(0|[1-9]\d*)$/u.test(params["cursor"])
          )
            return rpcError(call, -32602, "invalid queue cursor");
          const cursor = BigInt(params["cursor"]);
          const oldest = queueReplay[0];
          if (
            params["epoch"] !== queueEpoch ||
            cursor > queueCursor ||
            (oldest && cursor < BigInt(oldest.cursor) - 1n)
          ) {
            queueFollowers.delete(connectionId);
            return response(call, { status: "resync-required", snapshot: queueSnapshot() });
          }
          const channel = savedNoticeChannels.get(connectionId);
          if (!channel) return rpcError(call, -32004, "notice channel unavailable");
          for (const entry of queueReplay) {
            if (BigInt(entry.cursor) > cursor && !channel(entry.frame))
              return rpcError(call, -32004, "notice channel unavailable");
          }
          queueFollowers.add(connectionId);
          return response(call, {
            status: "following",
            epoch: queueEpoch,
            cursor: queueCursor.toString(),
          });
        }
        case "client.queue.policy.set": {
          const params = objectParams(call.params, ["mode", "controller"]);
          if (
            !params ||
            (params["mode"] !== "fifo" && params["mode"] !== "single-controller") ||
            (params["mode"] === "fifo"
              ? params["controller"] !== null
              : !identifier(params["controller"]))
          )
            return rpcError(call, -32602, "invalid queue policy");
          const mode = params["mode"];
          const controller = params["controller"];
          return serializeQueue(async () => {
            queueMode = mode;
            queueController = typeof controller === "string" ? controller : null;
            publishQueue();
            return response(call, queueSnapshot());
          });
        }
        case "client.queue.continue": {
          const params = objectParamsWithOptional(call.params, [], ["identity"]);
          if (!params) return rpcError(call, -32602, "invalid parameters");
          const target = params["identity"];
          if (target !== undefined && !isHistoryIdentity(target))
            return rpcError(call, -32602, "invalid session identity");
          const held = (identity: EventHistoryIdentity) =>
            target === undefined || pauseKey(identity) === pauseKey(target);
          return serializeQueue(async () => {
            if (
              [...activeTurns.values()].some(
                (active) => held(active.identity) && active.controller.signal.aborted,
              )
            )
              return rpcError(call, -32006, "stop has not been confirmed");
            for (const [key, pause] of queuePauses)
              if (held(pause.identity)) queuePauses.delete(key);
            publishQueue();
            promoteQueue();
            return response(call, queueSnapshot());
          });
        }
        case "client.queue.remove":
        case "client.queue.resume": {
          const params = objectParams(call.params, ["scope", "expectedVersion"]);
          const target = params?.["scope"];
          if (
            !params ||
            !isRecord(target) ||
            !exactKeys(target, ["identity", "clientId", "submissionId"]) ||
            !isRecord(target["identity"]) ||
            !exactKeys(target["identity"], ["runtimeId", "historyId", "sessionId"]) ||
            !Object.values(target["identity"]).every(identifier) ||
            !identifier(target["clientId"]) ||
            !identifier(target["submissionId"]) ||
            !identifier(params["expectedVersion"])
          )
            return rpcError(call, -32602, "invalid queue target");
          const scope: JournalScope = {
            identity: {
              runtimeId: target["identity"]["runtimeId"] as string,
              historyId: target["identity"]["historyId"] as string,
              sessionId: target["identity"]["sessionId"] as string,
            },
            clientId: target["clientId"],
            submissionId: target["submissionId"],
          };
          const resume = call.method === "client.queue.resume";
          return serializeQueue(async () => {
            const entry = [...queue.values()].find(
              ({ receipt }) =>
                sameHistoryIdentity(receipt.scope.identity, scope.identity) &&
                receipt.scope.clientId === scope.clientId &&
                receipt.scope.submissionId === scope.submissionId,
            );
            if (
              !entry ||
              entry.receipt.version !== params["expectedVersion"] ||
              (resume
                ? entry.receipt.state !== "suspended"
                : entry.receipt.state !== "queued" && entry.receipt.state !== "suspended")
            )
              return rpcError(call, -32007, "queue target changed");
            let current = sessions.get(entry.receipt.enqueue.profileId);
            if (resume) {
              const available = profileCatalog.loadProfile(entry.receipt.enqueue.profileId);
              const frozenProfile = entry.receipt.enqueue.frozenSelection?.profile.profile;
              if (
                available?.status !== "available" ||
                !frozenProfile ||
                entry.receipt.enqueue.references["providerBinding"] !==
                  providerBindingIdentity(providerBindingFor(frozenProfile, providers)) ||
                selectMcpTools ||
                entry.receipt.enqueue.references["commandApproval"] !==
                  digest(JSON.stringify(commandApprovalOptionsFor(entry.receipt.enqueue.profileId)))
              )
                return rpcError(call, -32004, "frozen selection bindings unavailable");
              const admitted = await runtime.rehydrate(scope);
              if (admitted.status !== "admitted")
                return rpcError(call, -32004, "frozen selection could not be revalidated");
              current ??= initialSession(
                stateDirectory,
                available.definition,
                providers.length > 0,
              );
              rememberSession(current.profile.id, current);
              if (
                !current.projection.submissions.some(
                  (submission) =>
                    submission.clientId === scope.clientId &&
                    submission.submissionId === scope.submissionId,
                )
              ) {
                appendEvent(
                  current,
                  {
                    kind: "submission.accepted",
                    clientId: scope.clientId,
                    submissionId: scope.submissionId,
                    disposition: "queued",
                    execution: executionOf(admitted),
                  },
                  fanout,
                );
                appendEvent(
                  current,
                  {
                    kind: "submission.suspended",
                    clientId: scope.clientId,
                    submissionId: scope.submissionId,
                  },
                  fanout,
                );
              }
              const retained = current;
              const approvalSettings = commandApprovalOptionsFor(current.profile.id);
              let preparedPlugins: ReturnType<typeof prepareQueuedPlugins>;
              let restoredMcp: readonly SelectedMcpTool[];
              try {
                restoredMcp = mcpConnections.select(
                  admitted.execution,
                  entry.receipt.enqueue.references,
                );
                preparedPlugins = prepareQueuedPlugins(admitted, retained);
              } catch {
                admitted.admission.generationLease?.release();
                return rpcError(call, -32004, "frozen contribution bindings are unavailable");
              }
              entry.releaseCustomization = preparedPlugins.release;
              entry.run = () =>
                executeQueued(retained, admitted, connectionId, fanout, approvalSettings, [
                  ...restoredMcp,
                  ...preparedPlugins.tools,
                ]).finally(preparedPlugins.release);
              if (admitted.admission.generationLease)
                entry.lease = admitted.admission.generationLease;
              if (pluginLifecycleActive) pluginOwners.set(JSON.stringify(scope), admitted);
            }
            try {
              entry.receipt = await journal.transitionQueue({
                scope,
                expectedVersion: entry.receipt.version,
                state: resume ? "queued" : "removed",
                ...(resume ? { revalidated: true } : {}),
              });
            } catch (error) {
              if (resume) {
                entry.lease?.release();
                entry.releaseCustomization?.();
                delete entry.releaseCustomization;
                delete entry.lease;
                delete entry.run;
                pluginOwners.delete(JSON.stringify(scope));
              }
              throw error;
            }
            if (!resume) {
              entry.lease?.release();
              entry.releaseCustomization?.();
              delete entry.releaseCustomization;
              delete entry.lease;
              pluginOwners.delete(JSON.stringify(scope));
            }
            indexQueue(entry.receipt);
            if (
              current?.projection.submissions.some(
                (submission) =>
                  submission.clientId === scope.clientId &&
                  submission.submissionId === scope.submissionId,
              )
            )
              appendEvent(
                current,
                {
                  kind: resume ? "submission.resumed" : "submission.removed",
                  submissionId: scope.submissionId,
                  clientId: scope.clientId,
                },
                fanout,
              );
            publishQueue();
            if (resume) promoteQueue();
            return response(call, entry.receipt);
          });
        }
        case "client.runtime.open":
        case "client.profile.list": {
          if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
          await refreshRunningWindow(session);
          const outgoing = response(
            call,
            snapshotFor(
              session,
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
            trackSessionAttachment(connectionId, session.identity.sessionId, encoded);
          // A request is pushed once, to whoever was connected: a client attaching later asks again.
          if (call.method === "client.runtime.open")
            for (const pending of pendingPluginApprovals.values())
              notify(sendFrame, "runtime.plugin.approval.pending", pending.target.target);
          return outgoing;
        }
        case "client.mcp.connection.list":
        case "client.mcp.connection.connect":
        case "client.mcp.connection.disconnect":
        case "client.mcp.connection.refresh": {
          const list = call.method === "client.mcp.connection.list";
          const params = objectParamsWithOptional(
            call.params,
            list ? ["profileId"] : ["profileId", "serverId"],
            [],
          );
          if (
            !params ||
            !identifier(params["profileId"]) ||
            (!list && !identifier(params["serverId"]))
          )
            return rpcError(call, -32602, "invalid MCP connection parameters");
          const profileId = params["profileId"];
          if (profileCatalog.loadProfile(profileId)?.status !== "available")
            return rpcError(call, -32004, "profile is unavailable");
          if (!workspaceIdentityIsCurrent())
            return rpcError(call, -32004, "runtime workspace identity changed");
          if (!list) {
            if (call.method === "client.mcp.connection.connect") {
              if (closing) return rpcError(call, -32004, "runtime is closing");
              const controller = new AbortController();
              let owned = mcpConnectionRequests.get(connectionId);
              if (!owned) {
                owned = new Set();
                mcpConnectionRequests.set(connectionId, owned);
              }
              owned.add(controller);
              updateIdle();
              try {
                const target = resolveEffectiveMcpSettings(
                  mcpSettingsStore.read(),
                  workspaceIdentity,
                  profileId,
                ).servers[params["serverId"] as string]?.definition;
                if (target?.transport.kind === "remote")
                  await mcpOAuth.ensureFresh(
                    profileId,
                    target as typeof target & { transport: { kind: "remote" } },
                    controller.signal,
                  );
                await mcpConnections.connect(
                  profileId,
                  params["serverId"] as string,
                  controller.signal,
                );
              } finally {
                owned.delete(controller);
                if (owned.size === 0) mcpConnectionRequests.delete(connectionId);
                updateIdle();
              }
            } else if (call.method === "client.mcp.connection.disconnect")
              await mcpConnections.disconnect(profileId, params["serverId"] as string);
            else await mcpConnections.refreshTools(profileId, params["serverId"] as string);
          }
          return response(call, mcpConnections.status(profileId));
        }
        case "client.mcp.context.page": {
          const params = objectParamsWithOptional(
            call.params,
            ["profileId", "serverId"],
            ["cursor"],
          );
          if (
            !params ||
            !identifier(params["profileId"]) ||
            !identifier(params["serverId"]) ||
            (Object.hasOwn(params, "cursor") && typeof params["cursor"] !== "string")
          )
            return rpcError(call, -32602, "invalid MCP context page parameters");
          if (
            !workspaceIdentityIsCurrent() ||
            profileCatalog.loadProfile(params["profileId"])?.status !== "available"
          )
            return rpcError(call, -32004, "MCP context profile or workspace is unavailable");
          return response(
            call,
            controlValue(
              await mcpConnections.pageContexts(
                params["profileId"],
                params["serverId"],
                typeof params["cursor"] === "string" ? params["cursor"] : undefined,
              ),
            ),
          );
        }
        case "client.mcp.context.cancel": {
          const params = objectParams(call.params, ["operationId", "profileId"]);
          if (!params) return rpcError(call, -32602, "invalid MCP context cancellation");
          let reference: McpContextReference;
          try {
            reference = parseMcpContextReference(controlValue(params));
          } catch {
            return rpcError(call, -32602, "invalid MCP context cancellation");
          }
          const owned = mcpContextOperations.get(reference.operationId);
          const requested =
            owned?.connectionId === connectionId && owned.profileId === reference.profileId;
          if (requested) owned.controller.abort(new Error("User cancelled MCP context operation"));
          return response(call, { requested });
        }
        case "client.mcp.context.original.get": {
          const params = objectParamsWithOptional(
            call.params,
            ["operationId", "profileId"],
            ["offset"],
          );
          if (
            !params ||
            (Object.hasOwn(params, "offset") &&
              (typeof params["offset"] !== "number" ||
                !Number.isSafeInteger(params["offset"]) ||
                params["offset"] < 0))
          )
            return rpcError(call, -32602, "invalid MCP context original range");
          let reference: McpContextReference;
          try {
            reference = parseMcpContextReference(
              controlValue({
                operationId: params["operationId"],
                profileId: params["profileId"],
              }),
            );
          } catch {
            return rpcError(call, -32602, "invalid MCP context original reference");
          }
          return response(
            call,
            controlValue(
              await readMcpContextOriginal({
                runtimeId: session.identity.runtimeId,
                reference,
                offset: typeof params["offset"] === "number" ? params["offset"] : 0,
                directory: join(stateDirectory, "originals"),
                journal,
                grants: grantService.enforcement,
              }),
            ),
          );
        }
        case "client.mcp.context.invoke": {
          if (call.params === undefined)
            return rpcError(call, -32602, "invalid MCP context request");
          let request: McpContextRequest;
          try {
            request = parseMcpContextRequest(call.params);
          } catch {
            return rpcError(call, -32602, "invalid MCP context request");
          }
          if (!workspaceIdentityIsCurrent())
            return rpcError(call, -32004, "runtime workspace identity changed");
          const loaded = profileCatalog.loadProfile(request.profileId);
          if (loaded?.status !== "available")
            return rpcError(call, -32004, "profile is unavailable");
          const reference = { operationId: request.operationId, profileId: request.profileId };
          if (mcpContextOperations.has(request.operationId) || mcpContextOperations.size >= 8)
            return response(call, {
              status: "unavailable",
              reference,
              reason: "context-operation-capacity",
            });
          let selected: SelectedMcpContext;
          try {
            selected = request.reference.startsWith("command:")
              ? await mcpConnections.selectPromptCommand(
                  request.profileId,
                  request.serverId,
                  request.reference.slice(8),
                )
              : mcpConnections.selectContext(
                  request.profileId,
                  request.serverId,
                  request.reference,
                );
          } catch {
            return response(call, {
              status: "unavailable",
              reference,
              reason: "stale-source-refresh-required",
            });
          }
          const scope = mcpContextScope(session.identity.runtimeId, reference);
          const controller = new AbortController();
          const abortSource = () =>
            controller.abort(new Error("MCP context source disconnected or changed"));
          selected.signal.addEventListener("abort", abortSource, { once: true });
          if (selected.signal.aborted) abortSource();
          mcpContextOperations.set(request.operationId, {
            connectionId,
            profileId: request.profileId,
            controller,
            scope,
          });
          try {
            if (controller.signal.aborted)
              return response(call, { status: "denied", reference, reason: "source-unavailable" });
            if (await journal.readSubmission(scope))
              return response(call, {
                status: "unknown",
                reference,
                reason: "prior-operation-read-stored-output",
              });
            const message: ControlObject = {
              text: `Retrieve configured MCP context from ${request.serverId}; no model request.`,
              context: { reference: request.reference, arguments: { ...request.arguments } },
            };
            const admission = await new RuntimeSubmissionAdmission({
              profiles: profileCatalog,
              journal,
            }).admit({
              scope,
              profileId: request.profileId,
              message,
              selectionReferences: { [`mcp-context:${request.serverId}`]: request.reference },
            });
            if (admission.status !== "admitted")
              return response(call, {
                status: "unavailable",
                reference,
                reason: "control-admission-unavailable",
              });
            const execution: ExecutionIdentity = Object.freeze({
              profileId: request.profileId,
              runId: randomUUID(),
              generation: randomUUID(),
              configRevision: `sha256:${digest(JSON.stringify({ profile: admission.admission.profile, context: selected.entry.provenance }))}`,
            });
            const control = initialSession(
              stateDirectory,
              loaded.definition,
              false,
              scope.identity,
              execution,
            );
            const conversation = { ...scope, profileId: request.profileId };
            await journal.conversation.appendRecord({
              ...conversation,
              recordId: "context-request",
              kind: "user-message",
              content: message,
            });
            appendEvent(control, {
              kind: "submission.accepted",
              submissionId: scope.submissionId,
              clientId: scope.clientId,
              disposition: "started",
              execution,
            });
            const result = await executeMcpContextOperation({
              reference,
              scope,
              execution,
              selected,
              arguments: request.arguments,
              authority: await grantService.enforcement.capture(request.profileId),
              grants: grantService.enforcement,
              journal,
              originals: createOriginalStore({
                directory: join(stateDirectory, "originals"),
                scope,
                journal,
              }),
              signal: controller.signal,
              request: (target) =>
                new Promise<boolean>((resolveConsent) => {
                  if (controller.signal.aborted) {
                    resolveConsent(false);
                    return;
                  }
                  let settled = false;
                  const finish = (allowed: boolean) => {
                    if (settled) return;
                    settled = true;
                    controller.signal.removeEventListener("abort", abort);
                    pendingMcpApprovals.delete(target.approvalId);
                    resolveConsent(allowed);
                  };
                  const abort = () => {
                    approvalRecords.delete(target.approvalId);
                    finish(false);
                  };
                  pendingMcpApprovals.set(target.approvalId, target);
                  controller.signal.addEventListener("abort", abort, { once: true });
                  approvalRecords.set(target.approvalId, {
                    scope,
                    session: control,
                    execution,
                    target: controlValue(target.target),
                    settle: (decision) => finish(decision === "approved"),
                  });
                  appendEvent(control, {
                    kind: "approval.waiting",
                    approvalId: target.approvalId,
                    submissionId: scope.submissionId,
                    clientId: scope.clientId,
                    execution,
                  });
                  try {
                    notify(sendFrame, "runtime.mcp.context.approval.pending", target.target);
                  } catch {
                    abort();
                  }
                }),
            });
            if (result.status !== "unknown")
              await journal.conversation.completeSubmission(conversation);
            return response(call, controlValue(result));
          } finally {
            selected.signal.removeEventListener("abort", abortSource);
            controller.abort(new Error("MCP context operation settled"));
            mcpContextOperations.delete(request.operationId);
          }
        }
        case "client.mcp.credential.set":
        case "client.mcp.credential.status":
        case "client.mcp.credential.clear": {
          const set = call.method === "client.mcp.credential.set";
          const params = objectParams(
            call.params,
            set ? ["profileId", "serverId", "token", "expectedOrigin"] : ["profileId", "serverId"],
          );
          if (
            !params ||
            !identifier(params["profileId"]) ||
            !identifier(params["serverId"]) ||
            (set &&
              (typeof params["token"] !== "string" || typeof params["expectedOrigin"] !== "string"))
          )
            return rpcError(call, -32602, "invalid MCP credential parameters");
          if (!workspaceIdentityIsCurrent())
            return rpcError(call, -32004, "runtime workspace identity changed");
          const profileId = params["profileId"];
          if (profileCatalog.loadProfile(profileId)?.status !== "available")
            return rpcError(call, -32004, "profile is unavailable");
          const server = resolveEffectiveMcpSettings(
            mcpSettingsStore.read(),
            workspaceIdentity,
            profileId,
          ).servers[params["serverId"]]?.definition;
          if (!server || server.transport.kind !== "remote")
            return rpcError(call, -32602, "configured remote MCP server required");
          if (call.method === "client.mcp.credential.status")
            return response(call, { stored: mcpCredentials.read(profileId, server) !== undefined });
          if (set && params["expectedOrigin"] !== new URL(server.transport.url).origin)
            return rpcError(
              call,
              -32004,
              "MCP server origin changed; refresh before setting a token",
            );
          if (set) mcpCredentials.set(profileId, server, params["token"] as string);
          else if (mcpCredentials.readGrant(profileId, server) !== undefined)
            await mcpOAuth.signOut(
              profileId,
              server as typeof server & { transport: { kind: "remote" } },
              AbortSignal.timeout(15_000),
            );
          else mcpCredentials.clear(profileId, server);
          await mcpConnections.reconcile();
          return response(call, {});
        }
        case "client.mcp.oauth.begin":
        case "client.mcp.oauth.complete":
        case "client.mcp.oauth.status":
        case "client.mcp.oauth.cancel":
        case "client.mcp.oauth.signout": {
          const complete = call.method === "client.mcp.oauth.complete";
          const params = objectParams(
            call.params,
            complete ? ["profileId", "serverId", "pasted"] : ["profileId", "serverId"],
          );
          if (
            !params ||
            !identifier(params["profileId"]) ||
            !identifier(params["serverId"]) ||
            (complete && typeof params["pasted"] !== "string")
          )
            return rpcError(call, -32602, "invalid MCP OAuth parameters");
          if (!workspaceIdentityIsCurrent())
            return rpcError(call, -32004, "runtime workspace identity changed");
          const profileId = params["profileId"];
          if (profileCatalog.loadProfile(profileId)?.status !== "available")
            return rpcError(call, -32004, "profile is unavailable");
          const server = resolveEffectiveMcpSettings(
            mcpSettingsStore.read(),
            workspaceIdentity,
            profileId,
          ).servers[params["serverId"]]?.definition;
          if (!server || server.transport.kind !== "remote")
            return rpcError(call, -32602, "configured remote MCP server required");
          const remote = server as typeof server & { transport: { kind: "remote" } };
          const deadline = AbortSignal.timeout(60_000);
          try {
            switch (call.method) {
              case "client.mcp.oauth.begin":
                return response(call, await mcpOAuth.begin(profileId, remote, deadline));
              case "client.mcp.oauth.complete":
                await mcpOAuth.complete(profileId, remote, params["pasted"] as string);
                await mcpConnections.reconcile();
                return response(call, mcpOAuth.status(profileId, remote));
              case "client.mcp.oauth.cancel":
                mcpOAuth.cancel(profileId, remote.id);
                return response(call, mcpOAuth.status(profileId, remote));
              case "client.mcp.oauth.signout":
                await mcpOAuth.signOut(profileId, remote, deadline);
                await mcpConnections.reconcile();
                return response(call, mcpOAuth.status(profileId, remote));
              default:
                return response(call, mcpOAuth.status(profileId, remote));
            }
          } catch (error) {
            return rpcError(
              call,
              -32004,
              error instanceof Error ? error.message : "MCP sign-in failed",
            );
          }
        }
        case "client.mcp.env.set":
        case "client.mcp.env.status":
        case "client.mcp.env.clear": {
          const set = call.method === "client.mcp.env.set";
          const params = objectParams(
            call.params,
            set ? ["profileId", "serverId", "name", "value"] : ["profileId", "serverId", "name"],
          );
          if (
            !params ||
            !identifier(params["profileId"]) ||
            !identifier(params["serverId"]) ||
            typeof params["name"] !== "string" ||
            !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(params["name"]) ||
            (set && (typeof params["value"] !== "string" || params["value"].length > 8192))
          )
            return rpcError(call, -32602, "invalid MCP env parameters");
          if (!workspaceIdentityIsCurrent())
            return rpcError(call, -32004, "runtime workspace identity changed");
          const profileId = params["profileId"];
          if (profileCatalog.loadProfile(profileId)?.status !== "available")
            return rpcError(call, -32004, "profile is unavailable");
          const server = resolveEffectiveMcpSettings(
            mcpSettingsStore.read(),
            workspaceIdentity,
            profileId,
          ).servers[params["serverId"]]?.definition;
          if (!server || server.transport.kind !== "stdio")
            return rpcError(call, -32602, "configured stdio MCP server required");
          if (call.method === "client.mcp.env.status")
            return response(call, {
              stored: mcpCredentials.hasEnv(profileId, server, params["name"]),
            });
          if (set) {
            if (!server.transport.env?.includes(params["name"]))
              return rpcError(call, -32602, "the server does not declare that variable");
            mcpCredentials.setEnv(profileId, server, params["name"], params["value"] as string);
          } else mcpCredentials.clearEnv(profileId, server, params["name"]);
          await mcpConnections.reconcile();
          return response(call, {});
        }
        case "client.mcp.settings.get":
        case "client.mcp.settings.set":
        case "client.mcp.settings.clear": {
          const get = call.method === "client.mcp.settings.get";
          const set = call.method === "client.mcp.settings.set";
          const params = objectParamsWithOptional(
            call.params,
            get
              ? ["profileId"]
              : ["profileId", "scope", "expectedRevision", set ? "server" : "serverId"],
            [],
          );
          if (!params || !identifier(params["profileId"]))
            return rpcError(call, -32602, "invalid MCP settings parameters");
          if (!workspaceIdentityIsCurrent())
            return rpcError(call, -32004, "runtime workspace identity changed");
          const profileId = params["profileId"];
          if (profileCatalog.loadProfile(profileId)?.status !== "available")
            return rpcError(call, -32004, "profile is unavailable");
          if (get)
            return response(
              call,
              resolveEffectiveMcpSettings(mcpSettingsStore.read(), workspaceIdentity, profileId),
            );
          const scope = params["scope"];
          if (
            (scope !== "global" && scope !== "project" && scope !== "profile") ||
            !Number.isSafeInteger(params["expectedRevision"]) ||
            (!set && !identifier(params["serverId"]))
          )
            return rpcError(call, -32602, "invalid MCP settings mutation");
          const target: McpSettingsTarget = { scope, workspaceIdentity, profileId };
          const revision = params["expectedRevision"] as number;
          const removing = set
            ? undefined
            : resolveEffectiveMcpSettings(mcpSettingsStore.read(), workspaceIdentity, profileId)
                .servers[params["serverId"] as string];
          const changed = set
            ? mcpSettingsStore.set(target, revision, params["server"])
            : mcpSettingsStore.clear(target, revision, params["serverId"] as string);
          // A removed server's secret environment values go with it.
          if (removing?.source === scope && changed.status === "updated")
            mcpCredentials.clearEnv(profileId, removing.definition);
          await mcpConnections.reconcile();
          return response(call, changed);
        }
        case "client.skills.settings.get": {
          const params = objectParamsWithOptional(call.params, ["profileId"], ["discoverSkillIds"]);
          if (!params || !identifier(params["profileId"]))
            return rpcError(call, -32602, "invalid profile identity");
          if (!workspaceIdentityIsCurrent())
            return rpcError(call, -32004, "runtime workspace identity changed");
          const profileId = params["profileId"];
          if (profileCatalog.loadProfile(profileId)?.status !== "available")
            return rpcError(call, -32004, "profile is unavailable");
          const captured = skillSettingsStore.withSnapshot((settings) => ({
            settings,
            profile: profileCatalog.admitFollowingSaved(connectionId, profileId),
            generation: skillSettingsGeneration,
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
            captured.generation !== skillSettingsGeneration ||
            captured.settings.revision !== latestSettings.revision ||
            latestProfile.status !== "admitted" ||
            !workspaceIdentityIsCurrent() ||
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
          if (!workspaceIdentityIsCurrent())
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
            skillSettingsGeneration++;
            portable?.changed();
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
          if (!workspaceIdentityIsCurrent())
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
            skillSettingsGeneration++;
            portable?.changed();
          }
          return response(call, {
            status: result.status,
            revision: result.status === "conflict" ? result.revision : result.snapshot.revision,
            scope,
          });
        }
        case "client.provider.auth": {
          try {
            const request = parseProviderAuthRequest(call.params);
            let challenge;
            let models;
            let selected;
            if (request.action === "begin") {
              const binding = accounts.binding(request.account);
              if (
                binding.provider !== "anthropic" &&
                binding.provider !== "openai-codex" &&
                !isDeviceLogin(binding.provider) &&
                !isBrowserLogin(binding.provider)
              )
                return rpcError(call, -32602, "Select a subscription provider");
              challenge = await accounts.auth.begin(connectionId, binding.provider, binding);
            } else if (request.action === "api-key") {
              if (
                request.account.provider === "anthropic" ||
                request.account.provider === "openai-codex"
              )
                return rpcError(call, -32602, "Select the separate API-billed provider");
              accounts.saveCredential(request.account, request.apiKey);
              updateAccountBindings();
            } else if (request.action === "finish") {
              await accounts.auth.finish(connectionId, request.loginId, request.code);
              updateAccountBindings();
            } else if (request.action === "cancel") {
              accounts.auth.cancel(connectionId, request.loginId);
            } else if (request.action === "logout") {
              accounts.auth.logout(request.credentialId);
              updateAccountBindings();
            } else if (request.action === "models") {
              models = (await accounts.models(request.credentialId)).map(modelSummary);
            } else if (request.action === "use-model") {
              selected = accounts.useModel(request.credentialId, request.model);
              updateAccountBindings();
            }
            return response(call, {
              accounts: accounts.auth.accounts(),
              providers: API_KEY_PROVIDERS,
              catalogue: providerCatalogue(),
              storage: {
                kind: accounts.auth.store.protection.storage,
                ...(accounts.auth.store.protection.warning === undefined
                  ? {}
                  : { warning: accounts.auth.store.protection.warning }),
              },
              ...(challenge ? { challenge } : {}),
              ...(models ? { models } : {}),
              ...(selected ? { selected } : {}),
            });
          } catch {
            return rpcError(
              call,
              -32602,
              "Provider login failed; check input or login again (details withheld)",
            );
          }
        }
        case "client.provider.models.list": {
          const params = objectParams(call.params, ["credentialReference", "modelReference"]);
          if (
            !params ||
            !identifier(params["credentialReference"]) ||
            !identifier(params["modelReference"])
          )
            return rpcError(call, -32602, "invalid provider binding selection");
          const { credentialReference, modelReference } = params;
          const selected = providerBindingForReferences(
            credentialReference,
            modelReference,
            providers,
          );
          const identity = { credentialReference, modelReference };
          const family =
            selected?.kind === "messages" || selected?.kind === "generate-content"
              ? "service" in selected.selection && selected.selection.service !== undefined
                ? undefined
                : selected.kind
              : selected &&
                  (selected.kind === undefined || selected.kind === "responses") &&
                  (selected.selection.service === undefined ||
                    selected.selection.service === "openai")
                ? "responses"
                : undefined;
          if (!selected || !family) return response(call, { ...identity, status: "unavailable" });
          const apiKey = selected.selection.apiKey;
          const fetcher = selected.fetcher;
          const credentials = providers.map((item) => item.selection.apiKey);
          const controller = new AbortController();
          modelCatalogueControllers.add(controller);
          try {
            const catalogue = await readReportedModels(
              apiKey,
              credentials,
              fetcher,
              controller.signal,
              family,
            );
            return response(call, { ...identity, ...catalogue });
          } finally {
            modelCatalogueControllers.delete(controller);
          }
        }
        case "client.profile.providerBindings.list":
          if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
          return response(call, { bindings: providerBindingSummaries(providers) });
        case "client.command.state.get": {
          if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
          const activeStop = activeStopSnapshot();
          return response(call, {
            settings: commandApprovalSettingsSnapshot(),
            ...(pendingCommandApprovalSnapshot() === undefined
              ? {}
              : { pendingApproval: pendingCommandApprovalSnapshot() }),
            ...(activeStop === undefined ? {} : { activeStop }),
          });
        }
        case "client.profile.open": {
          const params = objectParams(call.params, ["profileId"]);
          if (!params || !identifier(params["profileId"]))
            return rpcError(call, -32602, "invalid profile identity");
          const profileId = params["profileId"];
          const entry = profileCatalog.loadProfile(profileId);
          if (entry?.status !== "available")
            return rpcError(call, -32004, "profile is unavailable");
          profileCatalog.openDraft(connectionId, profileId);
          restoreSessionModel(connectionId, profileId);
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
            );
            withModelControls(binding, controls);
          } catch {
            return rpcError(
              call,
              -32602,
              "Unsupported effort/thinking controls for selected model",
            );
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
          modelSelection.remember({
            profileId,
            credentialReference: params["credentialReference"],
            modelReference: params["modelReference"],
            ...(Object.keys(controls).length ? { modelControls: JSON.stringify(controls) } : {}),
          });
          return response(
            call,
            resolvedView(profileCatalog, connectionId, profileId, providers, selectionToken),
          );
        }
        case "client.profile.name.set": {
          const params = objectParams(call.params, ["profileId", "displayName"]);
          if (
            !params ||
            !identifier(params["profileId"]) ||
            typeof params["displayName"] !== "string"
          )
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
          const result: ProfileDraftAppearanceFollowResult =
            profileCatalog.setAppearanceFollowSource(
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
          const result: ProfileDraftAppearanceFreezeResult =
            profileCatalog.freezeFollowedAppearance(connectionId, profileId);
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
          const params = objectParams(
            call.params,
            setting ? ["profileId", "settings", "expectedGuard"] : ["profileId"],
          );
          if (
            !params ||
            !identifier(params["profileId"]) ||
            (setting && !isProfilePluginSettings(params["settings"]))
          )
            return rpcError(call, -32602, "invalid plugin settings");
          const profileId = params["profileId"];
          if (profileCatalog.loadProfile(profileId)?.status !== "available")
            return rpcError(call, -32004, "profile is unavailable");
          if (setting) {
            const guard = parsePrivateProfileDraftGuard(params["expectedGuard"]);
            if (
              !guard ||
              guard.profileId !== profileId ||
              profileCatalog.checkDraftGuard(connectionId, profileId, guard).status !== "ready"
            )
              return rpcError(
                call,
                -32008,
                "plugin settings draft changed; read back before editing",
              );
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
          const params = objectParams(
            call.params,
            setting ? ["profileId", "order"] : ["profileId"],
          );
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
              options.pluginRoute?.dispatcher.discover(profileId) ?? [],
            ),
          });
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
              !workspaceIdentityIsCurrent() ||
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
              workspaceIdentity,
              profileId,
              profileRevision: revision.revision,
              profileSkills: snapshot.profile.sections.skills,
              ...(cliSkillSelection === undefined ? {} : { cliSelection: cliSkillSelection }),
            });
            if (effective.disabledSkillIds.length > 0) return unavailable();
            const skills = await runtime.capturePreviewSkills(effective.enabledSkillIds);
            if (
              skills.status !== "ready" ||
              !skills.hasCurrentAuthority() ||
              !(await skills.isCurrent()) ||
              !skills.hasCurrentAuthority() ||
              !workspaceIdentityIsCurrent()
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
            const rules = await loadRuleFiles(
              workspaceDirectory,
              parseRuleFileSetting(
                contextSettings(snapshot.profile.sections.context.values).ruleFiles,
              ) ?? [],
            );
            const instructions = composeInstructions(
              withDirectories(withRuleFiles(text, rules), await addedRoots()),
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
          skillSettingsGeneration++;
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
          skillSettingsGeneration++;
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
          if (result.status === "updated") skillSettingsGeneration++;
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
          if (result.status === "frozen") skillSettingsGeneration++;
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
          if (result.status === "detached") skillSettingsGeneration++;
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
          const result: ProfileDraftInstructionsDetachResult =
            profileCatalog.detachInstructionsSource(connectionId, profileId);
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
        case "client.profile.discard": {
          const params = objectParams(call.params, ["profileId"]);
          if (!params || !identifier(params["profileId"]))
            return rpcError(call, -32602, "invalid profile identity");
          const profileId = params["profileId"];
          const discarded = profileCatalog.discardDraft(connectionId, profileId);
          if (discarded) {
            modelSelection.forget(profileId);
            profileCatalog.openDraft(connectionId, profileId);
            skillSettingsGeneration++;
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
            skillSettingsGeneration++;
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
            await persistedProfileChanged();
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
          const starter =
            typeof profileId === "string" ? starterProfiles.get(profileId) : undefined;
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
            await persistedProfileChanged();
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
          if (
            !params ||
            !identifier(params["profileId"]) ||
            typeof params["displayName"] !== "string"
          )
            return rpcError(call, -32602, "invalid profile copy request");
          const result: ProfileDraftCopyResult = profileCatalog.saveDraftAsCopy(
            connectionId,
            params["profileId"],
            randomUUID(),
            params["displayName"],
          );
          if (result.status === "copied") {
            await copyPluginGrants(params["profileId"], result.profile.id);
            await persistedProfileChanged();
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
          await persistedProfileChanged();
          generatedConversationProfiles.delete(params["profileId"]);
          skillSettingsGeneration++;
          if (selectedId === params["profileId"]) {
            const result = profileCatalog.createProfile(randomUUID(), "Choose a profile", {
              authReferences: { local: { credentialReference: REMOVE, modelReference: REMOVE } },
            });
            if (result.status !== "created")
              return rpcError(call, -32005, "unbound fallback profile could not be created");
            await persistedProfileChanged();
            generatedConversationProfiles.add(result.profile.id);
            // A profile selected while the fallback was being saved keeps its selection.
            if (selectedId === params["profileId"]) {
              selectedId = result.profile.id;
              onboarding = "profile-deleted";
              const entry = profileCatalog.loadProfile(selectedId);
              if (entry?.status !== "available")
                return rpcError(call, -32004, "fallback profile unavailable");
              historySelectionGeneration++;
              session =
                sessions.get(selectedId) ??
                initialSession(stateDirectory, entry.definition, providers.length > 0);
              rememberSession(selectedId, session);
              await refreshAssistantWindow(session);
              await reconcilePluginHosts();
            }
          }
          const outgoing = response(call, {
            deleted: true,
            profiles: profileCatalog.listProfiles().map(profileSummary),
            snapshot: snapshotFor(
              session,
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
              session.identity.sessionId,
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
          if (params["whileIdle"] === true && (activeTurns.size > 0 || userShellRun !== undefined))
            return rpcError(call, -32009, "a run is active; stop it before switching sessions");
          const entry = profileCatalog.loadProfile(params["profileId"]);
          if (entry?.status !== "available")
            return rpcError(call, -32004, "profile is unavailable");
          profileSelection.remember(params["profileId"]);
          onboarding = undefined;
          selectedId = params["profileId"];
          skillSettingsGeneration++;
          profileCatalog.openDraft(connectionId, selectedId);
          // In-flight submissions retain their session through persistence and publication.
          const retainedSession = sessions.get(selectedId);
          historySelectionGeneration++;
          session =
            retainedSession ??
            initialSession(stateDirectory, entry.definition, providers.length > 0);
          rememberSession(selectedId, session);
          await refreshAssistantWindow(session);
          // Plugin hosts follow the selected session: this one gets its own, the previous one's retire.
          await reconcilePluginHosts();
          const outgoing = response(
            call,
            snapshotFor(
              session,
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
              session.identity.sessionId,
              parseRpcEnvelope(outgoing),
            );
          return outgoing;
        }
        case "client.command.approval.mode.set": {
          const params = objectParams(call.params, ["mode"]);
          const mode = params?.["mode"];
          if (
            !params ||
            (mode !== "always-ask" && mode !== "auto-approve" && mode !== "approve-all")
          ) {
            return rpcError(call, -32602, "invalid command approval mode");
          }
          const profileId = session.profile.id;
          await journal.grants.setMode(profileId, mode);
          commandModes.set(profileId, mode);
          const settings = commandApprovalSettingsSnapshot();
          notify(sendFrame, "runtime.command.settings.changed", { settings });
          return response(call, { settings });
        }
        case "client.command.grant.migrate": {
          const params = objectParams(call.params, [
            "profileId",
            "sourceId",
            "selector",
            "scope",
            "incarnation",
            "expectedEpoch",
            "highRiskConfirmed",
          ]);
          if (
            !params ||
            !identifier(params["profileId"]) ||
            !identifier(params["sourceId"]) ||
            !identifier(params["incarnation"]) ||
            !Number.isSafeInteger(params["expectedEpoch"]) ||
            typeof params["highRiskConfirmed"] !== "boolean"
          )
            return rpcError(call, -32602, "invalid legacy migration selection");
          const profile = profileCatalog.loadProfile(params["profileId"]);
          if (profile?.status !== "available")
            return rpcError(call, -32004, "profile is unavailable");
          const selector = params["selector"] as unknown as GrantSelector;
          const scope = params["scope"] as unknown as GrantScope;
          try {
            validateGrantSelector(selector, scope);
            if (
              selector.family !== "command" ||
              (scope.kind === "workspace" && scope.workspaceId !== workspaceIdentity) ||
              ((scope.kind === "all-workspaces" || selector.mode !== "exact") &&
                !params["highRiskConfirmed"])
            )
              throw new Error("migration selector or risk changed");
            const approvalId = randomUUID();
            await journal.grants.migrate({
              legacyProfileId,
              sourceId: params["sourceId"],
              choice: scope.kind,
              createdAt: new Date().toISOString(),
              offer: {
                approvalId,
                consentId: randomUUID(),
                profileId: params["profileId"],
                workspaceId: workspaceIdentity,
                incarnation: params["incarnation"],
                expectedEpoch: params["expectedEpoch"] as number,
                userOrigin: "private-local-user-settings",
                executionId: approvalId,
                configRevision: profile.definition.revision,
                operationDigest: digest(JSON.stringify(selector)),
                riskRevision: approvalId,
                scope,
                selector,
                grantId: randomUUID(),
                highRiskConfirmed: params["highRiskConfirmed"],
              },
            });
            commandExecution.revokeGrant(params["sourceId"]);
            const authority = await grantService.read(params["profileId"]);
            notify(fanout, "runtime.grants.changed", {
              profileId: params["profileId"],
              ...authority,
            });
            return response(call, { profileId: params["profileId"], ...authority });
          } catch {
            return rpcError(call, -32007, "legacy migration changed or could not commit");
          }
        }
        case "client.command.grant.revoke": {
          const params = objectParams(call.params, ["grantId"]);
          const grantId = params?.["grantId"];
          if (!params || !identifier(grantId)) {
            return rpcError(call, -32602, "invalid command grant identity");
          }
          const before = commandApprovalSettingsSnapshot();
          const grant = before.grants.find((candidate) => candidate.id === grantId);
          if (!grant) return rpcError(call, -32004, "command grant is unavailable");
          if (!grant.revoked) commandExecution.revokeGrant(grantId);
          const source = (await journal.grants.read(legacyProfileId)).legacySources.find(
            (candidate) => candidate.sourceId === grantId,
          );
          if (source?.status === "configured")
            await journal.grants.recordLegacy(legacyProfileId, { ...source, status: "revoked" });
          await serializeQueue(async () => {
            for (const [approvalId, pending] of pendingCommandApprovals) {
              if (pending.request.grantId !== grantId) continue;
              const entry = approvalRecords.get(approvalId);
              if (entry) await commitApproval(approvalId, entry.target, "denied");
            }
          });
          const settings = commandApprovalSettingsSnapshot();
          notify(sendFrame, "runtime.command.settings.changed", { settings });
          return response(call, { revoked: true, settings });
        }
        case "client.file.grant.revoke": {
          const params = objectParams(call.params, ["grantId"]);
          const grantId = params?.["grantId"];
          if (!params || !identifier(grantId))
            return rpcError(call, -32602, "invalid file grant identity");
          if (!fileGrantIds.has(grantId))
            return rpcError(call, -32004, "file grant is unavailable");
          revokedFileGrantIds.add(grantId);
          await serializeQueue(async () => {
            for (const [approvalId, pending] of pendingApprovals) {
              const target = pending.request.target;
              if (fileApprovalCeiling(target, pending.request.operation) !== grantId) continue;
              const entry = approvalRecords.get(approvalId);
              if (entry) await commitApproval(approvalId, entry.target, "denied");
            }
          });
          return response(call, { revoked: true });
        }
        case "client.session.admission.metadata.get": {
          const params = objectParams(call.params, ["submissionId"]);
          if (!params || !identifier(params["submissionId"]))
            return rpcError(call, -32602, "invalid admission identity");
          const selected = session;
          const profileId = selected.profile.id;
          const submission = await journal.readUserSubmission(
            selected.identity,
            params["submissionId"],
          );
          const metadata =
            submission &&
            (await journal.readAdmissionMetadata({
              ...submission.scope,
              profileId,
            }));
          if (session !== selected || selectedId !== profileId || !metadata)
            return response(call, { status: "unavailable" });
          return response(call, {
            status: "available",
            timing: "current-record",
            submissionId: params["submissionId"],
            ...metadata,
          });
        }
        case "client.session.history.page": {
          const params = objectParamsWithOptional(
            call.params,
            ["runtimeId", "historyId", "sessionId", "profileId", "limit"],
            ["cursor", "beforeMessageId"],
          );
          const limit = params?.["limit"];
          const cursor = params?.["cursor"];
          const beforeMessageId = params?.["beforeMessageId"];
          if (
            !params ||
            !["runtimeId", "historyId", "sessionId", "profileId"].every((key) =>
              historyIdentifier(params[key]),
            ) ||
            typeof limit !== "number" ||
            !Number.isInteger(limit) ||
            limit < 1 ||
            limit > 8 ||
            (Object.hasOwn(params, "cursor") &&
              (typeof cursor !== "string" || !/^[a-zA-Z0-9-]{1,128}$/u.test(cursor))) ||
            (Object.hasOwn(params, "beforeMessageId") &&
              (cursor !== undefined || !historyMessageIdentifier(beforeMessageId)))
          )
            return rpcError(call, -32602, "invalid history selection");
          const captured = session;
          const generation = historySelectionGeneration;
          if (
            params["profileId"] !== captured.profile.id ||
            !sameHistoryIdentity(captured.identity, {
              runtimeId: params["runtimeId"] as string,
              historyId: params["historyId"] as string,
              sessionId: params["sessionId"] as string,
            })
          )
            return rpcError(call, -32004, "older history unavailable");
          try {
            const page = await historyPages.read(
              journal,
              captured.identity,
              captured.profile.id,
              `${connectionId}:${generation}`,
              typeof cursor === "string" ? cursor : undefined,
              limit,
              typeof beforeMessageId === "string" ? beforeMessageId : undefined,
            );
            if (session !== captured || generation !== historySelectionGeneration)
              return rpcError(call, -32004, "older history unavailable");
            return response(call, page);
          } catch {
            return rpcError(call, -32004, "older history unavailable");
          }
        }
        case "client.session.recorded.admissions.page": {
          const params = objectParamsWithOptional(call.params, ["sessionId"], ["cursor"]);
          const cursor = params?.["cursor"];
          const sessionId = params?.["sessionId"];
          if (
            !params ||
            !identifier(sessionId) ||
            new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
              new TextEncoder().encode(sessionId),
            ) !== sessionId ||
            (Object.hasOwn(params, "cursor") &&
              (typeof cursor !== "string" || !/^[\x21-\x7e]{1,16384}$/u.test(cursor)))
          )
            return rpcError(call, -32602, "invalid parameters");
          const { runtimeId } = sessionIdentity(stateDirectory, session.profile.id);
          const identity = { runtimeId, historyId: HISTORY_ID, sessionId };
          try {
            const page = await journal.pageConversationAdmissions(
              identity,
              null,
              typeof cursor === "string" ? cursor : undefined,
            );
            const parsed = parseRecordedAdmissionPage({
              identity,
              admissions: page.admissions,
              cursor: page.cursor,
              nextCursor: page.nextCursor ?? null,
              metadataTiming: "current-records",
            });
            if (!parsed || (cursor !== undefined && parsed.cursor !== cursor))
              return rpcError(call, -32004, "recorded admissions unavailable");
            return response(call, parsed);
          } catch {
            return rpcError(call, -32004, "recorded admissions unavailable");
          }
        }
        case "client.session.recorded.messages.page": {
          const params = objectParamsWithOptional(
            call.params,
            ["sessionId"],
            ["submissionId", "cursor"],
          );
          const submissionId = params?.["submissionId"];
          const cursor = params?.["cursor"];
          if (
            !params ||
            !identifier(params["sessionId"]) ||
            (Object.hasOwn(params, "submissionId") && !identifier(submissionId)) ||
            (Object.hasOwn(params, "cursor") &&
              (typeof cursor !== "string" ||
                !/^[\x21-\x7e]{1,16384}$/u.test(cursor) ||
                !identifier(submissionId)))
          )
            return rpcError(call, -32602, "invalid parameters");
          const { runtimeId } = sessionIdentity(stateDirectory, session.profile.id);
          const identity = { runtimeId, historyId: HISTORY_ID, sessionId: params["sessionId"] };
          const unavailable: RecordedMessagePage = {
            identity,
            status: "unavailable",
            submissionId: null,
            profileId: null,
            admissionSequence: null,
            messages: [],
            cursor: null,
            nextCursor: null,
          };
          try {
            const latest =
              submissionId === undefined
                ? (await journal.discoverSubmissions(identity, null)).submissions.at(-1)
                : undefined;
            const selected =
              typeof submissionId === "string" ? submissionId : latest?.scope.submissionId;
            if (!selected) return response(call, unavailable);
            const admission = await journal.readUserSubmission(identity, selected);
            if (
              !admission ||
              (latest && latest.admissionSequence !== admission.admissionSequence) ||
              admission.scope.submissionId !== selected ||
              !sameHistoryIdentity(admission.scope.identity, identity)
            )
              return response(call, unavailable);
            const scope = admission.scope;
            const view = views.readSessionView(identity, scope.clientId, selected);
            if (
              !view ||
              view.sequence !== admission.admissionSequence ||
              view.clientId !== scope.clientId ||
              view.submissionId !== selected ||
              !sameHistoryIdentity(view.identity, identity)
            )
              return response(call, unavailable);
            const page = await journal.pageConversationText(
              { ...scope, profileId: view.profileId },
              typeof cursor === "string" ? cursor : undefined,
            );
            if (!page) return response(call, unavailable);
            const parsed = parseRecordedMessagePage({
              identity,
              status: "available",
              submissionId: selected,
              profileId: view.profileId,
              admissionSequence: admission.admissionSequence,
              messages: page.messages,
              cursor: page.cursor,
              nextCursor: page.nextCursor ?? null,
            });
            if (!parsed || (cursor !== undefined && parsed.cursor !== cursor))
              return response(call, unavailable);
            return response(call, parsed);
          } catch {
            // Retained evidence cannot authorize replay or a fallback to another admission.
            return response(call, unavailable);
          }
        }
        case "client.session.recorded.messages.search": {
          const params = objectParamsWithOptional(call.params, ["query"], ["cursor"]);
          const query = params?.["query"];
          const cursor = params?.["cursor"];
          if (
            !params ||
            !isConversationSearchQuery(query) ||
            (Object.hasOwn(params, "cursor") &&
              (typeof cursor !== "string" || !/^[\x21-\x7e]{1,16384}$/u.test(cursor)))
          )
            return rpcError(call, -32602, "invalid parameters");
          const selectedCursor = typeof cursor === "string" ? cursor : undefined;
          const selected = session;
          const { runtimeId } = sessionIdentity(stateDirectory, selected.profile.id);
          const scope = { runtimeId, historyId: HISTORY_ID, clientId: null };
          try {
            const page = await journal.searchConversationMessages(scope, query, selectedCursor);
            if (
              page.scope.runtimeId !== scope.runtimeId ||
              page.scope.historyId !== scope.historyId ||
              page.scope.clientId !== scope.clientId ||
              page.query !== query ||
              (selectedCursor !== undefined && page.cursor !== selectedCursor)
            )
              return rpcError(call, -32004, "recorded message search unavailable");
            const parsed = parseRecordedMessageSearchPage({
              scope: { runtimeId, historyId: HISTORY_ID },
              query: page.query,
              hits: page.hits.map((hit) => ({
                identity: { runtimeId, historyId: HISTORY_ID, sessionId: hit.sessionId },
                submissionId: hit.submissionId,
                profileId: hit.profileId,
                admissionSequence: hit.admissionSequence,
                messageSequence: hit.messageSequence,
                kind: hit.kind,
                excerpt: hit.excerpt,
                excerptTruncated: hit.excerptTruncated,
              })),
              cursor: page.cursor,
              nextCursor: page.nextCursor ?? null,
            });
            if (!parsed) return rpcError(call, -32004, "recorded message search unavailable");
            return response(call, parsed);
          } catch {
            return rpcError(call, -32004, "recorded message search unavailable");
          }
        }
        case "client.session.recorded.filtered.page": {
          const params = objectParamsWithOptional(call.params, ["filter"], ["cursor"]);
          const filter = parseSessionFilter(params?.["filter"]);
          const cursor = params?.["cursor"];
          if (
            !params ||
            !filter ||
            (Object.hasOwn(params, "cursor") &&
              (typeof cursor !== "string" || !/^[\x21-\x7e]{1,16384}$/u.test(cursor)))
          )
            return rpcError(call, -32602, "invalid parameters");
          const selected = session;
          const { runtimeId } = sessionIdentity(stateDirectory, selected.profile.id);
          const scope = { runtimeId, historyId: HISTORY_ID, clientId: null };
          const selectedCursor = typeof cursor === "string" ? cursor : undefined;
          try {
            const page = await journal.pageFilteredSessions(scope, filter, selectedCursor);
            if (
              page.scope.runtimeId !== scope.runtimeId ||
              page.scope.historyId !== scope.historyId ||
              page.scope.clientId !== scope.clientId ||
              page.filter.profileId !== filter.profileId ||
              page.filter.recovery !== filter.recovery ||
              (selectedCursor !== undefined && page.cursor !== selectedCursor)
            )
              return rpcError(call, -32004, "recorded session filters unavailable");
            const parsed = parseRecordedSessionFilterPage({
              scope: { runtimeId, historyId: HISTORY_ID },
              filter: page.filter,
              sessions: page.sessions.map((row) => ({
                identity: { runtimeId, historyId: HISTORY_ID, sessionId: row.sessionId },
                submissionId: row.submissionId,
                admissionSequence: row.admissionSequence,
                profileId: row.profileId,
                recovery: row.recovery,
              })),
              cursor: page.cursor,
              nextCursor: page.nextCursor ?? null,
              metadataTiming: "current-records",
            });
            if (!parsed) return rpcError(call, -32004, "recorded session filters unavailable");
            return response(call, parsed);
          } catch {
            return rpcError(call, -32004, "recorded session filters unavailable");
          }
        }
        case "client.session.recorded.preview": {
          const params = objectParams(call.params, ["sessionId"]);
          if (!params || !identifier(params["sessionId"]))
            return rpcError(call, -32602, "invalid parameters");
          const { runtimeId } = sessionIdentity(stateDirectory, session.profile.id);
          const identity = { runtimeId, historyId: HISTORY_ID, sessionId: params["sessionId"] };
          let preview: RecordedReplyPreview = {
            identity,
            status: "unavailable",
            submissionId: null,
            profileId: null,
            admissionSequence: null,
            text: null,
            truncated: false,
          };
          try {
            // Discovery returns the bounded newest set in ascending admission order.
            const latest = (await journal.discoverSubmissions(identity, null)).submissions.at(-1);
            if (latest) {
              const scope = latest.scope;
              const admission = await journal.readSubmission(scope);
              if (
                admission &&
                admission.admissionSequence === latest.admissionSequence &&
                admission.scope.clientId === scope.clientId &&
                admission.scope.submissionId === scope.submissionId &&
                admission.scope.identity.runtimeId === identity.runtimeId &&
                admission.scope.identity.historyId === identity.historyId &&
                admission.scope.identity.sessionId === identity.sessionId
              ) {
                preview = {
                  ...preview,
                  submissionId: scope.submissionId,
                  admissionSequence: admission.admissionSequence,
                };
                const view = views.readSessionView(identity, scope.clientId, scope.submissionId);
                if (view && view.sequence === admission.admissionSequence) {
                  preview = { ...preview, profileId: view.profileId };
                  const canonical = await journal.conversation.readLatestAssistantText({
                    ...scope,
                    profileId: view.profileId,
                  });
                  if (canonical) {
                    let text = "";
                    let bytes = 0;
                    for (const character of canonical) {
                      const size = new TextEncoder().encode(character).length;
                      if (bytes + size > 4096) break;
                      text += character;
                      bytes += size;
                    }
                    const available = parseRecordedReplyPreview({
                      ...preview,
                      status: "available",
                      text,
                      truncated: text.length < canonical.length,
                    });
                    if (available) preview = available;
                  }
                }
              }
            }
          } catch {
            // Missing or invalid retained evidence is not permission to replay or use older text.
          }
          return response(call, { ...preview, identity: { ...preview.identity } });
        }
        case "client.session.recorded.summaries.page": {
          const params = objectParamsWithOptional(call.params, [], ["cursor"]);
          const cursor = params?.["cursor"];
          if (
            !params ||
            (Object.hasOwn(params, "cursor") &&
              (typeof cursor !== "string" || cursor.length === 0 || cursor.length > 16_384))
          )
            return rpcError(call, -32602, "invalid parameters");
          const { runtimeId } = sessionIdentity(stateDirectory, session.profile.id);
          const page = await journal.pageSessions(
            { runtimeId, historyId: HISTORY_ID, clientId: null },
            typeof cursor === "string" ? cursor : undefined,
          );
          const summaries = [];
          for (const identity of page.sessions) {
            const summary = await journal.readLatestAdmission(identity, null);
            if (!summary) throw new Error("recorded summary admission unavailable");
            summaries.push({ ...summary, identity: { ...summary.identity } });
          }
          return response(call, {
            summaries,
            nextCursor: page.nextCursor ?? null,
            truncated: page.truncated,
            metadataTiming: "current-records",
          });
        }
        case "client.session.fork": {
          const params = objectParamsWithOptional(
            call.params,
            ["targetProfileId", "excerptChars"],
            ["messageId", "title"],
          );
          const messageId = params?.["messageId"];
          const excerptChars = params?.["excerptChars"];
          const title = params?.["title"];
          if (
            !params ||
            !identifier(params["targetProfileId"]) ||
            (messageId !== undefined && !identifier(messageId)) ||
            (title !== undefined && (typeof title !== "string" || title.length > 128)) ||
            !Number.isSafeInteger(excerptChars) ||
            (excerptChars as number) < 1 ||
            (excerptChars as number) > MAX_FORK_EXCERPT
          )
            return rpcError(call, -32602, "invalid fork request");
          if (activeTurns.size > 0 || userShellRun !== undefined)
            return rpcError(call, -32009, "a run is active; stop it before forking a session");
          if (
            params["targetProfileId"] === session.profile.id ||
            profileCatalog.loadProfile(params["targetProfileId"])?.status !== "available"
          )
            return rpcError(call, -32004, "the fork's profile is unavailable");
          try {
            const fork = await forkSession(
              { journal, views },
              { identity: session.identity, profileId: session.profile.id },
              {
                targetProfileId: params["targetProfileId"],
                messageId: typeof messageId === "string" ? messageId : null,
                excerptChars: excerptChars as number,
                ...(typeof title === "string" ? { title } : {}),
              },
            );
            return response(call, {
              messageId: fork.messageId,
              excerpt: fork.excerpt,
              copied: fork.submissions.length,
            });
          } catch (error) {
            return rpcError(
              call,
              -32009,
              error instanceof Error ? error.message : "the session could not be forked",
            );
          }
        }
        case "client.session.forks.list": {
          if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
          return response(call, { forks: await journal.readForkLinks() });
        }
        case "client.workspace.directories": {
          const params = objectParamsWithOptional(call.params, ["action"], ["path"]);
          const action = params?.["action"];
          const path = params?.["path"];
          if (
            !params ||
            (action !== "list" && action !== "add" && action !== "remove") ||
            (action === "list") !== (path === undefined) ||
            (path !== undefined && (typeof path !== "string" || path.length > 4096))
          )
            return rpcError(call, -32602, "invalid directories request");
          const current = workspaceDirectories.read();
          let wanted: readonly string[] | string = current;
          if (action === "add")
            wanted = await addWorkspaceDirectory(current, path as string, {
              workspace: workspaceDirectory,
              stateDirectory,
            });
          else if (action === "remove")
            wanted = current.includes(path as string)
              ? current.filter((kept) => kept !== path)
              : `${path as string} was not added`;
          if (typeof wanted === "string") return response(call, { ok: false, reason: wanted });
          if (wanted !== current) workspaceDirectories.write(wanted);
          return response(call, {
            ok: true,
            directories: [...wanted],
            warnings: broadRoots(wanted, { workspace: workspaceDirectory, stateDirectory }).map(
              (broad) => ({ ...broad }),
            ),
          });
        }
        case "client.session.handoff.link": {
          const params = objectParams(call.params, ["targetProfileId", "excerpt"]);
          const excerpt = params?.["excerpt"];
          if (
            !params ||
            !identifier(params["targetProfileId"]) ||
            typeof excerpt !== "string" ||
            Array.from(excerpt).length > MAX_FORK_EXCERPT
          )
            return rpcError(call, -32602, "invalid handoff link request");
          if (
            params["targetProfileId"] === session.profile.id ||
            profileCatalog.loadProfile(params["targetProfileId"])?.status !== "available"
          )
            return rpcError(call, -32004, "the handoff's profile is unavailable");
          try {
            await linkHandoff(
              { journal },
              { identity: session.identity },
              { targetProfileId: params["targetProfileId"], excerpt },
            );
            return response(call, { linked: true });
          } catch (error) {
            return rpcError(
              call,
              -32009,
              error instanceof Error ? error.message : "the handoff could not be linked",
            );
          }
        }
        case "client.session.catalog.page": {
          const params = objectParamsWithOptional(call.params, ["query"], ["cursor"]);
          const cursor = params?.["cursor"];
          if (
            !params ||
            (Object.hasOwn(params, "cursor") &&
              (typeof cursor !== "string" || cursor.length === 0 || cursor.length > 16384))
          )
            return rpcError(call, -32602, "invalid parameters");
          let query: SessionCatalogQuery;
          try {
            query = prepareSessionCatalogQuery(params["query"]);
          } catch {
            return rpcError(call, -32602, "invalid session catalogue query");
          }
          const { runtimeId } = sessionIdentity(stateDirectory, session.profile.id);
          return response(
            call,
            await journal.pageSessionCatalog(
              { runtimeId, historyId: HISTORY_ID, clientId: null },
              query,
              typeof cursor === "string" ? cursor : undefined,
            ),
          );
        }
        case "client.session.metadata.get": {
          const params = objectParams(call.params, ["sessionId"]);
          if (!params || !catalogIdentifier(params["sessionId"]))
            return rpcError(call, -32602, "invalid session metadata target");
          const { runtimeId } = sessionIdentity(stateDirectory, session.profile.id);
          return response(call, {
            metadata: await journal.getSessionMetadata(
              { runtimeId, historyId: HISTORY_ID, clientId: null },
              { runtimeId, historyId: HISTORY_ID, sessionId: params["sessionId"] },
            ),
          });
        }
        case "client.session.metadata.update": {
          const params = objectParams(call.params, ["sessionId", "expectedRevision", "values"]);
          if (
            !params ||
            !catalogIdentifier(params["sessionId"]) ||
            !catalogSequence(params["expectedRevision"])
          )
            return rpcError(call, -32602, "invalid session metadata target");
          let values: SessionMetadataValues;
          try {
            values = prepareSessionMetadataValues(params["values"]);
          } catch {
            return rpcError(call, -32602, "invalid session metadata");
          }
          const { runtimeId } = sessionIdentity(stateDirectory, session.profile.id);
          return response(
            call,
            await journal.updateSessionMetadata(
              { runtimeId, historyId: HISTORY_ID, clientId: null },
              { runtimeId, historyId: HISTORY_ID, sessionId: params["sessionId"] },
              params["expectedRevision"],
              values,
            ),
          );
        }
        case "client.session.recorded.page": {
          const params = objectParamsWithOptional(call.params, [], ["cursor"]);
          const cursor = params?.["cursor"];
          if (
            !params ||
            (Object.hasOwn(params, "cursor") &&
              (typeof cursor !== "string" || cursor.length === 0 || cursor.length > 16_384))
          )
            return rpcError(call, -32602, "invalid parameters");
          const { runtimeId } = sessionIdentity(stateDirectory, session.profile.id);
          const page = await journal.pageSessions(
            { runtimeId, historyId: HISTORY_ID, clientId: null },
            typeof cursor === "string" ? cursor : undefined,
          );
          return response(call, {
            sessions: page.sessions,
            nextCursor: page.nextCursor ?? null,
            truncated: page.truncated,
          });
        }
        case "client.originals.settings.get": {
          if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
          return response(call, originalRetentionSettings(retentionSettingsPath));
        }
        case "client.originals.settings.set": {
          const params = objectParams(call.params, ["expectedRevision", "retentionDays"]);
          if (
            !params ||
            !Number.isSafeInteger(params["expectedRevision"]) ||
            (params["expectedRevision"] as number) < 0
          )
            return rpcError(call, -32602, "invalid parameters");
          let days: number;
          try {
            days = retentionDays(params["retentionDays"]);
          } catch {
            return rpcError(call, -32602, "invalid retention days");
          }
          return serializeQueue(async () =>
            response(
              call,
              setOriginalRetentionSettings(
                retentionSettingsPath,
                params["expectedRevision"] as number,
                days,
              ),
            ),
          );
        }
        case "client.session.original.pin":
        case "client.session.original.lifetime.get": {
          const pin = call.method === "client.session.original.pin";
          const params = objectParams(
            call.params,
            pin ? ["submissionId", "effectId", "pinned"] : ["submissionId", "effectId"],
          );
          if (
            !params ||
            !identifier(params["submissionId"]) ||
            !identifier(params["effectId"]) ||
            (pin && typeof params["pinned"] !== "boolean")
          )
            return rpcError(call, -32602, "invalid parameters");
          const submissionId = params["submissionId"];
          const effectId = params["effectId"];
          return serializeQueue(async () => {
            // The pin must target the session whose original was authorized, even if the
            // user switches profiles while the lookup awaits.
            const owner = session;
            const original = await readRetainedOriginal(submissionId, effectId);
            if (!original || session !== owner) return response(call, { status: "unavailable" });
            if (original.expired) return response(call, { status: "expired" });
            const submission = await journal.readUserSubmission(owner.identity, submissionId);
            const effect = submission?.effects.find((item) => item.effectId === effectId);
            if (!submission || !effect || session !== owner)
              return response(call, { status: "unavailable" });
            const store = createOriginalStore({
              directory: join(stateDirectory, "originals"),
              scope: submission.scope,
              journal,
            });
            // Selection and live authority are rechecked after the store's final await.
            const stillCurrent = () => session === owner && original.isCurrent();
            if (pin)
              return response(call, {
                status: await store.pin(effect, params["pinned"] as boolean, stillCurrent),
              });
            const lifetime = await store.lifetime(effect, stillCurrent);
            return response(
              call,
              lifetime
                ? { status: "available", pinned: lifetime.pinned }
                : { status: "unavailable" },
            );
          });
        }
        case "client.session.original.range.get": {
          const params = objectParams(call.params, [
            "submissionId",
            "effectId",
            "offset",
            "length",
          ]);
          const offset = params?.["offset"];
          const length = params?.["length"];
          if (
            !params ||
            !identifier(params["submissionId"]) ||
            !identifier(params["effectId"]) ||
            typeof offset !== "number" ||
            !Number.isSafeInteger(offset) ||
            offset < 0 ||
            typeof length !== "number" ||
            !Number.isSafeInteger(length) ||
            length < 1 ||
            length > 8192 ||
            !Number.isSafeInteger(offset + length)
          )
            return rpcError(call, -32602, "invalid parameters");
          const unavailable = () => response(call, { status: "unavailable" });
          const original = await readRetainedOriginal(params["submissionId"], params["effectId"]);
          if (!original || session !== original.selected || !original.isCurrent())
            return unavailable();
          if (original?.expired)
            return response(call, {
              status: "expired",
              ...(original.captureStatus
                ? {
                    captureStatus: original.captureStatus,
                    storageLimitBytes: original.storageLimitBytes,
                  }
                : {}),
            });
          if (offset > original.bytes.length) return unavailable();
          const end = Math.min(offset + length, original.bytes.length);
          const bytes = original.bytes.subarray(offset, end);
          if (session !== original.selected || !original.isCurrent()) return unavailable();
          return response(call, {
            status: "available",
            format: "stored-json",
            encoding: "base64",
            offset,
            byteLength: bytes.length,
            totalBytes: original.bytes.length,
            ...(original.captureStatus
              ? {
                  captureStatus: original.captureStatus,
                  storageLimitBytes: original.storageLimitBytes,
                }
              : {}),
            partial: offset !== 0 || end < original.bytes.length,
            final: end === original.bytes.length,
            base64: bytes.toString("base64"),
            reference: original.reference,
            origin: original.origin,
          });
        }
        case "client.session.original.get": {
          const params = objectParams(call.params, ["submissionId", "effectId"]);
          if (!params || !identifier(params["submissionId"]) || !identifier(params["effectId"]))
            return rpcError(call, -32602, "invalid parameters");
          const unavailable = () => response(call, { status: "unavailable" });
          const original = await readRetainedOriginal(params["submissionId"], params["effectId"]);
          if (!original || session !== original.selected || !original.isCurrent())
            return unavailable();
          if (original.expired)
            return response(call, {
              status: "expired",
              ...(original.captureStatus
                ? {
                    captureStatus: original.captureStatus,
                    storageLimitBytes: original.storageLimitBytes,
                  }
                : {}),
            });
          const { bytes } = original;
          let end = Math.min(bytes.length, 8192);
          while (end > 0 && end < bytes.length && (bytes.readUInt8(end) & 0xc0) === 0x80) end--;
          const text = bytes.subarray(0, end).toString("utf8");
          if (session !== original.selected || !original.isCurrent()) return unavailable();
          return response(call, {
            status: "available",
            text,
            truncated: end < bytes.length,
            totalBytes: bytes.length,
            ...(original.captureStatus
              ? {
                  captureStatus: original.captureStatus,
                  storageLimitBytes: original.storageLimitBytes,
                }
              : {}),
            reference: original.reference,
            origin: original.origin,
          });
        }
        case "client.session.usage.requests.page": {
          const params = objectParamsWithOptional(call.params, ["profileId"], ["cursor"]);
          const profileId = params?.["profileId"];
          const cursor = params?.["cursor"];
          if (
            !params ||
            !identifier(profileId) ||
            (Object.hasOwn(params, "cursor") &&
              (typeof cursor !== "string" || !/^[\x21-\x7e]{1,16384}$/u.test(cursor)))
          )
            return rpcError(call, -32602, "invalid parameters");
          const identity = sessionIdentity(stateDirectory, profileId);
          const clientId = null;
          try {
            const page = await journal.pageSubmissions(
              identity,
              clientId,
              typeof cursor === "string" ? cursor : undefined,
            );
            const catalog = savedSessionRequests(
              identity,
              profileId,
              clientId,
              {
                submissions: page.submissions.toReversed(),
                truncated: page.nextCursor !== undefined,
              },
              views.loadSessionView(identity),
            );
            const parsed = parseSavedSessionRequestPage({
              identity,
              profileId,
              requests: catalog.requests.toReversed(),
              cursor: page.cursor,
              nextCursor: page.nextCursor ?? null,
              metadataTiming: "current-records",
            });
            if (!parsed || (cursor !== undefined && parsed.cursor !== cursor))
              return rpcError(call, -32004, "saved request pages unavailable");
            return response(call, parsed);
          } catch {
            return rpcError(call, -32004, "saved request pages unavailable");
          }
        }
        case "client.session.usage.requests.list": {
          const params = objectParams(call.params, ["profileId"]);
          if (!params || !identifier(params["profileId"]))
            return rpcError(call, -32602, "invalid parameters");
          const profileId = params["profileId"];
          const identity = sessionIdentity(stateDirectory, profileId);
          const discovery = await journal.discoverSubmissions(identity, null);
          return response(
            call,
            savedSessionRequests(
              identity,
              profileId,
              null,
              discovery,
              views.loadSessionView(identity),
            ),
          );
        }
        case "client.session.usage.get": {
          const params = objectParams(call.params, ["profileId", "submissionId"]);
          if (!params || !identifier(params["profileId"]) || !identifier(params["submissionId"]))
            return rpcError(call, -32602, "invalid parameters");
          const profileId = params["profileId"];
          const scope = {
            identity: sessionIdentity(stateDirectory, profileId),
            clientId: CLIENT_ID,
            submissionId: params["submissionId"],
          };
          const submission = await journal.readUserSubmission(scope.identity, scope.submissionId);
          return response(
            call,
            readSubmissionUsage({
              scope: submission?.scope ?? scope,
              profileId,
              submission,
              store: usageReceipts,
              classify: classifyUsageRequest,
            }),
          );
        }
        case "client.session.contributors.get": {
          const params = objectParams(call.params, ["profileId", "submissionId"]);
          if (!params || !identifier(params["profileId"]) || !identifier(params["submissionId"]))
            return rpcError(call, -32602, "invalid parameters");
          const profileId = params["profileId"];
          const scope = {
            identity: sessionIdentity(stateDirectory, profileId),
            clientId: CLIENT_ID,
            submissionId: params["submissionId"],
          };
          const submission = await journal.readUserSubmission(scope.identity, scope.submissionId);
          return response(
            call,
            readSubmissionContributors({
              scope: submission?.scope ?? scope,
              profileId,
              submission,
              store: contributorReceipts,
              classify: classifyUsageRequest,
            }),
          );
        }
        case "client.session.shell": {
          const params = objectParams(call.params, ["command", "addToContext"]);
          if (
            !params ||
            typeof params["command"] !== "string" ||
            typeof params["addToContext"] !== "boolean"
          )
            return rpcError(call, -32602, "invalid shell command");
          return response(call, await startUserShell(params["command"], params["addToContext"]));
        }
        case "client.session.shell.stop": {
          const running = userShellRun !== undefined;
          userShellRun?.controller.abort();
          return response(call, { status: running ? "stopping" : "idle" });
        }
        case "client.session.stop":
        case "client.session.stopAndContinue": {
          const target = stopTarget(call.params);
          if (!target) return rpcError(call, -32602, "invalid stop target");
          const active = activeTurns.get(target.submissionId);
          if (
            !active ||
            !sameHistoryIdentity(active.identity, target.identity) ||
            !sameExecution(active.execution, target.execution)
          ) {
            return rpcError(call, -32008, "stale runtime execution");
          }
          const startedStopping = await serializeQueue(async () => {
            if (call.method === "client.session.stopAndContinue")
              continueAfterStop.add(JSON.stringify(active.identity) + active.submissionId);
            return stopActiveTurn(active);
          });
          if (startedStopping) {
            const activeSnapshot = snapshotFor(
              active.session,
              profileCatalog,
              views,
              providers,
              active.connectionId,
              pendingApprovalSnapshot(),
              activeStopSnapshot(),
            );
            notify(active.sendFrame, "runtime.session.stop.state", { snapshot: activeSnapshot });
            notify(active.sendFrame, "runtime.command.stop.state", {
              activeStop: activeStopSnapshot() ?? null,
            });
            if (active.connectionId !== connectionId) {
              const callerSnapshot = snapshotFor(
                active.session,
                profileCatalog,
                views,
                providers,
                connectionId,
                pendingApprovalSnapshot(),
                activeStopSnapshot(),
              );
              notify(sendFrame, "runtime.session.stop.state", { snapshot: callerSnapshot });
              notify(sendFrame, "runtime.command.stop.state", {
                activeStop: activeStopSnapshot() ?? null,
              });
            }
          }
          return response(call, { status: "pending", ...target });
        }
        case "client.session.submit": {
          if (providers.length === 0)
            return rpcError(
              call,
              -32012,
              "no model provider is configured; request was not admitted",
            );
          const delegation = packageDelegations.get(
            isRecord(call.params) && typeof call.params["sequenceId"] === "string"
              ? call.params["sequenceId"]
              : "",
          );
          const current = delegation?.session ?? session;
          return serializeQueue(async () => {
            const params = objectParams(call.params, [
              "sequenceId",
              "payload",
              "selectionRevision",
            ]);
            const prior =
              params && identifier(params["sequenceId"])
                ? await journal.readSubmission({
                    identity: current.identity,
                    clientId: clientInstances.get(connectionId) ?? CLIENT_ID,
                    submissionId: params["sequenceId"],
                  })
                : undefined;
            const trusted = delegation?.selection ?? trustedSelection(current, connectionId);
            const approvalSettingsForRequest =
              delegation?.approvalSettings ?? commandApprovalOptionsFor(current.profile.id);
            if (!prior) {
              if (queueMode === "single-controller" && queueController !== trusted.clientId)
                return rpcError(call, -32006, "only the selected queue controller may enqueue");
              if (
                current.projection.submissions.filter((entry) => entry.terminal === null).length >=
                MAX_PROJECTION_ENTRIES
              )
                return rpcError(call, -32006, "session lifecycle capacity is full");
            }
            let untransferredLease: GenerationLease | undefined;
            let untransferredCustomization: (() => void) | undefined;
            submittingProfiles.push(current.profile.id);
            try {
              if (!prior) {
                try {
                  const profile =
                    delegation?.captured.profile.profile ??
                    profileCatalog.resolve(connectionId, current.profile.id);
                  const customization = resolvePluginCustomization(
                    profile,
                    options.pluginRoute?.dispatcher.discover(current.profile.id) ?? [],
                  );
                  if (customization.provider && !providerBindingFor(profile, providers))
                    throw new TypeError("selected provider binding is unavailable");
                } catch {
                  return rpcError(
                    call,
                    -32012,
                    "selected customization is unavailable; review profile selections before submitting",
                  );
                }
              }
              const submit = createClientSubmitHandler({
                runtime,
                trusted,
                ...(delegation
                  ? { captured: delegation.captured }
                  : {
                      resolveContext: async (attachments) => {
                        const files = await resolveAttachments(
                          workspaceDirectory,
                          attachments,
                          (path, text) =>
                            runToolsFor(journal)?.hars.attach(
                              current.identity.sessionId,
                              path,
                              text,
                            ) ?? "HAR queries are unavailable",
                          await addedRoots(),
                          stateDirectory,
                        );
                        if (!files.ok) return files;
                        const shell = userShell.pendingContext(current.identity.sessionId);
                        return {
                          ok: true,
                          blocks: [...files.blocks, ...shell.blocks],
                          markSent: shell.markSent,
                        };
                      },
                    }),
              });
              const admittedResult = await submit(frame);
              if (!admittedResult.response)
                return rpcError(call, -32602, "invalid session submission");
              const parsed = parseRpcEnvelope(admittedResult.response);
              if (parsed.kind !== "response" || "error" in parsed || !admittedResult.admitted)
                return admittedResult.response;
              const admitted = admittedResult.admitted;
              untransferredLease = admitted.admission.generationLease;
              const key = JSON.stringify(admitted.admission.scope);
              if (!queue.has(key)) {
                const preparedPlugins = prepareQueuedPlugins(admitted, current);
                const releaseCustomization = preparedPlugins.release;
                untransferredCustomization = releaseCustomization;
                const receipt = await journal.readQueue(admitted.admission.scope);
                if (!receipt) throw new Error("queue admission receipt unavailable");
                indexQueue(receipt);
                const capturedMcpTools =
                  selectMcpTools === undefined
                    ? mcpConnections.select(admitted.execution, receipt.enqueue.references)
                    : captureSelectedMcpTools(
                        selectMcpTools(
                          Object.freeze({
                            execution: Object.freeze({ ...admitted.execution }),
                            scope: Object.freeze({
                              ...admitted.admission.scope,
                              identity: Object.freeze({ ...admitted.admission.scope.identity }),
                            }),
                          }),
                        ),
                        [],
                        [],
                      );
                const capturedTools = [...(capturedMcpTools ?? []), ...preparedPlugins.tools];
                queue.set(key, {
                  profileId: current.profile.id,
                  releaseCustomization,
                  receipt,
                  resumeAfterStop:
                    queuePauses.get(pauseKey(admitted.admission.scope.identity))?.reason ===
                      "stopped" && !delegation,
                  ...(admitted.admission.generationLease
                    ? { lease: admitted.admission.generationLease }
                    : {}),
                  run: () =>
                    executeQueued(
                      current,
                      admitted,
                      connectionId,
                      fanout,
                      approvalSettingsForRequest,
                      capturedTools,
                      packageDelegations.get(admitted.admission.scope.submissionId)?.signal,
                    ).finally(() => {
                      releaseCustomization?.();
                      packageSubmissions.get(admitted.admission.scope.submissionId)?.settle();
                      packageDelegations.get(admitted.admission.scope.submissionId)?.settle();
                      channelSubmissions.get(admitted.admission.scope.submissionId)?.();
                    }),
                });
                untransferredLease = undefined;
                untransferredCustomization = undefined;
                if (pluginLifecycleActive) pluginOwners.set(key, admitted);
                pluginEvent(admitted, "run.admitted", "pending");
                pluginEvent(
                  admitted,
                  "message.admitted",
                  "pending",
                  admitted.admission.scope.submissionId,
                );
                appendEvent(
                  current,
                  {
                    kind: "submission.accepted",
                    submissionId: admitted.admission.scope.submissionId,
                    clientId: admitted.admission.scope.clientId,
                    disposition: "queued",
                    execution: executionOf(admitted),
                  },
                  fanout,
                );
                publishQueue();
              }
              promoteQueue();
              return admittedResult.response;
            } catch {
              untransferredLease?.release();
              untransferredCustomization?.();
              return rpcError(
                call,
                -32009,
                "runtime could not complete the admitted request; inspect saved status before retrying",
              );
            } finally {
              submittingProfiles.splice(submittingProfiles.indexOf(current.profile.id), 1);
            }
          });
        }
        default:
          return rpcError(call, -32601, "method not found");
      }
    } catch (error) {
      if (error instanceof McpHttpConnectionError) return rpcError(call, -32010, error.message);
      if (error instanceof SavedPluginReconciliationError || error instanceof PluginLimitError)
        return rpcError(call, -32010, error.message);
      return rpcError(
        call,
        -32010,
        "private runtime request failed without changing caller authority",
      );
    }
  };

  const dispatch = (
    frame: Uint8Array,
    principal: PrivateLocalPrincipal,
    sendFrame: (frame: Uint8Array) => boolean,
    connectionId: string,
  ): Promise<Uint8Array | undefined> => {
    try {
      const envelope = parseRpcEnvelope(frame);
      // Quit joins admitted dispatches; it must not join its own response.
      if (envelope.kind === "request" && envelope.method === "client.runtime.quit")
        return dispatchCore(frame, principal, sendFrame, connectionId);
    } catch {
      return dispatchCore(frame, principal, sendFrame, connectionId);
    }
    let configuration: { profileId: string; before: string; project: string } | undefined;
    if (pluginLifecycleActive && (portable || options.pluginRoute?.events.hasConsumers)) {
      try {
        const call = parseRpcEnvelope(frame);
        if (call.kind === "request" && /^client\.(profile|skills|mcp)\./u.test(call.method)) {
          const profileId =
            isRecord(call.params) && typeof call.params["profileId"] === "string"
              ? call.params["profileId"]
              : session.profile.id;
          configuration = {
            profileId,
            before: JSON.stringify(profileCatalog.admit(connectionId, profileId)),
            project: JSON.stringify([
              skillSettingsStore.read().revision,
              mcpSettingsStore.read().revision,
            ]),
          };
        }
      } catch {
        /* Invalid input has no committed configuration transition. */
      }
    }
    let release!: () => void;
    const settled = new Promise<void>((resolveSettled) => {
      release = resolveSettled;
    });
    activeDispatches.add(settled);
    updateIdle();
    return dispatchCore(frame, principal, sendFrame, connectionId)
      .then((result) => {
        if (configuration) {
          const captured = profileCatalog.admit(connectionId, configuration.profileId);
          const project = JSON.stringify([
            skillSettingsStore.read().revision,
            mcpSettingsStore.read().revision,
          ]);
          const changed = configuration.before !== JSON.stringify(captured);
          if (captured.status === "admitted" && (changed || configuration.project !== project)) {
            portable?.changed();
            if (!options.pluginRoute?.events.hasConsumers) return result;
            const configRevision = `sha256:${digest(
              JSON.stringify([
                configuration.profileId,
                captured.snapshot.revisions,
                captured.snapshot.profile.sections,
                skillSettingsStore.read().revision,
                workspaceIdentity,
              ]),
            )}`;
            const origin = {
              profileId: configuration.profileId,
              configRevision,
              submissionId: null,
            };
            for (const phase of [
              ...(changed ? ["config.changed" as const] : []),
              ...(configuration.project !== project ? ["project.changed" as const] : []),
            ]) {
              committedPluginEvents.push({
                origin,
                admittedConfig: controlValue(captured.snapshot) as PluginHostJson,
                event: {
                  phase,
                  eventId: randomUUID(),
                  revision: configRevision,
                  outcome: "completed",
                  relatedId: null,
                  subject: { kind: "none" },
                  context:
                    phase === "project.changed"
                      ? {
                          kind: "project",
                          runtimeId: session.identity.runtimeId,
                          profileId: configuration.profileId,
                          configRevision,
                          projectId: workspaceIdentity,
                        }
                      : {
                          kind: "configuration",
                          runtimeId: session.identity.runtimeId,
                          profileId: configuration.profileId,
                          configRevision,
                        },
                },
              });
            }
            publishPluginEvents();
          }
        }
        return result;
      })
      .finally(() => {
        activeDispatches.delete(settled);
        release();
        updateIdle();
      });
  };

  function finishTurn(
    current: SessionContext,
    admitted: NonNullable<
      Awaited<ReturnType<ReturnType<typeof createClientSubmitHandler>>>["admitted"]
    >,
    execution: SessionContext["execution"],
    outcome: "completed" | "failed" | "cancelled",
    text: string | undefined,
    sendFrame: (frame: Uint8Array) => boolean,
    connectionId: string,
    outcomeUnknown = false,
  ): void {
    const submissionId = admitted.admission.scope.submissionId;
    appendEvent(
      current,
      {
        kind: "submission.terminal",
        clientId: admitted.admission.scope.clientId,
        submissionId,
        outcome,
      },
      sendFrame,
    );
    appendEvent(current, { kind: "stream.completed", execution }, sendFrame);
    if (outcome === "cancelled")
      pluginEvent(admitted, "run.stopped", outcomeUnknown ? "unknown" : "cancelled");
    pluginEvent(admitted, "run.settled", outcomeUnknown ? "unknown" : outcome);
    const nextExecution = Object.freeze({
      profileId: current.profile.id,
      runId: randomUUID(),
      generation: randomUUID(),
      configRevision: `sha256:${digest(current.profile.revision)}`,
    });
    const nextReadyId = `ready-${randomUUID()}`;
    appendEvent(
      current,
      {
        kind: "submission.accepted",
        submissionId: nextReadyId,
        clientId: CLIENT_ID,
        disposition: "started",
        execution: nextExecution,
      },
      sendFrame,
    );
    Object.defineProperty(current, "execution", { value: nextExecution });
    Object.defineProperty(current, "readyId", { value: nextReadyId });
    notify(sendFrame, "runtime.session.terminal", {
      identity: current.identity,
      submissionId,
      execution,
      status: outcome === "cancelled" ? "stopped" : outcome,
      ...(text === undefined ? {} : { text }),
      ...(outcomeUnknown ? { outcomeUnknown: true } : {}),
      snapshot: snapshotFor(
        current,
        profileCatalog,
        views,
        providers,
        connectionId,
        pendingApprovalSnapshot(),
        activeStopSnapshot(),
      ),
    });
  }

  try {
    service = await startPrivateLocalService({
      stateDirectory,
      workspaceDirectory,
      onOwnershipAcquired: () =>
        serializeQueue(async () => {
          await restoreQueue();
          for (const { receipt } of queue.values())
            for (const approval of await journal.readApprovals(receipt.scope))
              committedApprovals.set(approval.approvalId, approval);
          await originalCollector.collect();
        }),
      dispatch,
      onConnectionAuthenticated: connectionAuthenticated,
      onUserNoticeChannel: (connectionId, sendNotice) => {
        savedNoticeChannels.set(connectionId, sendNotice);
      },
      onConnectionClosed: (connectionId, principal) => {
        accounts.auth.cancelOwner(connectionId);
        connectionClosed(connectionId, principal);
      },
      onConnectionSettled: (connectionId) => {
        // Login transactions belong to this authenticated UI connection only.
        savedSubscribers.delete(connectionId);
        savedNoticeChannels.delete(connectionId);
        profileCatalog.releaseClientDrafts(connectionId);
      },
    });
  } catch (error) {
    releaseChildOwner?.();
    await originalCollector.close().catch(() => undefined);
    await journal.close().catch(() => undefined);
    throw error;
  }
  let retentionPending: Promise<unknown> = Promise.resolve();
  const retentionTimer = setInterval(() => {
    retentionPending = serializeQueue(() => originalCollector.collect()).catch((error: unknown) => {
      process.emitWarning(`Original retention failed: ${String(error)}`);
    });
  }, 60_000);
  retentionTimer.unref();

  return {
    socketPath: service.socketPath,
    credentialPaths: service.credentialPaths,
    waitForIdle(): Promise<void> {
      if (idleWait) throw new Error("idle shutdown is already being watched");
      return new Promise<void>((resolveIdle) => {
        idleWait = { timeoutMs: idleTimeoutMs, resolve: resolveIdle };
        updateIdle();
      });
    },
    openWakeSession() {
      const connectionId = `runtime-wake-${randomUUID()}`;
      const listeners = new Set<(frame: Uint8Array) => void>();
      const send = (frame: Uint8Array): boolean => {
        for (const listener of listeners) listener(frame);
        return true;
      };
      savedNoticeChannels.set(connectionId, send);
      savedSubscribers.add(connectionId);
      return {
        identity: () => session.identity as unknown as PublicIdentity,
        profileId: () => session.profile.id,
        onReady(listener) {
          pluginReadyListeners.add(listener);
          return () => void pluginReadyListeners.delete(listener);
        },
        connection: {
          async sendFrame(frame) {
            const reply = await dispatch(frame, "user", send, connectionId);
            if (reply === undefined) throw new Error("the runtime gave no reply");
            return reply;
          },
          onFrame(listener) {
            listeners.add(listener);
            return () => void listeners.delete(listener);
          },
          async close() {
            listeners.clear();
            connectionClosed(connectionId, "user");
          },
        },
      };
    },
    stopActiveWork: stopAllWork,
    async waitForActiveDispatches(): Promise<void> {
      closing = true;
      cancelMcpConnectionRequests();
      updateIdle();
      for (const controller of modelCatalogueControllers) controller.abort();
      clearInterval(retentionTimer);
      await retentionPending;
      await originalCollector.close();
      clearDetachTimer();
      while (activeDispatches.size > 0) await Promise.all(activeDispatches);
      await service?.waitForActiveDispatches();
    },
    async close(): Promise<void> {
      if (!service) return;
      closing = true;
      cancelMcpConnectionRequests();
      updateIdle();
      await runTools.jobs.cancelAll();
      for (const consent of consentPrompts) consent.abort();
      accounts.auth.close();
      mcpOAuth.close();
      await mcpConnections.close();
      clearInterval(retentionTimer);
      await retentionPending;
      await originalCollector.close();
      for (const controller of modelCatalogueControllers) controller.abort();
      clearDetachTimer();
      await service.waitForActiveDispatches("client.provider.models.list");
      await service.close();
      for (const sessionId of pluginSessions.keys())
        sessionPluginEvent(sessionId, "session.closed");
      pluginSessions.clear();
      service = undefined;
      for (const entry of queue.values()) {
        entry.lease?.release();
        entry.releaseCustomization?.();
      }
      releaseChildOwner?.();
      for (const pending of pendingPluginApprovals.values()) pending.settle(false);
      await managedPlugins?.close();
      await journal.close();
    },
  };
}

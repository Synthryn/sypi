import type { StoredBytes } from "../../artifacts/output-spool.ts";
import type { TurnRows } from "./history-tools.ts";
import type { UsageObservation } from "../../usage/reported.ts";
import type { UsagePoller } from "../usage-poller.ts";
import type { WorkspaceContext } from "./workspace-context.ts";
import type { FolderOwners } from "./folder-owners.ts";
import type { ConversationScope, ToolCard } from "../../storage/conversation.ts";
import type { McpClientPolicy } from "../../mcp/client-policy.ts";
import { type PluginConsentTarget } from "../../plugins/dispatch-effects.ts";
import type { HostScope } from "../../plugins/dispatch.ts";
import type { PluginManifest } from "../../../../protocol/src/schemas/plugin-manifest.ts";
import type { SessionHistoryPages } from "../../sessions/history-pages.ts";
import type { McpOAuth } from "../../mcp/oauth.ts";
import type { McpCredentials } from "../../mcp/credentials.ts";
import type { NetworkSecrets } from "../../plugins/backends/network-secrets.ts";
import type { PluginSecrets } from "../../plugins/backends/plugin-secrets.ts";
import type {
  ModelControls,
  ModelRole,
  RequestTuning,
} from "../../../../protocol/src/model-controls.ts";
import type {
  ChildModelRef,
  HostChildWork,
  ChildWorkSnapshot,
} from "../../../../protocol/src/child-work-contract.ts";
import type { RuntimeChildWork } from "../../sessions/child-work.ts";
import type { ChildWorktrees, ChildWorktreeLeftover } from "../../sessions/child-worktree.ts";
import type { ChildSettings } from "./child-work-policy.ts";
import type { ProviderPermits } from "../../sessions/provider-permits.ts";
import type { AccountAffinity } from "./account-routing.ts";
import type { ModelFallbackState } from "../../sessions/provider-fallback.ts";
import type {
  StreamStallPolicy,
  TransientRetryPolicy,
} from "../../providers/_shared/transient-retry.ts";
import type { QuitChoice } from "../quit-settings.ts";
import type { ProviderAccounts } from "../provider-accounts.ts";
import type { PluginSlotSelection } from "../../../../protocol/src/plugin-customization-contract.ts";
import type { SelectedModelTool, SelectedPluginTool } from "../../plugins/tools.ts";
import type { createGrantRoutes, GrantService } from "../grants.ts";
import type { CommandAction } from "../../commands/command-review.ts";
import type { HostToolRegistry } from "../../host-tools/registry.ts";
import type { SelectedMcpTool } from "../../agent/file-turn-core.ts";
import type { RunTools } from "../../agent/run-tools.ts";
import type { Redactor } from "../../redaction/redactor.ts";
import type { ApprovalReviews } from "../approval-review.ts";
import type { createPluginRuntime } from "../../plugins/runtime.ts";
import type { PrivateNetworkDestinations } from "../../plugins/backends/destinations.ts";
import type { McpConsentTarget } from "../../mcp/tool-consent.ts";
import type { McpContextConsentTarget } from "../../mcp/context-consent.ts";
import type { ContributorReceiptStore } from "../../storage/contributor-receipts.ts";
import type { ToolTimingStore } from "../../storage/tool-timings.ts";
import type { UsageReceiptStore } from "../../storage/usage-receipts.ts";
import type { createChildUsage } from "../../usage/child-usage.ts";
import type { McpSettingsStore } from "../../mcp/settings.ts";
import type { AcpMcpSessions } from "../../mcp/acp-passthrough.ts";
import type { McpBudget, McpConnectionRuntime } from "../../mcp/connection-runtime.ts";
import type { RuntimeSubmissionAdmission } from "../../sessions/admission.ts";
import type { EventHistoryIdentity } from "../../../../protocol/src/event-contract.ts";
import type { RecordedTurn } from "../../sessions/recorded-turns.ts";
import type { QueuePolicy, WholeQueue } from "./queue-folders.ts";
import type { RpcEnvelope } from "../../../../protocol/src/rpc-envelope.ts";
import type { ControlObject, ControlValue } from "../../../../protocol/src/session-contract.ts";
import type { ProfileAdmissionSnapshot } from "../../profiles/drafts/types.ts";
import type {
  openPrivateProfileCatalog,
  PrivateProfileCatalog,
} from "../../profiles/private-store.ts";
import type { ResolvedProfile } from "../../profiles/resolve.ts";
import type { PrivateLocalPrincipal, PrivateLocalService } from "../local-service.ts";
import type {
  PrivateJournal,
  JournalQueueReceipt,
  JournalScope,
  JournalApprovalReceipt,
} from "../../storage/journal.ts";
import type { SessionViewStore } from "../../storage/session-views.ts";
import type {
  RuntimeFileExecutionOwner,
  CapturedSubmissionConfiguration,
} from "../../sessions/file-execution.ts";
import type { SkillSettingsStore } from "../../skills/settings.ts";
import type {
  RuntimeCommandExecutionOwner,
  RuntimeCommandApprovalPrompt,
  RuntimeCommandSettingsSummary,
  RuntimeCommandApprovalOptions,
} from "../../sessions/command-execution.ts";
import type {
  createClientSubmitHandler,
  TrustedClientSubmitContext,
} from "../../sessions/client-submit.ts";
import type { EditFormatPolicy } from "../../tools/edit-formats/index.ts";
import type { UserShellLog } from "../../sessions/user-shell.ts";
import type { createRuntimeClientPeer } from "../../sessions/client-turn-peer.ts";
import type {
  ManagedFileApprovalRequest,
  ManagedFileWriteApprovalRequest,
} from "../../tools/managed-files/types.ts";

import type { CommittedPluginEvent } from "../../plugins/hooks.ts";
import type { GenerationLease } from "../../plugins/generations.ts";
import type { EffectBackendContext } from "../../plugins/effects.ts";
import type {
  PluginObserverPhase,
  PluginObserverInput,
  PluginModelUsage,
  PluginCommittedMessage,
  PluginToolFinish,
} from "../../../../protocol/src/plugin-hooks-contract.ts";
import type { PluginHostJson } from "../../../../protocol/src/plugin-host-contract.ts";
import type { AttachmentContributions } from "../plugin-contributions.ts";
import type { InstalledPlugins } from "../plugin-management.ts";
import type { ContextReadback, CompactionChoice } from "../../context/compaction.ts";
import type { PruneReport, PruneRequest } from "../../context/prune.ts";
import type { CommandApprovalMode } from "../../commands/command-approval.ts";
import type {
  PrivateRuntimeApplicationOptions,
  PrivateRuntimeProvider,
  PrivateRuntimeSnapshot,
  PrivateRuntimeApproval,
  PrivateRuntimeCommandApproval,
  PrivateRuntimeApprovalOperation,
} from "./types.ts";
import type {
  SessionContext,
  ActiveTurn,
  McpContextOperationOwner,
  ChangeNotifyingMap,
  PendingApproval,
  PendingCommandApproval,
  ManagedFileApprovalDecision,
} from "./runtime-state.ts";
import type { Admitted } from "./queued-execution.ts";

/** What one client window shows. Its profile is always `session.profile.id`. */
export interface WindowContext {
  readonly session: SessionContext;
  /** New each time the window enters a session, so a read started before can tell it was left. */
  readonly generation: number;
  /** The folder the window's first open named; unset, the window works in the launch folder. */
  readonly workspace: WorkspaceContext | undefined;
}

/**
 * Everything the runtime application's stages and request handlers share. `startPrivateRuntimeApplication`
 * creates the object and runs each install stage in order; every member is assigned by the stage named
 * in the comment above it.
 */
export interface RuntimeContext {
  // bootstrap.ts
  options: PrivateRuntimeApplicationOptions;
  idleTimeoutMs: number;
  selectMcpTools:
    | ((
        context: Parameters<
          NonNullable<Parameters<typeof createRuntimeClientPeer>[0]["selectMcpTools"]>
        >[0],
      ) => readonly SelectedMcpTool[])
    | undefined;
  filePolicy: Readonly<{
    grants: readonly Readonly<{
      id: string;
      directory: string;
      operations: readonly ("edit" | "read" | "write")[];
    }>[];
  }>;
  fileGrantIds: Set<string>;
  revokedFileGrantIds: Set<string>;
  /** Configured command sources the user revoked during this runtime; a folder built later starts with them revoked. */
  revokedCommandSources: Set<string>;
  detachSettings: { behavior: "continue" | "stop"; graceMs: number };
  providers: PrivateRuntimeProvider[];
  stateDirectory: string;
  workspaceDirectory: string;
  quitSettings: { read: () => QuitChoice; write(choice: QuitChoice): void };
  accounts: ProviderAccounts;
  /** Re-reads each account's usage on the policy's cadence. */
  usage: UsagePoller;
  redactor: Redactor;
  workspaceIdentity: string;
  /** The folder the runtime was started in. */
  launchWorkspace: WorkspaceContext;
  /** Every folder a window has opened, by identity, the launch folder included. */
  workspaces: Map<string, WorkspaceContext>;
  /** Each folder's owners, by identity; the launch folder's are set at startup, others on first use. */
  folderOwners: Map<string, Promise<FolderOwners>>;
  cliSkillSelection: readonly string[] | undefined;
  skillSettingsStore: SkillSettingsStore;
  mcpSettingsStore: McpSettingsStore;
  profileCatalog: PrivateProfileCatalog;
  updateAccountBindings: () => void;
  generatedConversationProfiles: Set<string>;
  savedEpoch: `${string}-${string}-${string}-${string}-${string}`;
  reportFailure: (what: string, error: unknown) => void;
  savedSequence: number;
  savedNoticeChannels: Map<string, (frame: Uint8Array) => boolean>;
  savedSubscribers: Set<string>;
  portable: AttachmentContributions | undefined;
  publishSavedChange: () => void;
  profileSelection: { read(): string | undefined; remember(profileId: string): void };
  workspaceDirectories: { read(): readonly string[]; write(directories: readonly string[]): void };
  rememberedProfileId: string | undefined;
  onboarding: PrivateRuntimeSnapshot["onboarding"];
  /** The profile the runtime starts on; afterwards every window carries its own. */
  startupProfileId: string;
  views: SessionViewStore;
  contributorReceipts: ContributorReceiptStore | undefined;
  usageReceipts: UsageReceiptStore | undefined;
  /** How long each tool call ran, kept for reloaded transcripts. */
  toolTimings: ToolTimingStore | undefined;
  journal: PrivateJournal;

  // transcript-window.ts
  runTools: RunTools;
  /** Tools that connected programs offer the model, by connection. */
  hostTools: HostToolRegistry;
  noteAllowance: (identity: EventHistoryIdentity, profileId: string, summary: string) => void;
  consentPrompts: Map<AbortController, EventHistoryIdentity>;
  userShell: UserShellLog;
  /** The reply text so far of each running turn, by `assistantDisplayKey`. */
  partialReplies: Map<string, string>;
  childEntries: (childRunId: string) => Promise<PrivateRuntimeSnapshot["transcript"] | undefined>;
  toolCards: (scope: ConversationScope) => Promise<ReadonlyMap<string, ToolCard>>;
  turnRows: (scope: ConversationScope) => Promise<TurnRows>;
  recordedTurns: (identity: EventHistoryIdentity) => Promise<readonly RecordedTurn[]>;
  refreshAssistantWindow: (current: SessionContext) => Promise<void>;
  /** `ending`: the turn is about to be saved, so its closing reply is left to the saved view. */
  refreshRunningWindow: (current: SessionContext, ending?: boolean) => Promise<void>;
  snapshotFor: (
    session: SessionContext,
    catalog: ReturnType<typeof openPrivateProfileCatalog>,
    viewStore: SessionViewStore,
    configuredProviders: readonly PrivateRuntimeProvider[],
    profileDraftClientId: string,
    pendingApproval?: PrivateRuntimeApproval,
    activeStop?: PrivateRuntimeSnapshot["activeStop"],
  ) => PrivateRuntimeSnapshot;

  // shared-state.ts
  activeDispatches: Set<Promise<void>>;
  turnDispatches: Set<Promise<void>>;
  activeTurns: Map<string, ActiveTurn>;
  sideAsks: Map<string, AbortController>;
  sessions: Map<string, SessionContext>;
  clientInstances: Map<string, string>;
  queue: Map<
    string,
    {
      profileId?: string;
      receipt: JournalQueueReceipt;
      resumeAfterStop?: boolean;
      run?: () => Promise<void>;
      lease?: GenerationLease;
      releaseCustomization?: () => void;
      forget?: () => void;
    }
  >;
  /** The hosts of each submission between request and queue entry; they must stay. */
  submitting: HostScope[];
  visibleQueue: Map<string, JournalQueueReceipt>;
  recentTerminal: Map<string, JournalQueueReceipt>;
  childSnapshots: Map<string, ChildWorkSnapshot>;
  childIntents: Map<string, string>;
  /** When each running child began and the tool it runs now, by the child's session ID. */
  childProgress: Map<string, { startedAtMs: number; tool?: string }>;
  /** Each user window's last request and the session it last attached, by connection ID. */
  clientActivity: Map<string, { sessionId: string | undefined; lastActiveMs: number }>;
  /** The sessions each connection created or opened, by connection ID: the ones it may attach ACP MCP servers to. */
  openedSessions: Map<string, Set<string>>;
  /** Every private session's id, and the runs and sessions started from one, to that session's id. */
  privateWork: Map<string, string>;
  /** Connections of a client from before `NAMES_SESSION`. */
  olderClients: Set<string>;
  /** Which folders each client instance opened, as `<client>\n<folder identity>`. */
  clientFolders: Set<string>;
  /** The private sessions a window left, with when. */
  leftPrivate: Map<string, number>;
  /** The last deletion or opening of a session; the next one waits for it (`inTurn`). */
  sessionMoves: Promise<void>;
  childUsage: ReturnType<typeof createChildUsage>;
  indexQueue: (receipt: JournalQueueReceipt) => void;
  restoreQueue: () => Promise<void>;
  mcpContextOperations: Map<string, McpContextOperationOwner>;
  retentionSettingsPath: string;
  originalCollector: { collect(): Promise<number>; close: () => Promise<void> };
  queueEpoch: `${string}-${string}-${string}-${string}-${string}`;
  queueCursor: bigint;
  queuePauses: Map<
    string,
    { readonly identity: EventHistoryIdentity; readonly reason: "stopped" | "blocked" }
  >;
  pauseSession: (identity: EventHistoryIdentity, reason: "stopped" | "blocked") => void;
  pauseAllSessions: () => void;
  /** Each folder's enqueue policy; a folder without one runs first come, first served. */
  queuePolicies: Map<string, QueuePolicy>;
  queueBusy: boolean;
  continueAfterStop: Set<string>;
  /** The client each turn that no person sent works for, by its submission. */
  wokenFor: Map<string, string>;
  arbitration: Promise<void>;
  queueLocked: boolean;
  committedPluginEvents: CommittedPluginEvent[];
  pluginOwners: Map<string, Admitted>;
  pluginSessions: Map<
    string,
    {
      origin: CommittedPluginEvent["origin"];
      admittedConfig: PluginHostJson;
      context: Extract<PluginObserverInput["context"], { kind: "session" }>;
      /** The folder the session works in, read when the session was first seen. */
      workspaceIdentity: string;
    }
  >;
  pluginAttachments: Map<string, Set<string>>;
  admitPluginConfig: (
    connectionId: string,
    profileId: string,
  ) =>
    | { readonly status: "admitted"; readonly snapshot: ProfileAdmissionSnapshot }
    | { readonly status: "conflict"; readonly changedProfileIds: readonly string[] }
    | { readonly status: "invalid"; readonly error: string };
  pluginConfigRevision: (connectionId: string, profileId: string) => string;
  pluginLayout: (
    connectionId: string,
    profileId: string,
  ) => ControlValue & readonly PluginSlotSelection[];

  // plugin-hosting.ts
  durableJournal: PrivateJournal;
  pluginLifecycleActive: boolean;
  /** Set by the trusted client's policy: no network destination of a plugin is reached while true. */
  offline: boolean;
  networkDestinations: PrivateNetworkDestinations;
  setProfilePackage: (
    profileId: string,
    origin: string,
    packageId: string,
    enabled: boolean | null,
    captureRestore?: (restore: () => void) => void,
    manifest?: PluginManifest,
  ) => void;
  installedForProfile: (profileId: string, folderIdentity?: string) => InstalledPlugins;
  networkSecrets: NetworkSecrets;
  pluginSecrets: PluginSecrets;
  channelSubmissions: Map<string, () => void>;
  pluginReadyListeners: Set<() => void>;
  managedPlugins: ReturnType<typeof createPluginRuntime> | undefined;

  // plugin-sessions.ts
  reconcilePluginHosts: () => Promise<void>;
  persistedProfileChanged: () => Promise<void>;
  /** `persistedProfileChanged` for session lifecycle requests: hosts follow in the background and a refused reconciliation is reported, not thrown. */
  sessionProfileChanged: () => Promise<void>;
  /** `reconcilePluginHosts` in the background: returns at once; a refused reconciliation is reported. */
  reconcileSessionHosts: () => Promise<void>;
  /** Resolves once the background pass of `reconcileSessionHosts` (if one runs) has ended. */
  settleSessionHosts: () => Promise<void>;
  copyPluginGrants: (sourceId: string, copyId: string) => Promise<void>;
  applyBinding: (
    connectionId: string,
    profileId: string,
    credentialReference: string,
    modelReference: string,
    binding: PrivateRuntimeProvider,
    controls: ModelControls,
  ) => boolean;
  sessionPluginEvent: (
    sessionId: string,
    phase:
      | "session.opened"
      | "session.attached"
      | "session.detached"
      | "session.closed"
      | "session.deleted",
  ) => void;
  trackSessionAttachment: (connectionId: string, sessionId: string, encoded: RpcEnvelope) => void;
  /** Reads a session's unfinished submissions once, so its snapshot can say what a restart interrupted. */
  loadSessionRecovery: (identity: EventHistoryIdentity) => Promise<void>;
  rememberSession: (current: SessionContext) => void;
  /**
   * A session homed on `profileId` that is not private: one a window shows when there is one, else the
   * latest remembered.
   */
  sessionOfProfile: (profileId: string) => SessionContext | undefined;
  /** Each connection's own session; a connection without one starts on `seed`. */
  windows: Map<string, WindowContext>;
  /** The connection's window; a connection that is not attached (internal, or closed) gets `seed`, unkept. */
  windowOf: (connectionId: string) => WindowContext;
  /** Moves the connection's window to `session`; kept only while the connection is attached. */
  enterWindow: (connectionId: string, session: SessionContext) => WindowContext;
  /** Binds the connection's window to `workspace`; kept only while the connection is attached. */
  bindWindow: (connectionId: string, workspace: WorkspaceContext) => void;
  /** Told each time a person's window enters a session or binds its folder. */
  windowListeners: Set<(window: WindowContext) => void>;
  /** The folder a request from the connection works in. */
  workspaceOf: (connectionId: string) => WorkspaceContext;
  /** Whether the connection is authenticated and not yet closed. */
  isAttached: (connectionId: string) => boolean;
  /** Whether `seed` or any open window shows `current`. */
  isShown: (current: SessionContext) => boolean;
  /** `seed` and every window's session, once each. */
  shownSessions: () => ReadonlySet<SessionContext>;
  publishPluginEvents: () => void;
  pluginEvent: (
    admitted: Admitted,
    phase: PluginObserverPhase,
    outcome: PluginObserverInput["outcome"],
    relatedId?: string | null,
    revision?: string,
    usage?: PluginModelUsage,
    message?: PluginCommittedMessage,
    tool?: PluginToolFinish,
  ) => void;
  setPluginLifecycle: (active: boolean) => void;

  // queue.ts
  queueFollowers: Set<string>;
  committedApprovals: Map<string, JournalApprovalReceipt>;
  approvalRecords: ChangeNotifyingMap<
    string,
    {
      readonly scope: JournalScope;
      readonly session: SessionContext;
      readonly execution: SessionContext["execution"];
      readonly target: ControlValue;
      readonly settle: (decision: JournalApprovalReceipt["decision"]) => void;
      receipt?: JournalApprovalReceipt;
      /** Settles once the decision being saved is saved and told, or could not be. */
      saving?: Promise<JournalApprovalReceipt>;
    }
  >;
  queueReplay: { cursor: string; snapshot: WholeQueue }[];
  serializeQueue: <T>(operation: () => Promise<T>) => Promise<T>;
  queueSnapshot: (connectionId: string) => NonNullable<PrivateRuntimeSnapshot["queue"]>;
  /** A queue change as the window on `connectionId` may see it. */
  queueFrame: (snapshot: WholeQueue, connectionId: string) => Uint8Array;
  fanout: (frame: Uint8Array) => boolean;
  /** `fanout` for what a run in this session reports, whether or not the frame names the session. */
  fanoutOf: (sessionId: string) => (frame: Uint8Array) => boolean;
  publishQueue: () => void;
  trustedSelection: (
    current: SessionContext,
    connectionId: string,
  ) => {
    identity: EventHistoryIdentity;
    clientId: string;
    profileDraftClientId: string;
    execution: {
      readonly profileId: string;
      readonly runId: string;
      readonly generation: string;
      readonly configRevision: string;
    };
    selectionRevision: string;
    selectionReferences: {
      workspace: string;
      skills: string;
      commandApproval: string;
      providerBinding: string;
    };
  };
  selectionToken: (profileId: string, connectionId: string) => string;
  promoteQueue: () => void;
  /** Whether a pause of its session keeps this queued message from starting. */
  heldByPause: (entry: { receipt: JournalQueueReceipt; resumeAfterStop?: boolean }) => boolean;
  commitApproval: (
    approvalId: string,
    target: ControlValue,
    decision: JournalApprovalReceipt["decision"],
  ) => Promise<JournalApprovalReceipt>;

  // consent.ts
  pendingApprovals: Map<string, PendingApproval>;
  approvalReviews: ApprovalReviews;
  pendingCommandApprovals: Map<string, PendingCommandApproval>;
  commandConsentActions: Map<string, CommandAction>;
  /** The session whose run asked for each waiting command approval. */
  commandConsentSessions: Map<string, string>;
  /** What the person said when denying a pending command approval, by approval id; the model reads it as the reason. */
  commandDenialNotes: Map<string, string>;
  sessionCommandGrants: Set<string>;
  /** MCP approvals waiting on a person, with the folder whose grants a reusable answer goes to. */
  pendingMcpApprovals: Map<
    string,
    { readonly target: McpConsentTarget | McpContextConsentTarget; readonly folder: FolderOwners }
  >;
  pendingPluginApprovals: Map<
    string,
    { target: PluginConsentTarget; settle(approved: boolean, byPerson?: boolean): void }
  >;
  requestPluginConsent: (
    target: PluginConsentTarget,
    context: EffectBackendContext,
  ) => Promise<boolean>;
  legacyProfileId: string;
  grantService: GrantService;
  starterProfiles: Map<string, "General" | "Planning" | "Review">;
  grantRoutes: ReturnType<typeof createGrantRoutes>;
  contextControl: {
    state: (sessionId: string) => ContextReadback | null;
    reported(sessionId: string, call: UsageObservation["call"]): void;
    stageManual(sessionId: string, instructions: string, method?: "shake"): void;
    unstageManual: (sessionId: string) => boolean;
    prune(
      sessionId: string,
      request: PruneRequest | { readonly mode: "restore"; readonly effectIds?: readonly string[] },
      dryRun: boolean,
    ): Promise<PruneReport | { readonly mode: "restore"; readonly restored: readonly string[] }>;
    decide(target: unknown, choice: unknown): CompactionChoice;
  };
  approvalChannels: Map<
    string,
    { readonly sendFrame: (frame: Uint8Array) => boolean; readonly signal: AbortSignal }
  >;
  commandApprovalChannels: Map<
    string,
    {
      readonly sendFrame: (frame: Uint8Array) => boolean;
      readonly signal: AbortSignal;
      readonly scope: JournalScope;
    }
  >;
  commandExecution: RuntimeCommandExecutionOwner;
  commandModes: Map<string, CommandApprovalMode | undefined>;
  commandApprovalOptionsFor: (profileId: string) => RuntimeCommandApprovalOptions;
  commandApprovalSettingsSnapshot: (profileId: string) => RuntimeCommandSettingsSummary;
  pendingApprovalSnapshot: (connectionId: string) => PrivateRuntimeApproval | undefined;
  pendingCommandApprovalSnapshot: (
    connectionId: string,
  ) => PrivateRuntimeCommandApproval | undefined;
  fileApprovalCeiling: (
    target: Pick<
      ManagedFileApprovalRequest,
      "grantId" | "resourcePath" | "ceilingGrantId" | "workspaceRoot" | "addedRoot"
    >,
    operation: PrivateRuntimeApprovalOperation,
    folder: string,
  ) => string | undefined;
  addedRoots: () => Promise<readonly string[]>;
  requestApproval: (
    target: ManagedFileApprovalRequest | ManagedFileWriteApprovalRequest,
    operation: PrivateRuntimeApprovalOperation,
    folder: string,
    signal?: AbortSignal,
  ) => Promise<ManagedFileApprovalDecision | undefined>;
  mcpConnectionRequests: Map<string, Set<AbortController>>;
  cancelMcpConnectionRequests: (connectionId?: string) => void;
  mcpCommandOperations: Map<
    string,
    Pick<ActiveTurn, "execution" | "session" | "submissionId"> & {
      /** The session the person ran it from; `session` is a control record the run owns. */
      readonly sessionId: string;
    }
  >;
  /** Asks about a command a run in `folder` (the launch folder when omitted) wants to run. */
  requestCommandApproval: (
    prompt: RuntimeCommandApprovalPrompt,
    consentAction: CommandAction,
    folder?: string,
  ) => Promise<{
    readonly status: "approved" | "denied";
    readonly binding: string;
    readonly approvalId?: string;
  }>;

  // mcp-connections.ts
  mcpAdmission: RuntimeSubmissionAdmission;
  mcpCredentials: McpCredentials;
  mcpOAuth: McpOAuth;
  /** The launch folder's MCP connections. */
  mcpConnections: McpConnectionRuntime;
  /** The MCP servers editors attached to their ACP sessions; never saved. */
  acpMcp: AcpMcpSessions;
  /** Every built folder's MCP connections, by folder identity. */
  folderMcp: Map<string, McpConnectionRuntime>;
  /** Builds a folder's MCP connections; the launch folder's are `mcpConnections`. */
  mcpFor: (
    folder: Pick<FolderOwners, "workspace" | "grants" | "commands" | "addedRoots">,
  ) => McpConnectionRuntime;
  /** Read when a server connects; the user's MCP timeout and session settings. */
  mcpBudget: McpBudget;
  /** Read when a server connects or a run is admitted; what MCP servers may reach in the client. */
  mcpClient: McpClientPolicy;
  /** Minutes a plugin host may sit unused before it is stopped; 0 never stops one. */
  pluginIdleStopMinutes: number;

  // user-shell.ts
  userShellRun:
    | {
        readonly id: string;
        readonly controller: AbortController;
        /** The session it was typed in, and the client of the window. */
        readonly sessionId: string;
        readonly clientId: string | undefined;
      }
    | undefined;
  startUserShell: (
    connectionId: string,
    command: string,
    addToContext: boolean,
  ) => Promise<
    | { readonly status: "started"; readonly id: string }
    | { readonly status: "refused"; readonly reason: string }
  >;
  activeStopSnapshot: (connectionId: string) => PrivateRuntimeSnapshot["activeStop"];

  // idle-lifecycle.ts
  modelCatalogueControllers: Set<AbortController>;
  closing: boolean;
  controllingUsers: Set<string>;
  idleWait: { timeoutMs: number; resolve(): void } | undefined;
  approvalWindowMs: number;
  retiring: boolean;
  pendingApprovalIds: (turn: ActiveTurn) => string[];
  updateIdle: () => void;
  clearDetachTimer: () => void;
  /** With `turn` its session's other agents and commands, which someone else may have started, go on. */
  stopActiveTurn: (active: ActiveTurn, reach?: "session" | "turn") => Promise<boolean>;
  stopAllWork: () => Promise<void>;
  connectionAuthenticated: (
    connectionId: string,
    principal: PrivateLocalPrincipal,
    clientInstanceId: string,
    namesSession: boolean,
  ) => void;
  connectionClosed: (connectionId: string, principal: PrivateLocalPrincipal | undefined) => void;

  // runtime-owner.ts
  /** The persisted selection: where a new window starts. Never "the current session" of a request. */
  seed: SessionContext;
  historyPages: SessionHistoryPages;
  historySelectionGeneration: number;
  skillSettingsGeneration: number;
  runtime: RuntimeFileExecutionOwner;
  /** Builds a folder's file owner; the launch folder's is `runtime`. */
  fileOwnerFor: (
    folder: Pick<FolderOwners, "workspace" | "grants" | "addedRoots">,
  ) => RuntimeFileExecutionOwner;
  providerPermits: ProviderPermits;
  /** Read at each provider request, so a changed setting applies to the next one. */
  providerRetry: TransientRetryPolicy;
  providerStall: StreamStallPolicy;
  /** Sampling, tier and routing choices laid over a turn's or side question's requests. */
  requestTuning: RequestTuning | undefined;
  childFallbacks: HostChildWork["fallbacks"];
  /** The chain a turn moves along when its model fails before replying, and the turns resent on it. */
  modelFallback: ModelFallbackState;
  childParallel: number | undefined;
  childSettings: ChildSettings;
  /** Models a person approved for helpers, by the session they approved them in; only that session's runs see them. */
  helperModels: Map<string, readonly ChildModelRef[]>;
  editFormats: EditFormatPolicy | undefined;
  /** Which account each profile's turns run on under `models.accountSelection = headroom`. */
  accountAffinity: AccountAffinity;
  providerForRole: (
    profile: ResolvedProfile,
    role: ModelRole | undefined,
    serviceTier?: string,
    /** `key`: what the account stays pinned under (the profile when omitted); `peek`: read the choice without remembering it. */
    affinity?: { key?: string; peek?: boolean },
  ) => PrivateRuntimeProvider | undefined;
  childWorktrees: ChildWorktrees;
  worktreeLeftovers: Map<string, ChildWorktreeLeftover>;
  /** Whether the client's child work policy has arrived: only its first arrival may sweep a configured folder. */
  childPolicyApplied: boolean;
  /**
   * Starts the leftover sweep of each open folder's worktrees in the current worktree folder, unless
   * already swept; `folder`, a real path, adds a folder that just opened.
   */
  sweepLeftovers: (folder?: string) => Promise<unknown>;
  /** Resolves once every sweep started so far is done; it never starts one. */
  sweepsSettled: () => Promise<unknown>;
  childWork: RuntimeChildWork;
  childFamilies: Map<
    string,
    {
      tools: readonly SelectedModelTool[];
      approval: RuntimeCommandApprovalOptions;
      /** The connection the run was admitted on, which its detached children still answer to. */
      connectionId: string;
      /** The client the run and its children work for. */
      clientId: string;
      /** The parent's plugin hosts, which its children call and keep in use. */
      scope: HostScope;
    }
  >;
  releaseChildOwner: (() => void) | undefined;
  service: PrivateLocalService | undefined;
  packageDelegations: Map<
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
  >;

  // queued-execution.ts
  executeQueued: (
    current: SessionContext,
    admitted: Admitted,
    connectionId: string,
    approvalSettingsForRequest: RuntimeCommandApprovalOptions,
    mcpTools?: readonly SelectedModelTool[],
    childSignal?: AbortSignal,
    serviceTier?: string,
  ) => Promise<void>;
  packageSubmissions: Map<
    string,
    {
      settle(): void;
      role?: ModelRole;
      /** Summed over the turn's model calls; a call with no price makes `unpriced` true. */
      usage: { tokens: number; costUsd: number; unpriced: boolean };
      owner: {
        execution: { profileId: string; runId: string; generation: string; configRevision: string };
        operationId: string;
      };
    }
  >;

  // retained-originals.ts
  readRetainedOriginal: (
    submissionId: string,
    effectId: string,
    /** The asking connection, whose window must still show the session, or a run's captured scope. */
    from: string | { readonly identity: SessionContext["identity"]; readonly profileId: string },
  ) => Promise<
    | {
        bytes: StoredBytes;
        origin: ControlObject;
        reference: { submissionId: string; effectId: string };
        selected: SessionContext;
        isCurrent: () => boolean;
        expired: boolean;
        captureStatus?: string;
        storageLimitBytes?: number | null;
      }
    | undefined
  >;

  // queued-plugins.ts
  prepareQueuedPlugins: (
    admitted: Parameters<
      (
        current: SessionContext,
        admitted: Admitted,
        connectionId: string,
        sendFrame: (frame: Uint8Array) => boolean,
        approvalSettingsForRequest: RuntimeCommandApprovalOptions,
        mcpTools?: readonly SelectedModelTool[],
        childSignal?: AbortSignal,
      ) => Promise<void>
    >[1],
    retained: SessionContext,
  ) => { release: () => void; tools: readonly SelectedPluginTool[] };

  // request-dispatch.ts
  dispatch: (
    frame: Uint8Array,
    principal: PrivateLocalPrincipal,
    sendFrame: (frame: Uint8Array) => boolean,
    connectionId: string,
  ) => Promise<Uint8Array | undefined>;
  finishTurn: (
    current: SessionContext,
    admitted: NonNullable<
      Awaited<ReturnType<ReturnType<typeof createClientSubmitHandler>>>["admitted"]
    >,
    execution: SessionContext["execution"],
    outcome: "completed" | "failed" | "cancelled",
    text: string | undefined,
    sendFrame: (frame: Uint8Array) => boolean,
    connectionId: string,
    outcomeUnknown?: boolean,
  ) => void;

  // dispatch/router.ts
  dispatchCore: (
    frame: Uint8Array,
    principal: PrivateLocalPrincipal,
    sendFrame: (frame: Uint8Array) => boolean,
    connectionId: string,
    reentry?: true,
  ) => Promise<Uint8Array | undefined>;
}

import type { RuntimeTuning } from "../../tuning.ts";
import type { JobLimits } from "../../commands/jobs.ts";
import type { SessionModel } from "../../sessions/session-state.ts";
import { type PluginPresentationBackend } from "../../plugins/dispatch-presentation.ts";
import { type PluginConsentTarget } from "../../plugins/dispatch-effects.ts";
import type { SubscriptionUsage } from "../../../../protocol/src/subscription-usage.ts";
import type { ChildWorkStatus } from "../../../../protocol/src/child-work-contract.ts";
import type { ModelContextLimits } from "../../context/capacity.ts";
import type { GrantEnforcement } from "../grants.ts";
import type { SelectedMcpTool } from "../../agent/file-turn-core.ts";
import type { ApprovalPreview } from "../approval-preview.ts";
import type { EventHistoryIdentity, TodoPhase } from "../../../../protocol/src/event-contract.ts";
import type { PrivateNextDestination } from "../../../../protocol/src/provider-destination.ts";
import type { ControlValue } from "../../../../protocol/src/session-contract.ts";
import type { PrivateSavedSidebarRead } from "../../profiles/drafts/types.ts";
import type {
  JournalQueueReceipt,
  JournalScope,
  JournalApprovalReceipt,
} from "../../storage/journal.ts";
import type {
  RuntimeCommandApprovalPrompt,
  RuntimeCommandPolicy,
  RuntimeCommandSettingsSummary,
} from "../../sessions/command-execution.ts";
import type { FileToolDescriptions } from "../../context/tool-descriptions.ts";
import type { createRuntimeClientPeer } from "../../sessions/client-turn-peer.ts";
import type {
  ManagedFileApprovalRequest,
  ManagedFileUserPolicy,
} from "../../tools/managed-files/types.ts";
import type { GenerateContentSelection } from "../../providers/_dialects/generate-content.ts";
import type { MessagesSelection } from "../../providers/_dialects/messages.ts";
import type { BedrockConverseSelection } from "../../providers/amazon-bedrock/converse.ts";
import type { ResponsesSelection } from "../../providers/_dialects/responses.ts";
import type { AgentAccess, AgentSelection } from "../../providers/antigravity/agent.ts";
import type {
  ChatCompletionsOptions,
  ChatCompletionsSelection,
} from "../../providers/_dialects/chat-completions-request.ts";
import type { ModelReasoning } from "../../../../protocol/src/model-controls.ts";
import type { HostScope, PluginCommandDispatcher } from "../../plugins/dispatch.ts";
import type { PluginEventPublisher } from "../../plugins/hooks.ts";
import type { EffectCapability, EffectBackendContext } from "../../plugins/effects.ts";
import type { ContributionMode } from "../../../../protocol/src/plugin-contribution-contract.ts";
import type { PrivatePluginManagement } from "../plugin-management.ts";

export interface RuntimeExecution {
  readonly profileId: string;
  readonly runId: string;
  readonly generation: string;
  readonly configRevision: string;
}

export type PrivateRuntimeApprovalOperation = "read" | "edit" | "create" | "replace";

export interface PrivateRuntimeApprovalPrincipal {
  readonly kind: "model";
  readonly provider:
    | "responses"
    | "messages"
    | "generate-content"
    | "chat-completions"
    | "bedrock-converse"
    | "acp";
  readonly model: string;
}

interface PrivateRuntimeProviderBase {
  readonly label: string;
  /** The account's provider id, when the provider comes from a stored account. */
  readonly providerId?: string;
  readonly credentialReference: string;
  readonly modelReference: string;
  readonly fetcher: typeof fetch;
  readonly toolDescriptions?: FileToolDescriptions;
  readonly contextLimits?: ModelContextLimits;
  /** What the merged listing says `model` offers; undefined until the account has listed models. */
  readonly modelReasoning?: (model: string) => ModelReasoning | null | undefined;
  /** A gateway the user marked as taking Anthropic cache markers for Claude models. */
  readonly cacheMarkers?: true;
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
      readonly kind: "acp";
      readonly selection: AgentSelection;
      readonly agent: AgentAccess;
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

export interface PrivateRuntimeApplicationOptions {
  readonly stateDirectory: string;
  readonly workspaceDirectory: string;
  /** Interval between elapsed heartbeats of a running tool, in milliseconds; 0 disables them. */
  readonly toolHeartbeatMs?: number;
  /** Limits of the background jobs commands start; unset fields keep the defaults. */
  readonly jobs?: Partial<JobLimits>;
  /** Unattended reclamation delay in milliseconds; defaults to 30 seconds. */
  readonly idleTimeoutMs?: number;
  /**
   * How long a run waiting on an approval nobody can see still counts as live work once no
   * client is attached (default 60 minutes; 0 waits for ever). The user's policy replaces it.
   */
  readonly approvalUnattendedMs?: number;
  /** How long the work of a private session waits for its window to come back (10 minutes); for tests. */
  readonly privateReturnMs?: number;
  /** Lets channel packages open `ws:` links to this machine; development builds and tests only, never production. */
  readonly channelLoopbackDevelopment?: boolean;
  /** How long a plugin change waits its turn before it is refused as busy; tests only. */
  readonly pluginActivationWaitMs?: number;
  readonly skillsSettingsRootDirectory?: string;
  readonly mcpSettingsRootDirectory?: string;
  readonly originalRetentionClock?: () => number;
  readonly lastUserDetach?: "continue" | "stop";
  readonly lastUserDetachGraceMs?: number;
  readonly provider?: PrivateRuntimeProvider;
  readonly additionalProviders?: readonly PrivateRuntimeProvider[];
  /** Answers the provider accounts' own requests (key checks, model lists); the scripted fixtures only. */
  readonly accountFetcher?: typeof fetch;
  /** Startup settings; a run with no interface reads the providers file from here. */
  readonly tuning?: RuntimeTuning;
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
    /** The effects the hosts of the scope's profile in its folder were granted. */
    permissions(scope: HostScope): readonly EffectCapability[];
    holds?(
      scope: HostScope,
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
      /** The session whose run waits. */
      readonly identity?: EventHistoryIdentity;
    }[];
    readonly children?: readonly ChildWorkStatus[];
    readonly rows: readonly {
      readonly scope: JournalScope;
      readonly admissionSequence: string;
      readonly state: JournalQueueReceipt["state"];
      readonly version: string;
      readonly profileId: string;
      readonly text: string;
      /** Queued, and will not start until the person continues the session's queue. */
      readonly held?: true;
    }[];
    /** A message here waits for a run that is not among `rows`: another folder's or a private one's. */
    readonly busyElsewhere?: true;
  };
  readonly frame: string;
  /** The conversation's current todo list, so a client attaching mid-run starts from it. */
  readonly todos?: readonly TodoPhase[];
  /** Questions the model asked that nobody has answered, so a client attaching mid-run shows them. */
  readonly asks?: readonly ControlValue[];
  /** The session's background jobs, which no event frame replays once a snapshot has passed them. */
  readonly jobs?: readonly ControlValue[];
  readonly profile: { readonly id: string; readonly label: string };
  /** The selected session; `model` is its own choice over the profile's binding, when it has one. */
  readonly session: {
    readonly id: string;
    readonly homeProfileId: string;
    /** Where the session works: the directory it first did work in, else the runtime's. */
    readonly cwd: string;
    readonly model?: SessionModel;
  };
  readonly profiles: readonly PrivateRuntimeProfileSummary[];
  readonly transcript: readonly {
    readonly id: string;
    readonly kind: "assistant" | "user" | "tool" | "system";
    /** `running` is a tool call or user shell command still in flight. */
    readonly status: "completed" | "failed" | "cancelled" | "unknown" | "running";
    readonly title: string;
    readonly content: string;
    /** Why a failed reply ended, when `content` is the text that had arrived before it did. */
    readonly reason?: string;
    readonly original?: { readonly submissionId: string; readonly effectId: string };
    readonly canonicalMessage?: true;
    /** The tool's name, when the runtime could read the call back. */
    readonly tool?: string;
    /** The call's arguments as a JSON object string. */
    readonly input?: string;
    /** `content` is the runtime's own line for a call whose output it has not, not the tool's. */
    readonly noResult?: true;
    /** The call never ran: a package, a permission rule or the person refused it. */
    readonly refused?: true;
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
    readonly execution: RuntimeExecution;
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

import type { ResetsSource } from "./resets.ts";
import type { ChildDelegationPolicy } from "./child-delegation.ts";
import type { PrivateRuntimeCommandApproval } from "../../../../packages/runtime/src/service/application/types.ts";
import type {
  createRemoteProfilePeer,
  RemoteWorkspaceSnapshot,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import type { ModelSource } from "../../../../packages/runtime/src/providers/_catalogs/types.ts";
import type { RequestTuning } from "../../../../packages/protocol/src/model-controls.ts";
import type { McpClientConfig } from "../config/domains/mcp-client.ts";
import { commandPatterns } from "./approval-patterns.ts";
import { reread } from "./reread.ts";
import { StaleProfileReply } from "../../../../packages/client/src/remote-profile-peer/peer-state.ts";
import type { RuntimeStatus } from "../state/app-state.ts";
import {
  failure,
  type ApprovalChoice,
  type ApprovalReview,
  type ControlResult,
  type RuntimeControl,
} from "./control.ts";
import type { LeftoverSource } from "./leftovers.ts";
import type { SubscriptionSource } from "./subscription.ts";
import type { SubagentSource } from "./subagents.ts";
import type { MemorySource } from "./memory.ts";
import type { McpSource } from "./mcp.ts";
import type { ExtensionsSource } from "./extensions.ts";
import type { McpContextSource } from "./mcp-context.ts";
import type { PluginProfileSource } from "./plugin-profile.ts";
import type { PluginSecretsSource } from "./plugin-secrets.ts";
import type { PluginViews } from "./plugin-views.ts";
import type { SkillFiles, SkillsSource } from "./skill-settings.ts";
import type { EventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import type {
  SettingCatalogPush,
  SettingValuesPush,
} from "../../../../packages/protocol/src/setting-protection.ts";
import { isPromptSlot } from "./adapter.ts";
import type { ModelsSource } from "./models.ts";
import type { QueueSource } from "./queue.ts";
import type { QuitSource } from "./quit.ts";
import type { ProfileAdmin } from "./profile-admin.ts";

/** The runtime took the policy; `catalogStale` says it lacks the catalog a value delta was for, so send it whole. */
export type PolicyResult = ControlResult | { readonly ok: true; readonly catalogStale: true };

/** A model by the runtime's credential and model references. */
type PolicyModel = { readonly credentialReference: string; readonly modelReference: string };

export interface RuntimePolicy {
  readonly resumeJitterSeconds: number;
  /** Seconds to pause after each consecutive rate limit that states no reset time. */
  readonly unstatedBackoffSeconds: readonly number[];
  /** Seconds between re-reads of each account's usage; 0 is off. */
  readonly usageRefreshSeconds?: number;
  readonly redaction: {
    readonly transcript: boolean;
    readonly log: boolean;
    readonly patterns: readonly string[];
    readonly secretFiles: readonly string[];
    readonly heldMinLength?: number;
    readonly storedSecrets?: boolean;
  };
  /** The user's edit formats: by profile id and by model-id fragment; the runtime's table covers the rest. */
  readonly editFormats: {
    readonly profiles: Readonly<Record<string, string>>;
    readonly models: Readonly<Record<string, string>>;
    readonly readLineNumbers: boolean;
    readonly enabled: readonly string[];
    readonly fuzzy: number | null;
    readonly requireRead: boolean;
    readonly generatedNudge: string;
    readonly generatedBlock: string;
  };
  /** Models each agent role falls back to, in order, by the runtime's references. */
  readonly childFallbacks: Readonly<
    Record<
      string,
      readonly { readonly credentialReference: string; readonly modelReference: string }[]
    >
  >;
  /**
   * The model each bound role uses, by the runtime's references; an unbound role is absent. Roles
   * are the attached profile's, so they go into its draft (`profileRoles`), not to the runtime.
   */
  readonly modelRoles: Readonly<
    Record<
      string,
      {
        readonly credentialReference: string;
        readonly modelReference: string;
        readonly effort?: string;
      }
    >
  >;
  /** Sampling, service tier and routing variant laid over model requests; nothing set sends nothing. */
  readonly modelRequest: RequestTuning;
  /** Provider ids whose models are hidden and whose model lists are not requested. */
  readonly disabledProviders: readonly string[];
  /** Where model details come from, `provider` first; the public catalogs are off unless listed. */
  readonly modelSources: readonly ModelSource[];
  /** The user's providers file: whether the runtime reads it, and its absolute path. */
  readonly customProviders: { readonly enabled: boolean; readonly path: string };
  /** Models a turn moves to when its own fails before replying, by the runtime's references. */
  readonly modelFallback: {
    readonly chain: readonly PolicyModel[];
    /** A model role's own chain; a role without one follows `chain`. */
    readonly roleChains?: Readonly<Record<string, readonly PolicyModel[]>>;
    /** A chosen model's own chain, keyed `family/model` or `family/*`, for a main-session turn. */
    readonly modelChains?: Readonly<Record<string, readonly PolicyModel[]>>;
    /** Where a turn is sent again when its model's context overflows, keyed `family/model` or `family/*`. */
    readonly promotion?: { readonly targets: Readonly<Record<string, PolicyModel>> };
    /** Roles kept on a local server: no own-model fallback, no shared chain, loopback unless allowed. */
    readonly localRoles?: readonly string[];
    readonly localAllowRemote?: boolean;
    readonly revert: "next-turn" | "stay";
    readonly on: "all" | "rate-limit" | "unavailable";
  };
  /** Minutes a run waiting for an approval outlives the last attached window (0: for ever). */
  readonly approvals: { readonly unattendedMinutes: number };
  /** Offline mode: no network destination of a plugin is reached. */
  readonly offline: boolean;
  /**
   * Whether the model may write through meta addresses, how many mid-task replies a run may post a
   * minute, and the settings changes it may propose: allowed or not, how long and how long a value
   * may be, and the catalog of every setting it can read about.
   */
  readonly addresses: {
    readonly modelWrites: boolean;
    readonly replyPerMinute: number;
    readonly settingsWrites: boolean;
    readonly settingApprovalSeconds: number;
    readonly settingMaxValueChars: number;
    /** Sessions first used while on stay out of session searches. */
    readonly privateSessions: boolean;
    /** What a `@session` search scans (sessions, records per session) and the bytes its result may take unless the call asks otherwise. */
    readonly sessionSearchSessions: number;
    readonly sessionSearchRecords: number;
    readonly sessionSearchBudget: number;
    /** The whole catalog, sent when the runtime does not hold this revision of it. */
    readonly settingCatalog?: SettingCatalogPush;
    /** Only the values that changed since the catalog the runtime holds. */
    readonly settingValues?: SettingValuesPush;
  };
  /** Agents that run at once; the rest of a parallel call waits its turn. */
  readonly childParallel: number;
  /** Where isolated agents work, whether they may, and when their work is merged or stopped. */
  readonly childWork: {
    readonly worktreeBase: string;
    readonly branchPrefix: string;
    readonly keepWorktrees: boolean;
    readonly isolation: boolean;
    readonly autoApply: boolean;
    readonly maxRuntimeSeconds: number;
  };
  /** What agents may choose per spawn and how isolated and background agents behave. */
  readonly childDelegation: ChildDelegationPolicy;
  /** Models approved for helpers, by the session they were approved in; a session absent here keeps what it has. */
  readonly helperModels?: Readonly<
    Record<
      string,
      readonly { readonly credentialReference: string; readonly modelReference: string }[]
    >
  >;
  /** Retries of a model request that failed before any reply, and the waits between them. */
  readonly providerRetry: {
    readonly maxAttempts: number;
    readonly baseDelayMs: number;
    readonly maxDelayMs: number;
  };
  /** Longest silences of a model's stream, in milliseconds; 0 waits for ever. */
  readonly providerStall: { readonly firstEventMs: number; readonly idleMs: number };
  /** Model requests in flight at once. */
  readonly providerMaxInFlight: number;
  /** Whether OpenAI Responses turns ride a reused WebSocket. */
  readonly providerResponsesWebsockets: boolean;
  /** Whether Muse Code requests ask the host to store the response. */
  readonly providerMuseCodeStore: boolean;
  /** Requests in flight at once per provider id, over the overall cap. */
  readonly providerMaxInFlightBy: Readonly<Record<string, number>>;
  /** Extension tool budgets (`maxMs` left out keeps the runtime's ceiling); idle-stop minutes (0: never). */
  readonly plugins: {
    readonly toolDeadlines: Readonly<{ toolMs: number; userWaitMs: number; maxMs?: number }>;
    readonly idleStopMinutes: number;
  };
  /** How long an MCP server may take to answer, and how long a remote session lives. */
  readonly mcpBudget: { readonly connectMs: number; readonly sessionMs: number };
  readonly mcpClient: McpClientConfig;
  /** The tuning that applies while the runtime runs: the base prompt and the job limits. */
  readonly liveTuning: Readonly<Record<string, string | number | boolean>>;
  /** Whether the agent may question the person and how long a question waits by default (0: for ever). */
  readonly ask: {
    readonly enabled: boolean;
    readonly timeoutSeconds: number;
    readonly unattendedMinutes: number;
  };
}

export interface RuntimeSession {
  readonly status: RuntimeStatus;
  readonly control: RuntimeControl;
  /** Accounts the runtime holds back while a provider usage window is used up. */
  readonly subscription: SubscriptionSource;
  /** Saved rate-limit resets; only a confirmed /usage dialog may spend one. */
  readonly resets?: ResetsSource | undefined;
  /** The session's child runs and the stop of one of them. */
  readonly subagents: SubagentSource;
  /** The messages waiting for the provider, withdrawn, resumed or let go on. */
  readonly queue: QueueSource;
  /** Quitting while work runs: ask the runtime, remember the answer, tell it what to do. */
  readonly exit: QuitSource;
  /** What the agent remembers, listed, edited and forgotten for the Memory panel. */
  readonly memory: MemorySource;
  /** Isolated work an interrupted runtime left unsettled; absent without a runtime. */
  readonly leftovers?: LeftoverSource;
  /** The MCP servers of the active profile: configuration, connections and tools. */
  readonly mcp: McpSource;
  /** The packages the runtime has installed and runs, reviewed, installed, switched and removed. */
  readonly extensions: ExtensionsSource;
  /** The secrets installed packages ask for (database passwords, API tokens): entered here, never read back. */
  readonly pluginSecrets?: PluginSecretsSource;
  /** MCP resources and prompts of the active profile, with their own consent; absent without MCP. */
  readonly mcpContext?: McpContextSource;
  /** What packages publish: views, layouts and commands; absent without the plugin connection. */
  readonly pluginViews?: PluginViews;
  /** The profile draft behind plugin order and layout; absent without a profile connection. */
  readonly pluginProfile?: PluginProfileSource;
  /** The runtime's skill choices joined with the skill files `files` finds. */
  readonly skills: (files: SkillFiles) => SkillsSource;
  /** The model picker and sign-in sheet's view of the runtime's models and accounts. */
  readonly models: ModelsSource;
  /** The runtime's profiles: catalog and drafts, grants, transfer and network destinations. */
  readonly admin: ProfileAdmin;
  /** Tells the runtime the user's redaction and resume settings; applies at once. */
  setPolicy(policy: RuntimePolicy): Promise<PolicyResult>;
  /** Called each time a different runtime is attached; it holds none of what was sent to the last. */
  onAttach?(listener: () => void): () => void;
  /** Re-reads the workspace and returns once the client holds it, so a finished run's results are in. */
  readonly readback?: () => Promise<void>;
  /** The session this attachment opened; `undefined` when the runtime reported none. */
  readonly sessionId: string | undefined;
  /**
   * Leave this runtime for good so another can serve a different directory: it exits once this
   * client is gone. Refuses, with the reason, while a run is active or queued or another client is attached.
   */
  detach(): Promise<ControlResult>;
  close(): Promise<void>;
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The run to stop: the one the projection reports as started and not yet terminal. */
export function activeRunTarget(projection: EventProjection | undefined) {
  const submission = projection?.submissions.find(
    (item) =>
      item.disposition === "started" &&
      item.terminal === null &&
      item.execution !== null &&
      !isPromptSlot(item.submissionId),
  );
  const execution = submission?.execution;
  return projection === undefined || submission === undefined || !execution
    ? undefined
    : { identity: projection.identity, submissionId: submission.submissionId, execution };
}
type Peer = ReturnType<typeof createRemoteProfilePeer>;

/** What answering an approval needs from the connection. */
export interface ApprovalDeps {
  readonly peer: Peer;
  readonly read: () => Promise<
    [RemoteWorkspaceSnapshot, PrivateRuntimeCommandApproval | undefined]
  >;
  readonly resync: () => Promise<void>;
  /** Keeps the fresh read clear of a workspace re-read, whose newer request would supersede it. */
  readonly exclusive: <T>(selection: () => Promise<T>) => Promise<T>;
}

/** Answers exactly the approval that is pending now; a stale or different one is refused. */
export async function answerApproval(
  { peer, read, resync, exclusive }: ApprovalDeps,
  approvalId: string,
  choice: ApprovalChoice,
  pattern?: string,
  review?: ApprovalReview,
  note?: string,
): Promise<ControlResult> {
  try {
    // Always against a fresh read: only the approval that is pending right now can be answered. Another
    // profile call (a stop, a queued message) can supersede it, so it is read again; decisions are sent once.
    const [workspaceRead, command] = await exclusive(() => reread(read));
    const target = workspaceRead.pendingApproval;
    if (command?.approvalId === approvalId) {
      const commandTarget = {
        approvalId,
        callId: command.callId,
        execution: command.execution,
        binding: command.bindings.decision,
      };
      if (choice === "session") await peer.allowCommandForSession(commandTarget);
      else if (choice === "always") {
        // Lasting consent names this exact command unless the user picked one of the offered patterns.
        const displayed = await peer.getCommandApprovalOffers(commandTarget);
        const offer =
          pattern === undefined
            ? displayed.offers.find(
                (item) =>
                  item.scope.kind === "workspace" &&
                  item.selector.family === "command" &&
                  item.selector.mode === "exact" &&
                  !item.highRisk,
              )
            : commandPatterns(displayed).find((item) => item.pattern.id === pattern)?.offer;
        if (displayed.persistentUnavailableReason !== null)
          return { ok: false, reason: displayed.persistentUnavailableReason };
        if (offer === undefined)
          return {
            ok: false,
            reason:
              pattern === undefined
                ? "this command cannot be allowed for good"
                : "that way of allowing this command is no longer offered",
          };
        await peer.decideCommandApproval(commandTarget, "always-workspace", {
          displayed,
          offerId: offer.id,
          // Choosing a wide pattern is the confirmation: the dock showed its scope and warning.
          highRiskConfirmed: pattern !== undefined && offer.highRisk,
        });
      } else {
        if (choice === "deny" && note !== undefined && note.trim() !== "")
          await peer.noteCommandDenial(approvalId, note.trim());
        await peer.decideCommandApproval(commandTarget, choice === "once" ? "allow-once" : "deny");
      }
      void resync();
      return { ok: true };
    }
    if (target?.approvalId !== approvalId) {
      return { ok: false, reason: "that approval is no longer pending" };
    }
    if (choice === "session") {
      return { ok: false, reason: "allowing for the session is only available for commands" };
    }
    if (review !== undefined) {
      if (choice !== "once")
        return { ok: false, reason: "a reviewed selection can only be allowed once" };
      // The runtime keeps the selection and writes it only for the decision that names its digest.
      const kept = await peer.reviewApproval(target, review);
      await peer.decideApproval(target, "allow-once", undefined, kept.digest);
    } else if (choice !== "always") {
      await peer.decideApproval(target, choice === "once" ? "allow-once" : "deny");
    } else {
      const displayed = await peer.getApprovalOffers(target);
      const offer = displayed.offers.find((item) => item.scope.kind === "workspace");
      if (displayed.persistentUnavailableReason !== null) {
        return { ok: false, reason: displayed.persistentUnavailableReason };
      }
      if (offer === undefined || offer.highRisk) {
        return {
          ok: false,
          reason: "a lasting permission for this needs confirming in the full client",
        };
      }
      await peer.decideApproval(target, "always-workspace", {
        displayed,
        offerId: offer.id,
        highRiskConfirmed: false,
      });
    }
    void resync();
    return { ok: true };
  } catch (error) {
    return error instanceof StaleProfileReply
      ? { ok: false, reason: "the approval kept changing while it was answered; look at it again" }
      : failure(error);
  }
}

/** The command approval waiting, if any; a failed read means none. */
export function commandWaiting(peer: Peer): Promise<PrivateRuntimeCommandApproval | undefined> {
  return peer.getCommandState().then(
    (state) => state.pendingApproval,
    () => undefined,
  );
}

/**
 * The projection without the approvals the runtime has not described yet (and no read has been
 * asked for): a bare card that grows once described would move its buttons from under the pointer.
 */
export function describedOnly<
  P extends { readonly waitingApprovals: readonly { readonly approvalId: string }[] },
>(projection: P, details: Readonly<Record<string, unknown>>, asked: ReadonlySet<string>): P {
  return {
    ...projection,
    waitingApprovals: projection.waitingApprovals.filter(
      (waiting) => details[waiting.approvalId] !== undefined || asked.has(waiting.approvalId),
    ),
  };
}

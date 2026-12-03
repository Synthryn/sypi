import type {
  PrivateRuntimeApproval,
  PrivateRuntimeCommandApproval,
} from "../../../../packages/runtime/src/service/application/types.ts";
import type {
  createRemoteProfilePeer,
  RemoteWorkspaceSnapshot,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import type { RequestTuning } from "../../../../packages/protocol/src/model-controls.ts";
import { commandPieces } from "../../../../packages/runtime/src/commands/compound-command.ts";
import { criticalCommandReason } from "../../../../packages/runtime/src/commands/critical-command.ts";
import type { ApprovalDetail, ApprovalPattern } from "../state/entities.ts";
import { commandPatterns } from "./approval-patterns.ts";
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

/** What a file approval asks for, in the words the approval dock shows; the change comes from the runtime. */
export function describeApproval(approval: PrivateRuntimeApproval): ApprovalDetail {
  return {
    tool: approval.operation ?? "file",
    arguments: [
      `path: ${approval.path}`,
      ...(approval.operation === undefined ? [] : [`operation: ${approval.operation}`]),
      // A read changes nothing; only a change has replacement text worth stating.
      ...(approval.operation === "read"
        ? []
        : [`replacement: ${approval.replacement.length} characters`]),
    ].join("\n"),
    scope: approval.resourcePath,
    ...(approval.preview === undefined ? {} : { diff: approval.preview }),
  };
}

/** The runtime took the policy; `catalogStale` says it lacks the catalog a value delta was for, so send it whole. */
export type PolicyResult = ControlResult | { readonly ok: true; readonly catalogStale: true };

export interface RuntimePolicy {
  readonly resumeJitterSeconds: number;
  /** Seconds to pause after each consecutive rate limit that states no reset time. */
  readonly unstatedBackoffSeconds: readonly number[];
  readonly redaction: {
    readonly transcript: boolean;
    readonly log: boolean;
    readonly patterns: readonly string[];
    readonly secretFiles: readonly string[];
  };
  /** The user's edit formats: by profile id and by model-id fragment; the runtime's table covers the rest. */
  readonly editFormats: {
    readonly profiles: Readonly<Record<string, string>>;
    readonly models: Readonly<Record<string, string>>;
    readonly readLineNumbers: boolean;
    readonly enabled: readonly string[];
    readonly fuzzy: number | null;
    readonly requireRead: boolean;
    readonly generatedFiles: string;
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
  /** Models a turn moves to when its own fails before replying, by the runtime's references. */
  readonly modelFallback: {
    readonly chain: readonly {
      readonly credentialReference: string;
      readonly modelReference: string;
    }[];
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
  /** Budgets of an extension's tool call; `maxMs` is left out to keep the runtime's own ceiling. */
  readonly pluginToolDeadlines: {
    readonly toolMs: number;
    readonly userWaitMs: number;
    readonly maxMs?: number;
  };
  /** How long an MCP server may take to answer, and how long a remote session lives. */
  readonly mcpBudget: { readonly connectMs: number; readonly sessionMs: number };
  /** Whether the agent may question the person and how long a question waits by default (0: for ever). */
  readonly ask: {
    readonly enabled: boolean;
    readonly timeoutSeconds: number;
    readonly unattendedMinutes: number;
  };
}

/** What a command approval asks for, in the words the approval dock shows. */
export function describeCommandApproval(
  approval: PrivateRuntimeCommandApproval,
  patterns: readonly ApprovalPattern[] = [],
): ApprovalDetail {
  const { executable, argv, cwd } = approval.action;
  const args = Array.isArray(argv) ? argv.map(String) : [];
  const line = [executable, ...args].map(String).join(" ");
  // The runtime asks a person about a critical command whatever the mode or a remembered grant says.
  const critical = criticalCommandReason(commandPieces(String(executable), args));
  const base = {
    tool: "command",
    arguments: [`command: ${line}`, `directory: ${String(cwd)}`].join("\n"),
    scope: "this exact command",
  };
  if (critical !== undefined) return { ...base, everyCall: true, critical };
  return { ...base, session: true, ...(patterns.length > 0 ? { patterns } : {}) };
}

/** The descriptions of the file and command approvals the runtime had read at the last look. */
export function openApprovalDetails(
  file: PrivateRuntimeApproval | undefined,
  command: PrivateRuntimeCommandApproval | undefined,
  patterns: ReadonlyMap<string, readonly ApprovalPattern[]>,
): Record<string, ApprovalDetail> {
  return {
    ...(file === undefined ? {} : { [file.approvalId]: describeApproval(file) }),
    ...(command === undefined
      ? {}
      : {
          [command.approvalId]: describeCommandApproval(command, patterns.get(command.approvalId)),
        }),
  };
}

export interface RuntimeSession {
  readonly status: RuntimeStatus;
  readonly control: RuntimeControl;
  /** Accounts the runtime holds back while a provider usage window is used up. */
  readonly subscription: SubscriptionSource;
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
}

/** Answers exactly the approval that is pending now; a stale or different one is refused. */
export async function answerApproval(
  { peer, read, resync }: ApprovalDeps,
  approvalId: string,
  choice: ApprovalChoice,
  pattern?: string,
  review?: ApprovalReview,
): Promise<ControlResult> {
  try {
    // Always against a fresh read: only the approval that is pending right now can be answered.
    const [workspaceRead, command] = await read();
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
      } else
        await peer.decideCommandApproval(commandTarget, choice === "once" ? "allow-once" : "deny");
      void resync();
      return { ok: true };
    }
    if (target?.approvalId !== approvalId) {
      return { ok: false, reason: "that approval is no longer pending" };
    }
    if (choice === "session") {
      return { ok: false, reason: "a session grant is only available for commands" };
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
          reason: "a lasting grant for this needs confirming in the full client",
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
    return failure(error);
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

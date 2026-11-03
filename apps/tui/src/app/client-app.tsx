/** @jsxImportSource sytui */

import { renderPluginLayout } from "../plugins/layout.tsx";
import { createWorkspaceFrame, type WorkspaceFrameSlot } from "./workspace-frame.tsx";
import { HOST_CHROME_STYLE } from "../presentation/host-chrome.ts";
import {
  compileKeymap,
  createAppSource,
  type AppSource,
  type UIActionContext,
  type UIElement,
} from "sytui";
import {
  Button,
  Dialog,
  RichText,
  ScrollArea,
  Stack,
  Text,
  createActionBinding,
  cx,
  type ButtonProps,
  type TextProps,
} from "sytui/ui";
import { collectSceneNodeIds, resolveViewportTree } from "@sytui/jsx";
import {
  createGlobalSearch,
  type GlobalSearchContext,
  type GlobalSearchSettingField,
  type GlobalSessionSelection,
} from "./global-search.tsx";
import {
  PROFILE_SETTING_DEFINITIONS,
  type ProfileSettingDefinition,
} from "../profiles/setting-catalogue.ts";
import type {
  RecordedSessionLibrary,
  RecordedLibraryContext,
  RecordedLibraryState,
  RecordedLibrarySelection,
} from "../sessions/library.tsx";
import type { createAdmissionPreview, AdmissionPreviewSelection } from "../sessions/preview.tsx";
import { createSavedUsageView, type SavedUsageContext } from "../usage/receipts.tsx";
import type { SavedSessionRequest } from "../../../../packages/runtime/src/usage/saved-requests.ts";
import { createModelBrowser, type ModelDraftState } from "../providers/model-browser.tsx";
import { createMcpSettingsEditor, type McpSettingsEditor } from "../mcp/settings-editor.tsx";
import type { McpContextHistory } from "../mcp/context-view.tsx";
import { mcpPromptCommandHold, type McpPromptMappingsState } from "../mcp/prompt-command.ts";
import { createPluginsPage, type PluginsPage } from "../plugins/plugins-page.tsx";
import { randomUUID } from "node:crypto";
import type { PluginContributionClient } from "../../../../packages/client/src/plugin-client.ts";
import type { PublicResult } from "../../../../packages/protocol/src/public-session-contract.ts";
import {
  createPortableContributionView,
  type PortableContributionView,
} from "../plugins/views.tsx";
import { allocateNodeId } from "../presentation/node-id.ts";
import { parseRpcEnvelope } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { parseControlFrame } from "../../../../packages/protocol/src/session-contract.ts";
import { createClientSession } from "../../../../packages/client/src/session.ts";
import { createFileApprovalView } from "../approvals/approval.tsx";
import type { GrantDecision } from "../../../../packages/runtime/src/service/grants.ts";
import type { MultilineComposerOptions } from "../composer/composer.tsx";
import {
  createCommandApprovalView,
  type CommandApprovalDecisionTarget,
  type CommandApprovalViewState,
} from "../approvals/command-approval.tsx";
import {
  createProfileEditor,
  prepareProfileEditor,
  type ProfileAppearancePreview,
  type ProfileEditorPeer,
} from "../profiles/editor.tsx";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import {
  createRuntimeClientShell,
  type RuntimeClientPeer,
  type RuntimeClientSnapshot,
} from "../shell/shell.tsx";
import {
  appearanceTextColor,
  displayAppearanceText,
  selectPresentation,
  type PresentationMode,
  packToolbarRows,
  type PresentationPalette,
  type WorkspacePresentation,
  type WorkspacePresentationFrame,
  type WorkspaceView,
} from "../presentation/select.ts";
import { APPEARANCE_COLOR_ROLES } from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import {
  FULL_PALETTE,
  NAMED_APPEARANCE_PRESETS,
  paletteForAppearance,
} from "../presentation/full.tsx";
import type {
  PrivateRuntimeApproval,
  PrivateRuntimeCommandApproval,
  PrivateRuntimeCommandState,
} from "../../../../packages/runtime/src/service/application.ts";
import type {
  RuntimeCommandResultProjection,
  RuntimeCommandSettingsSummary,
} from "../../../../packages/runtime/src/sessions/command-execution.ts";
import type { PrivateNextDestination } from "../../../../packages/protocol/src/provider-destination.ts";
import {
  privateRuntimeActiveStop,
  privateRuntimeQueue,
  privateRuntimeCommandApproval,
  privateRuntimeCommandResult,
  privateRuntimeCommandSettings,
  type RemoteActiveStopTarget,
  type RemoteProfilePeer,
  type RemoteWorkspaceSnapshot,
  type DisplayedGrantChoice,
  parseMcpApprovalPending,
  type McpApproval,
  parsePluginApproval,
  type PluginApproval,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { createMcpApprovalView } from "../approvals/mcp-approval.tsx";
import { createPluginApprovalView } from "../approvals/plugin-approval.tsx";
import { createOriginalOutputs } from "../sessions/originals.tsx";
import { boundTranscript } from "./transcript-window.ts";
import { createResultView, type ResultCopy } from "../transcript/result-view.tsx";
import { createContextView } from "../context/view.tsx";

export interface WorkspaceShortcutOptions {
  readonly stopContinueKey?: string;
  readonly searchKey?: string;
}

export interface WorkspaceUiOptions extends WorkspaceShortcutOptions {
  readonly submitKey?: MultilineComposerOptions["submitKey"];
  readonly composerHeight?: number;
}

export interface ClientWorkspaceOptions extends WorkspaceUiOptions {
  readonly initialSnapshot: RuntimeClientSnapshot;
  readonly initialSnapshotFrame: Uint8Array;
  readonly pluginClient?: PluginContributionClient;
  readonly copyResult?: ResultCopy;
  /** Focuses a control when the frame being rendered publishes. */
  readonly requestFocus?: (nodeId: string) => void;
  readonly profilePeer: ProfileEditorPeer &
    Pick<
      RemoteProfilePeer,
      | "getAdmissionMetadata"
      | "pageRecordedSessions"
      | "pageSessionCatalog"
      | "getSessionMetadata"
      | "updateSessionMetadata"
      | "previewRecordedReply"
      | "pageRecordedMessages"
      | "pageRecordedAdmissions"
      | "pageSessionHistory"
      | "searchRecordedMessages"
      | "pageFilteredRecordedSessions"
    > &
    Partial<
      Pick<
        RemoteProfilePeer,
        | "getContextState"
        | "decideContextConsent"
        | "getMcpSettings"
        | "setMcpSettings"
        | "clearMcpSettings"
        | "getSessionUsage"
        | "getSessionContributors"
        | "getSavedSessionRequests"
        | "pageSavedSessionRequests"
        | "getSavedSidebar"
        | "subscribeSavedSidebarChanges"
        | "refreshSavedSidebar"
        | "getSelectionRevision"
        | "getSessionOriginal"
        | "getSessionOriginalRange"
        | "pinSessionOriginal"
        | "getSessionOriginalLifetime"
        | "getOriginalRetentionSettings"
        | "setOriginalRetentionSettings"
        | "listPlugins"
        | "listNetworkDestinations"
        | "setNetworkDestination"
        | "removeNetworkDestination"
        | "reviewPlugin"
        | "approvePlugin"
        | "updatePlugin"
        | "settlePluginUpdate"
        | "removePlugin"
        | "setPluginEnabled"
      >
    >;
  readonly requestResync: (reason: string) => void;
  readonly requestCommandResync?: (reason: string) => void;
  readonly sendFrame: RuntimeClientPeer;
  readonly providerLabel?: string;
  readonly nextDestination?: PrivateNextDestination;
  readonly nextDestinationForProfile?: (
    profileId: string,
  ) => PrivateNextDestination | null | undefined;
  readonly initialApproval?: PrivateRuntimeApproval;
  readonly initialCommandState?: PrivateRuntimeCommandState;
  readonly initialStopTarget?: RemoteActiveStopTarget;
  readonly approvalPeer?: Pick<RemoteProfilePeer, "decideApproval" | "stopSession"> &
    Partial<Pick<RemoteProfilePeer, "getApprovalOffers">>;
  readonly mcpPeer?: Pick<RemoteProfilePeer, "getMcpApprovalOffers" | "decideMcpApproval">;
  readonly pluginPeer?: Pick<RemoteProfilePeer, "getPluginApprovalOffers" | "decidePluginApproval">;
  readonly commandPeer?: Pick<
    RemoteProfilePeer,
    "decideCommandApproval" | "setCommandApprovalMode" | "revokeCommandGrant"
  > &
    Partial<Pick<RemoteProfilePeer, "getCommandApprovalOffers">>;
  readonly presentationMode?: PresentationMode;
  readonly presentation?: WorkspacePresentation;
  readonly queuePeer?: Pick<RemoteProfilePeer, "mutateQueue" | "stopAndContinue">;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasDialog(element: UIElement): boolean {
  const semantics = element.props["semantics"];
  return (
    (semantics !== null &&
      typeof semantics === "object" &&
      "role" in semantics &&
      semantics["role"] === "dialog") ||
    element.children.some(hasDialog)
  );
}

function matchesHistoryIdentity(value: unknown, expected: EventHistoryIdentity): boolean {
  return (
    record(value) &&
    value["runtimeId"] === expected.runtimeId &&
    value["historyId"] === expected.historyId &&
    value["sessionId"] === expected.sessionId
  );
}

function executionIdentity(value: unknown): ExecutionIdentity | undefined {
  if (
    !record(value) ||
    Object.keys(value).length !== 4 ||
    typeof value["profileId"] !== "string" ||
    typeof value["runId"] !== "string" ||
    typeof value["generation"] !== "string" ||
    typeof value["configRevision"] !== "string"
  )
    return undefined;
  return {
    profileId: value["profileId"],
    runId: value["runId"],
    generation: value["generation"],
    configRevision: value["configRevision"],
  };
}

interface StopTarget {
  readonly identity: EventHistoryIdentity;
  readonly submissionId: string;
  readonly execution: ExecutionIdentity;
}

interface StopRequest {
  readonly target: StopTarget;
  readonly status: "sending" | "pending" | "unknown" | "stopped";
  readonly outcomeUnknown?: boolean;
}

type CommandRecoveryTarget =
  | { readonly kind: "decision"; readonly target: CommandApprovalDecisionTarget }
  | {
      readonly kind: "mode";
      readonly from: RuntimeCommandSettingsSummary["mode"];
      readonly to: RuntimeCommandSettingsSummary["mode"];
    }
  | {
      readonly kind: "grant";
      readonly grant: RuntimeCommandSettingsSummary["grants"][number];
    };

type TransientUsageCall =
  | {
      readonly request: number;
      readonly provider: "responses";
      readonly inputTokens: number | null;
      readonly outputTokens: number | null;
      readonly totalTokens: number | null;
      readonly cachedInputTokens: number | null;
      readonly reasoningOutputTokens: number | null;
    }
  | {
      readonly request: number;
      readonly provider: "messages";
      readonly inputTokens: number | null;
      readonly outputTokens: number | null;
      readonly cacheCreationInputTokens: number | null;
      readonly cacheReadInputTokens: number | null;
    }
  | {
      readonly request: number;
      readonly provider: "generate-content";
      readonly promptTokens: number | null;
      readonly candidateTokens: number | null;
      readonly totalTokens: number | null;
      readonly cachedContentTokens: number | null;
      readonly thoughtTokens: number | null;
      readonly toolUsePromptTokens: number | null;
    };

interface TransientUsage {
  readonly identity: EventHistoryIdentity;
  readonly submissionId: string;
  readonly execution: ExecutionIdentity;
  readonly calls: readonly TransientUsageCall[];
}

function reportedCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function parseTransientUsage(value: Record<string, unknown>): TransientUsage | undefined {
  const identity = value["identity"];
  const execution = value["execution"];
  const submissionId = value["submissionId"];
  const rawCalls = value["calls"];
  if (
    !record(identity) ||
    typeof identity["runtimeId"] !== "string" ||
    typeof identity["historyId"] !== "string" ||
    typeof identity["sessionId"] !== "string" ||
    !record(execution) ||
    typeof execution["profileId"] !== "string" ||
    typeof execution["runId"] !== "string" ||
    typeof execution["generation"] !== "string" ||
    typeof execution["configRevision"] !== "string" ||
    typeof submissionId !== "string" ||
    submissionId.length === 0 ||
    submissionId.length > 256 ||
    submissionId.includes("\0") ||
    !Array.isArray(rawCalls) ||
    rawCalls.length === 0 ||
    rawCalls.length > 128
  )
    return undefined;

  const calls: TransientUsageCall[] = [];
  for (const [index, raw] of rawCalls.entries()) {
    if (!record(raw) || raw["request"] !== index + 1) return undefined;
    const request = index + 1;
    switch (raw["provider"]) {
      case "responses":
        calls.push({
          request,
          provider: "responses",
          inputTokens: reportedCount(raw["inputTokens"]),
          outputTokens: reportedCount(raw["outputTokens"]),
          totalTokens: reportedCount(raw["totalTokens"]),
          cachedInputTokens: reportedCount(raw["cachedInputTokens"]),
          reasoningOutputTokens: reportedCount(raw["reasoningOutputTokens"]),
        });
        break;
      case "messages":
        calls.push({
          request,
          provider: "messages",
          inputTokens: reportedCount(raw["inputTokens"]),
          outputTokens: reportedCount(raw["outputTokens"]),
          cacheCreationInputTokens: reportedCount(raw["cacheCreationInputTokens"]),
          cacheReadInputTokens: reportedCount(raw["cacheReadInputTokens"]),
        });
        break;
      case "generate-content":
        calls.push({
          request,
          provider: "generate-content",
          promptTokens: reportedCount(raw["promptTokens"]),
          candidateTokens: reportedCount(raw["candidateTokens"]),
          totalTokens: reportedCount(raw["totalTokens"]),
          cachedContentTokens: reportedCount(raw["cachedContentTokens"]),
          thoughtTokens: reportedCount(raw["thoughtTokens"]),
          toolUsePromptTokens: reportedCount(raw["toolUsePromptTokens"]),
        });
        break;
      default:
        return undefined;
    }
  }

  return Object.freeze({
    identity: Object.freeze({
      runtimeId: identity["runtimeId"],
      historyId: identity["historyId"],
      sessionId: identity["sessionId"],
    }),
    submissionId,
    execution: Object.freeze({
      profileId: execution["profileId"],
      runId: execution["runId"],
      generation: execution["generation"],
      configRevision: execution["configRevision"],
    }),
    calls: Object.freeze(calls),
  });
}

function currentTransientUsage(
  usage: TransientUsage | undefined,
  snapshot: RuntimeClientSnapshot,
  activeStop: RemoteActiveStopTarget | undefined,
): TransientUsage | undefined {
  if (!usage || usage.execution.profileId !== snapshot.profile.id) return undefined;
  const identity = snapshot.projection.identity;
  if (
    usage.identity.runtimeId !== identity.runtimeId ||
    usage.identity.historyId !== identity.historyId ||
    usage.identity.sessionId !== identity.sessionId
  )
    return undefined;
  const usageTarget: StopTarget = {
    identity: usage.identity,
    submissionId: usage.submissionId,
    execution: usage.execution,
  };
  const activeStopMatchesUsage =
    activeStop !== undefined && sameStopTarget(activeStop, usageTarget);
  if (activeStop && !activeStopMatchesUsage) return undefined;

  const usageSubmission = snapshot.projection.submissions.find(
    ({ submissionId }) => submissionId === usage.submissionId,
  );
  if (
    !usageSubmission ||
    usageSubmission.execution === null ||
    !sameExecution(usageSubmission.execution, usage.execution)
  )
    return undefined;

  const latestStartedSubmission = snapshot.projection.submissions
    .toReversed()
    .find(({ disposition }) => disposition === "started");
  if (usageSubmission.terminal === null) {
    return latestStartedSubmission?.submissionId === usage.submissionId || activeStopMatchesUsage
      ? usage
      : undefined;
  }

  const latestTerminalSubmission = snapshot.projection.submissions
    .toReversed()
    .find(({ terminal }) => terminal !== null);
  if (
    latestTerminalSubmission &&
    latestTerminalSubmission.submissionId !== usage.submissionId &&
    !activeStopMatchesUsage
  )
    return undefined;

  const completedStream = snapshot.projection.completedStreams.some((execution) =>
    sameExecution(execution, usage.execution),
  );
  return completedStream || activeStopMatchesUsage ? usage : undefined;
}

function usageCount(value: number | null): string {
  return value === null ? "unknown" : String(value);
}

/** A call whose provider reported nothing carries no information; show usage only when known. */
function transientUsageKnown(call: TransientUsageCall): boolean {
  const { request: _request, provider: _provider, ...counts } = call;
  return Object.values(counts).some((value) => value !== null);
}

function transientUsageLine(call: TransientUsageCall): string {
  switch (call.provider) {
    case "responses":
      return `Usage #${call.request} Responses · input ${usageCount(call.inputTokens)} · output ${usageCount(call.outputTokens)} · total ${usageCount(call.totalTokens)} · cached input ${usageCount(call.cachedInputTokens)} · reasoning output ${usageCount(call.reasoningOutputTokens)}`;
    case "messages":
      return `Usage #${call.request} Messages · input ${usageCount(call.inputTokens)} · output ${usageCount(call.outputTokens)} · cache write ${usageCount(call.cacheCreationInputTokens)} · cache read ${usageCount(call.cacheReadInputTokens)}`;
    case "generate-content":
      return `Usage #${call.request} Generate Content · prompt ${usageCount(call.promptTokens)} · candidate ${usageCount(call.candidateTokens)} · total ${usageCount(call.totalTokens)} · cached ${usageCount(call.cachedContentTokens)} · thought ${usageCount(call.thoughtTokens)} · tool-use prompt ${usageCount(call.toolUsePromptTokens)}`;
  }
}

function sameExecution(left: ExecutionIdentity, right: ExecutionIdentity): boolean {
  return (
    left.profileId === right.profileId &&
    left.runId === right.runId &&
    left.generation === right.generation &&
    left.configRevision === right.configRevision
  );
}

function sameHistoryIdentity(left: EventHistoryIdentity, right: EventHistoryIdentity): boolean {
  return (
    left.runtimeId === right.runtimeId &&
    left.historyId === right.historyId &&
    left.sessionId === right.sessionId
  );
}

function boundedActionLabel(value: unknown): string {
  if (typeof value !== "string") return "unavailable";
  return value.length <= 96 ? value : `${value.slice(0, 96)}…`;
}

function commandResultStatus(result: RuntimeCommandResultProjection): string {
  const action = result.action;
  const status =
    result.status === "completed"
      ? `Completed · exit ${result.exitCode ?? "unknown"}`
      : result.status === "failed"
        ? `Failed · ${result.reason ?? "execution error"}`
        : result.status === "denied"
          ? `Denied · ${result.reason ?? "policy"}`
          : `Outcome unknown · reconcile (${result.reason ?? "unknown"})`;
  const rows = [
    `Command ${result.callId} · ${boundedActionLabel(action["executable"])} · ${boundedActionLabel(action["cwd"])}`,
    `Profile ${result.execution.profileId} · run ${result.execution.runId} · ${status}`,
  ];
  if (result.decision)
    rows.push(`Decision mode ${result.decision.mode} · ${result.decision.source}`);
  if (result.stdout) {
    rows.push(
      `stdout${result.stdout.redacted ? " · sensitive values redacted" : result.stdout.transformed ? " · sanitized" : ""}${result.stdout.truncated ? " · preview truncated" : ""}: ${result.stdout.text || "(empty)"}`,
    );
  }
  if (result.stderr) {
    rows.push(
      `stderr${result.stderr.redacted ? " · sensitive values redacted" : result.stderr.transformed ? " · sanitized" : ""}${result.stderr.truncated ? " · preview truncated" : ""}: ${result.stderr.text || "(empty)"}`,
    );
  }
  if (result.cleanup) {
    const group =
      "groupEmpty" in result.cleanup
        ? result.cleanup.groupEmpty === true
          ? "empty"
          : result.cleanup.groupEmpty === false
            ? "not empty"
            : "unknown"
        : "not started";
    const detached =
      "detachedDescendants" in result.cleanup ? " · detached descendants not certified" : "";
    rows.push(
      `Cleanup ${result.cleanup.status} · ${result.cleanup.scope} · group ${group}${detached}`,
    );
  }
  if (result.action["redacted"] === true)
    rows.push("Sensitive command values were redacted in this preview.");
  if (result.status === "reconcile")
    rows.push(
      "Partial output is diagnostic only; the effect is unresolved and will not be replayed.",
    );
  return rows.join("\n");
}

function currentCommandResult(
  result: RuntimeCommandResultProjection | null,
  snapshot: RuntimeClientSnapshot,
): RuntimeCommandResultProjection | null {
  return result &&
    result.execution.profileId === snapshot.profile.id &&
    sameHistoryIdentity(result.identity, snapshot.projection.identity)
    ? result
    : null;
}

function sameCommandTarget(
  approval: PrivateRuntimeCommandApproval | null,
  target: CommandApprovalDecisionTarget,
): boolean {
  return (
    approval !== null &&
    approval.approvalId === target.approvalId &&
    approval.callId === target.callId &&
    sameExecution(approval.execution, target.execution) &&
    approval.bindings.decision === target.binding
  );
}

function sameFileApprovalTarget(
  approval: PrivateRuntimeApproval | null,
  target: PrivateRuntimeApproval,
): boolean {
  return (
    approval !== null &&
    approval.approvalId === target.approvalId &&
    approval.approvalBinding === target.approvalBinding &&
    sameExecution(approval.execution, target.execution) &&
    approval.operation === target.operation &&
    approval.principal?.kind === target.principal?.kind &&
    approval.principal?.provider === target.principal?.provider &&
    approval.principal?.model === target.principal?.model &&
    approval.grantId === target.grantId &&
    approval.path === target.path &&
    approval.resourcePath === target.resourcePath &&
    approval.expectedRevision === target.expectedRevision &&
    approval.replacementDigest === target.replacementDigest &&
    approval.replacement === target.replacement
  );
}

function sameStopTarget(left: StopTarget, right: StopTarget): boolean {
  return (
    left.identity.runtimeId === right.identity.runtimeId &&
    left.identity.historyId === right.identity.historyId &&
    left.identity.sessionId === right.identity.sessionId &&
    left.submissionId === right.submissionId &&
    sameExecution(left.execution, right.execution)
  );
}

function terminalTarget(value: Record<string, unknown>): StopTarget | undefined {
  const identity = value["identity"];
  const execution = value["execution"];
  if (
    (value["status"] !== "completed" &&
      value["status"] !== "failed" &&
      value["status"] !== "stopped") ||
    typeof value["submissionId"] !== "string" ||
    !record(value["snapshot"]) ||
    !record(identity) ||
    !record(execution) ||
    typeof identity["runtimeId"] !== "string" ||
    typeof identity["historyId"] !== "string" ||
    typeof identity["sessionId"] !== "string" ||
    typeof execution["profileId"] !== "string" ||
    typeof execution["runId"] !== "string" ||
    typeof execution["generation"] !== "string" ||
    typeof execution["configRevision"] !== "string"
  )
    return undefined;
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
  };
}

function approvalProjection(value: unknown): PrivateRuntimeApproval | undefined {
  if (!record(value) || !record(value["execution"]) || !record(value["principal"]))
    return undefined;
  const execution = value["execution"];
  const principal = value["principal"];
  const operation = value["operation"];
  if (
    ![
      "approvalId",
      "approvalBinding",
      "operation",
      "principal",
      "grantId",
      "path",
      "resourcePath",
      "expectedRevision",
      "replacementDigest",
      "replacement",
    ].every((key) => Object.hasOwn(value, key)) ||
    typeof value["approvalId"] !== "string" ||
    typeof value["approvalBinding"] !== "string" ||
    (operation !== "read" &&
      operation !== "edit" &&
      operation !== "create" &&
      operation !== "replace") ||
    principal["kind"] !== "model" ||
    (principal["provider"] !== "responses" &&
      principal["provider"] !== "messages" &&
      principal["provider"] !== "generate-content" &&
      principal["provider"] !== "chat-completions" &&
      principal["provider"] !== "bedrock-converse") ||
    typeof principal["model"] !== "string" ||
    typeof value["grantId"] !== "string" ||
    typeof value["path"] !== "string" ||
    typeof value["resourcePath"] !== "string" ||
    typeof value["expectedRevision"] !== "string" ||
    typeof value["replacementDigest"] !== "string" ||
    typeof value["replacement"] !== "string" ||
    typeof execution["profileId"] !== "string" ||
    typeof execution["runId"] !== "string" ||
    typeof execution["generation"] !== "string" ||
    typeof execution["configRevision"] !== "string"
  )
    return undefined;
  return {
    approvalId: value["approvalId"],
    approvalBinding: value["approvalBinding"],
    operation,
    principal: {
      kind: "model",
      provider: principal["provider"],
      model: principal["model"],
    },
    execution: {
      profileId: execution["profileId"],
      runId: execution["runId"],
      generation: execution["generation"],
      configRevision: execution["configRevision"],
    },
    grantId: value["grantId"],
    path: value["path"],
    resourcePath: value["resourcePath"],
    expectedRevision: value["expectedRevision"],
    replacementDigest: value["replacementDigest"],
    replacement: value["replacement"],
  };
}

function selectedProfileSnapshot(snapshot: RemoteWorkspaceSnapshot): {
  readonly snapshotFrame: Uint8Array;
  readonly runtime: RuntimeClientSnapshot;
} {
  return { snapshotFrame: snapshot.snapshotFrame, runtime: snapshot.runtime };
}

const toolbarText = (key: string, value: string) => ({ key, width: value.length });

function nextDestinationLabel(destination: PrivateNextDestination | undefined): string {
  if (!destination) return "Next: unknown";
  switch (destination.status) {
    case "unavailable":
      return "Next: unavailable";
    case "unknown":
      return "Next: unknown";
    case "configured": {
      const family =
        destination.family === "chat-completions"
          ? "Chat Completions"
          : destination.family === "generate-content"
            ? "Generate Content"
            : destination.family === "messages"
              ? "Messages"
              : destination.family === "bedrock-converse"
                ? "Bedrock Converse"
                : "Responses";
      return `Next: ${family} · ${destination.model}`;
    }
  }
}

/**
 * The runtime sends this conversation's history to whichever destination admits the next
 * message, so a change from the destination this client last used here must be visible.
 */
export function destinationChangeNotice(
  previous: PrivateNextDestination | undefined,
  next: PrivateNextDestination | undefined,
): string | undefined {
  if (previous?.status !== "configured" || next?.status !== "configured") return undefined;
  if (previous.family === next.family && previous.model === next.model) return undefined;
  return `Next message switches from ${nextDestinationLabel(previous).slice(6)} to ${nextDestinationLabel(next).slice(6)}; this conversation's history is sent to it`;
}

function historyKey(identity: RuntimeClientSnapshot["projection"]["identity"]): string {
  return JSON.stringify([identity.runtimeId, identity.historyId, identity.sessionId]);
}

function destinationForProfile(
  destination: PrivateNextDestination | undefined,
  profileId: string,
): PrivateNextDestination | undefined {
  return destination?.profileId === profileId ? destination : undefined;
}

function currentProfileInput(
  instance: ReturnType<typeof createProfileEditor>,
  commandId: string,
  input?: UIActionContext,
): boolean {
  return (
    !!input &&
    input.commandId === commandId &&
    (input.inputRoute === "keyboard" || input.inputRoute === "pointer") &&
    instance
      .getActionOrigins()
      .some((origin) => origin.commandId === commandId && origin.nodeId === input.nodeId)
  );
}

export function composerMaximumRows(rows = 3): number {
  if (!Number.isSafeInteger(rows) || rows < 1)
    throw new RangeError("--composer-max-rows requires a positive safe integer");
  return rows;
}

export function workspaceKeymap(options: WorkspaceShortcutOptions = {}) {
  const bindings = [
    {
      id: "workspace.stop-continue",
      title: "Stop and continue queue",
      source: "explicit-user" as const,
      keys: options.stopContinueKey ?? "Shift+Escape",
    },
    {
      id: "workspace.global-search-key",
      title: "Open global search",
      source: "explicit-user" as const,
      keys: options.searchKey ?? "Control+P",
    },
  ];
  const compiled = compileKeymap(
    [
      ...bindings,
      ...["Escape", "Enter", "Control+Enter", "Tab", "Shift+Tab", "F4"].map((key, index) => ({
        id: `reserved.${index}`,
        title: `Reserved composer or navigation shortcut ${key}`,
        source: "explicit-user" as const,
        keys: key,
      })),
    ],
    { prefixConflicts: "reject" },
  );
  if (!compiled.ok)
    throw new Error(
      "Invalid --search-key or --stop-continue-key: conflicts with a composer/navigation shortcut or is not a valid key sequence",
    );
  return bindings;
}

/** Owns one runtime session and its persistent session/profile presentations. */
export function createClientWorkspace(options: ClientWorkspaceOptions) {
  const keymap = workspaceKeymap(options);
  const composerHeight = composerMaximumRows(options.composerHeight);
  const presentation =
    options.presentation ?? selectPresentation(options.presentationMode ?? "full");
  let disposed = false;
  let workspaceDialogOpen = false;
  let transportAvailable = options.initialSnapshot.connection === "connected";
  let view: WorkspaceView =
    options.initialApproval || options.initialCommandState?.pendingApproval
      ? "approval"
      : "session";
  // Set when a pending approval pulled the workspace away from another view.
  let returnToSessionWhenSettled = false;
  let commandApprovalViewSelected = options.initialCommandState?.pendingApproval !== undefined;
  let mcpApproval: McpApproval | null = null;
  let mcpApprovalTarget: RemoteActiveStopTarget | undefined;
  let mcpApprovalOwner: Pick<RemoteActiveStopTarget, "identity" | "submissionId"> | undefined;
  let pluginApproval: PluginApproval | null = null;
  const pluginApprovalQueue: PluginApproval[] = [];
  const mcpApprovalQueue: {
    approval: McpApproval;
    target: RemoteActiveStopTarget;
    owner: Pick<RemoteActiveStopTarget, "identity" | "submissionId">;
  }[] = [];
  let runtimeSnapshot = options.initialSnapshot;
  const modelDraftState: ModelDraftState = {
    unknownDrafts: new Set(),
    pendingDrafts: new Set(),
    onPendingSettled: () => invalidate(),
  };
  function destinationPublicationNotice(profileId: string): string | undefined {
    return modelDraftState.pendingDrafts.has(profileId)
      ? "Destination update pending · Save and Save as copy held · wait before Read back draft"
      : modelDraftState.unknownDrafts.has(profileId)
        ? "Destination draft outcome unknown · Save and Save as copy held · Read back draft in Model destinations"
        : undefined;
  }
  function requireKnownDestinationDraft(profileId: string): void {
    if (disposed || !transportAvailable || runtimeSnapshot.connection !== "connected")
      throw new Error("Profile publication unavailable while disconnected");
    const notice = destinationPublicationNotice(profileId);
    if (notice) throw new Error(notice);
  }
  let mcpContextHistory: McpContextHistory | undefined;
  const getMcpContextHistory = () => (mcpContextHistory ??= new Map());
  const editorPeer: ProfileEditorPeer = {
    ...options.profilePeer,
    getMcpContextHistory,
    getLayoutSnapshot(profileId) {
      return !disposed &&
        transportAvailable &&
        runtimeSnapshot.connection === "connected" &&
        profileId === runtimeSnapshot.profile.id
        ? contributionReplacement?.snapshot
        : undefined;
    },
    saveDraft(profileId) {
      requireKnownDestinationDraft(profileId);
      return options.profilePeer.saveDraft(profileId);
    },
    saveDraftAsCopy(profileId, displayName) {
      requireKnownDestinationDraft(profileId);
      return options.profilePeer.saveDraftAsCopy(profileId, displayName);
    },
  };
  let transientUsage: TransientUsage | undefined;
  let editor!: ReturnType<typeof createProfileEditor>;
  let editorCreated = false;
  let editorLive = false;
  const confirmedProfileDeletions = new Map<string, Set<string>>();
  let closedAppearance: ProfileAppearancePreview | undefined;
  const currentPalette = (): PresentationPalette | undefined => {
    if (!editorCreated) return undefined;
    const preview = editorLive ? editor.appearancePreview() : closedAppearance;
    return preview?.profileId === runtimeSnapshot.profile.id
      ? paletteForAppearance(preview.theme, preview.settings)
      : undefined;
  };
  let nextDestination = options.nextDestination;
  let approval: PrivateRuntimeApproval | null = options.initialApproval ?? null;
  let commandApproval: PrivateRuntimeCommandApproval | null =
    options.initialCommandState?.pendingApproval ?? null;
  const commandApprovalQueue: PrivateRuntimeCommandApproval[] = [];
  let commandApprovalSettings: RuntimeCommandSettingsSummary = options.initialCommandState
    ?.settings ?? { mode: "always-ask", grants: Object.freeze([]) };
  let commandActiveStop = options.initialCommandState?.activeStop;
  let commandResult: RuntimeCommandResultProjection | null = null;
  let approvalStatus = approval ? "User decision required" : "";
  let approvalOutcomeUnknown: PrivateRuntimeApproval | null = null;
  let approvalPending = false;
  let commandApprovalStatus = commandApproval ? "User decision required" : "";
  let commandApprovalPending = false;
  let commandModeRequest = 0;
  const grantRevocationRequests = new Map<string, number>();
  let commandRecoveryTarget: CommandRecoveryTarget | undefined;
  let refreshingCommandView = false;
  let lastCommandApprovalViewKey: string | undefined;
  let activeStop = options.initialStopTarget;
  let continuationNotice = activeStop ? continuationStatus(activeStop) : undefined;
  // Destinations used by this client's own admissions, per conversation history.
  const admittedDestinations = new Map<string, PrivateNextDestination>();
  // Destination shown when each submission was sent; admission acknowledgments arrive later.
  const submittedDestinations = new Map<string, PrivateNextDestination | undefined>();
  let stopRequest: StopRequest | undefined;
  let approvalTarget: StopTarget | undefined =
    approval && activeStop && approvalBelongsToStop(approval.execution, activeStop)
      ? activeStop
      : undefined;
  let approvalOwner =
    approval && approvalTarget ? approvalEventOwner(approval.execution, approvalTarget) : undefined;
  if (approval && !approvalTarget) activeStop = undefined;
  let approvalOwnerResyncRequested = false;
  let stopProjectionNeedsResync = false;
  let approvalProjectionNeedsResync = false;
  let mcpCommandOwner = "";
  let mcpCommands: { serverId: string; command: string; prompt: string }[] = [];
  let mcpMappingsState: McpPromptMappingsState = "loading";
  let mcpPromptDraft: string | undefined;
  const mutateQueue = options.queuePeer?.mutateQueue;
  const shell = createRuntimeClientShell(
    options.initialSnapshot,
    (frame) => {
      try {
        const envelope = parseRpcEnvelope(frame);
        if (envelope.kind === "request" && envelope.method === "client.session.submit") {
          const params = envelope.params as Record<string, unknown> | undefined;
          const sequenceId = params?.["sequenceId"];
          if (typeof sequenceId === "string") {
            submittedDestinations.set(sequenceId, currentNextDestination());
            // Refused submissions are never acknowledged; keep only recent ones.
            if (submittedDestinations.size > 64)
              submittedDestinations.delete(submittedDestinations.keys().next().value ?? "");
          }
        }
      } catch {
        // Unparseable frames are the transport's to reject; they carry no destination.
      }
      return options.sendFrame(frame);
    },
    options.presentationMode === "full",
    currentPalette,
    options.presentationMode ?? "full",
    {
      height: composerHeight,
      ...(options.submitKey === undefined ? {} : { submitKey: options.submitKey }),
    },
    () => {
      if (
        disposed ||
        !transportAvailable ||
        runtimeSnapshot.connection !== "connected" ||
        runtimeSnapshot.projection.identity.runtimeId !==
          options.initialSnapshot.projection.identity.runtimeId
      )
        return undefined;
      const read = options.profilePeer.getSavedSidebar?.(runtimeSnapshot.profile.id);
      return read?.state.profileId === runtimeSnapshot.profile.id ? read : undefined;
    },
    (admitted) => {
      if (disposed) return;
      if (submittedDestinations.has(admitted.submissionId)) {
        const used = submittedDestinations.get(admitted.submissionId);
        submittedDestinations.delete(admitted.submissionId);
        // An unknown destination leaves nothing truthful to compare against.
        if (used?.status === "configured")
          admittedDestinations.set(historyKey(admitted.identity), used);
        else admittedDestinations.delete(historyKey(admitted.identity));
      }
      if (
        admitted.profileId !== runtimeSnapshot.profile.id ||
        !sameHistoryIdentity(admitted.identity, runtimeSnapshot.projection.identity)
      )
        return;
      const id = `user-${admitted.submissionId}`;
      if (runtimeSnapshot.transcript.some((entry) => entry.id === id)) return;
      const user = {
        id,
        kind: "user" as const,
        status: "completed" as const,
        title: "you",
        content: admitted.text.slice(0, 4_096),
      };
      const entries = [...runtimeSnapshot.transcript];
      const reply = entries.findIndex((entry) => entry.id === `assistant-${admitted.submissionId}`);
      entries.splice(reply < 0 ? entries.length : reply, 0, user);
      session.updateRuntimeSnapshot({ ...runtimeSnapshot, transcript: boundTranscript(entries) });
    },
    () => options.profilePeer.getSelectionRevision?.(runtimeSnapshot.profile.id),
    mutateQueue
      ? async (action, row) => {
          const queue = await mutateQueue(action, row);
          applyQueue(queue);
        }
      : undefined,
    (text) => {
      const match = /^\/(\S+)(?:\s+([\s\S]*))?$/u.exec(text.trim());
      const name = match?.[1];
      const navigationCommands = [...pluginNavigationCommands(), ...mcpNavigationCommands()];
      const known =
        name !== undefined &&
        navigationCommands.some((entry) => entry.label.toLowerCase() === name.toLowerCase());
      // Only an otherwise-unknown slash command might be a not-yet-loaded MCP prompt mapping.
      const hold = known ? undefined : mcpPromptCommandHold(text, mcpMappingsState);
      if (hold) {
        contributionStatus = hold;
        invalidate();
        return true;
      }
      if (
        !name ||
        !navigationCommands.some((entry) => entry.label.toLowerCase() === name.toLowerCase())
      )
        return false;
      if (!globalSearchContext().connected) return true;
      const commands = navigationCommands.filter(
        (entry) => entry.label.toLowerCase() === name.toLowerCase(),
      );
      if (commands.length === 1) commands[0]?.navigate(match?.[2]);
      // Typed in the composer, so Escape from the picker returns there.
      else showGlobalSearch(undefined, `/${name}`, match?.[2], shell.composerId);
      return true;
    },
  );
  let savedSidebarRead: Promise<void> | undefined;
  let savedSidebarReadOwner: string | undefined;
  let savedSidebarInterest: AbortController | undefined;
  let savedSidebarDirty = false;
  let savedSidebarReady = false;
  function withdrawSavedSidebar(): void {
    const interest = savedSidebarInterest;
    savedSidebarInterest = undefined;
    savedSidebarRead = undefined;
    savedSidebarReadOwner = undefined;
    savedSidebarDirty = false;
    interest?.abort();
  }
  function refreshSavedSidebar(): void {
    if (disposed || !transportAvailable || runtimeSnapshot.connection !== "connected") return;
    shell.source.invalidate?.();
    if (
      runtimeSnapshot.projection.identity.runtimeId !==
      options.initialSnapshot.projection.identity.runtimeId
    )
      return;
    if (options.profilePeer.getSavedSidebar?.(runtimeSnapshot.profile.id)) return;
    savedSidebarDirty = true;
    const ownerKey = `${runtimeSnapshot.projection.identity.runtimeId}\0${runtimeSnapshot.profile.id}`;
    if (savedSidebarRead && savedSidebarReadOwner === ownerKey) return;
    const refresh = options.profilePeer.refreshSavedSidebar?.bind(options.profilePeer);
    if (!refresh || !options.profilePeer.getSavedSidebar) return;
    savedSidebarDirty = false;
    const profileId = runtimeSnapshot.profile.id;
    const runtimeId = runtimeSnapshot.projection.identity.runtimeId;
    const interest = new AbortController();
    savedSidebarInterest = interest;
    let request: Promise<void>;
    try {
      request = refresh({ runtimeId, profileId }, interest.signal);
    } catch {
      withdrawSavedSidebar();
      savedSidebarDirty = false;
      return;
    }
    savedSidebarRead = request;
    savedSidebarReadOwner = ownerKey;
    const settled = (): void => {
      if (savedSidebarRead !== request) return;
      savedSidebarRead = undefined;
      if (savedSidebarInterest === interest) savedSidebarInterest = undefined;
      if (disposed || !transportAvailable || runtimeSnapshot.connection !== "connected") return;
      if (
        runtimeSnapshot.profile.id === profileId &&
        runtimeSnapshot.projection.identity.runtimeId === runtimeId
      )
        shell.source.invalidate?.();
      if (savedSidebarDirty) refreshSavedSidebar();
    };
    // The peer owns producer/cache fencing. Never apply a sidebar refresh as a session snapshot.
    void request.then(
      () => {
        settled();
        return undefined;
      },
      () => {
        settled();
        return undefined;
      },
    );
  }
  const session = createClientSession(
    (snapshot) => {
      if (disposed) return;
      const ownerChanged =
        runtimeSnapshot.profile.id !== snapshot.profile.id ||
        runtimeSnapshot.projection.identity.runtimeId !== snapshot.projection.identity.runtimeId;
      if (ownerChanged) withdrawSavedSidebar();
      runtimeSnapshot = snapshot;
      shell.updateSnapshot(snapshot);
      if (savedSidebarReady && ownerChanged) refreshSavedSidebar();
    },
    (reason) => {
      if (!disposed) options.requestResync(reason);
    },
  );
  session.setConnection(options.initialSnapshot.connection);
  const seeded = session.replaceSnapshot(options.initialSnapshotFrame, options.initialSnapshot);
  if (seeded.status !== "applied") {
    shell.dispose();
    throw new Error(`Initial runtime snapshot rejected: ${seeded.reason}`);
  }

  let editorClosed = true;
  let unsubscribeEditor: (() => void) | undefined;
  let contextAppearanceRead = "";
  const actions: Record<string, (context?: UIActionContext) => void | Promise<void>> = {};
  const contextView = createContextView({
    peer: options.profilePeer,
    stop: () => ({ disabled: currentTaskStopDisabled(), action: () => requestStop() }),
    identity: () =>
      !disposed &&
      transportAvailable &&
      view === "session" &&
      runtimeSnapshot.connection === "connected"
        ? {
            key: JSON.stringify([runtimeSnapshot.projection.identity, runtimeSnapshot.profile.id]),
            profileId: runtimeSnapshot.profile.id,
          }
        : undefined,
    settings: async () => {
      const owner = workspaceMainActionScope();
      await showProfiles();
      if (!disposed && owner === workspaceMainActionScope() && view === "profiles" && editorLive)
        editor.showContext();
    },
  });
  const unsubscribeContext = contextView.source.subscribe(invalidate);
  Object.assign(actions, contextView.actions);
  const originals = options.profilePeer.getSessionOriginal
    ? createOriginalOutputs(options.profilePeer, () =>
        !disposed && view === "session" && runtimeSnapshot.connection === "connected"
          ? JSON.stringify([runtimeSnapshot.profile.id, runtimeSnapshot.projection.identity])
          : undefined,
      )
    : undefined;
  const unsubscribeOriginals = originals?.source.subscribe(invalidate);
  if (originals) Object.assign(actions, originals.actions);
  const results = createResultView(
    options.profilePeer,
    () =>
      !disposed && view === "session" && runtimeSnapshot.connection === "connected"
        ? JSON.stringify([runtimeSnapshot.profile.id, runtimeSnapshot.projection.identity])
        : undefined,
    shell.composerId,
    options.copyResult,
  );
  if (options.profilePeer.pageSessionHistory)
    shell.setHistoryLoader(options.profilePeer.pageSessionHistory.bind(options.profilePeer));
  shell.setOriginalOpener((entry) => {
    void results.show(entry);
  });
  const unsubscribeResults = results.source.subscribe(invalidate);
  Object.assign(actions, results.actions);
  let globalSearch: ReturnType<typeof createGlobalSearch> | undefined;
  let unsubscribeGlobalSearch: (() => void) | undefined;
  let globalSearchGeneration = 0;
  let globalSettingFields: readonly GlobalSearchSettingField[] | undefined;
  let globalSettingsAvailable = false;
  let globalSettingsLookup: { owner: GlobalSearchContext } | undefined;
  let globalSettingsFailure: Readonly<{ owner: GlobalSearchContext; message: string }> | undefined;
  let globalSearchCommands: string[] = [];
  let globalSearchInvokerNodes: ReadonlySet<string> = new Set();
  let selectingSearchProfile = false;
  let recordedLibrary: RecordedSessionLibrary | undefined;
  let recordedLibraryState: RecordedLibraryState | undefined;
  let unsubscribeRecordedLibrary: (() => void) | undefined;
  let recordedLibraryGeneration = 0;
  let modelBrowser: ReturnType<typeof createModelBrowser> | undefined;
  let unsubscribeModelBrowser: (() => void) | undefined;
  let modelBrowserGeneration = 0;
  const modelBrowserActions = new Map<string, (input?: UIActionContext) => void>();
  let mcpSettings: McpSettingsEditor | undefined;
  let mcpSettingsOpen = false;
  let mcpSettingsGeneration = 0;
  let mcpSettingsIdentity = "";
  let unsubscribeMcpSettings: (() => void) | undefined;
  let mcpSettingsOrigins: readonly Readonly<{ commandId: string; nodeId: string }>[] = [];
  let mcpUnavailableDialogId = "";
  let mcpUnavailableCloseId = "";
  const mcpSettingsActions = new Map<string, (input?: UIActionContext) => void>();
  let pluginsPage: PluginsPage | undefined;
  let unsubscribePlugins: (() => void) | undefined;
  let pluginsIdentity = "";
  const pluginsInvokerId = allocateNodeId();
  const pluginsActions = new Map<string, (input?: UIActionContext) => void>();
  let contributionOwner = "";
  let contributionAttachment = "";
  let contributionGeneration = 0;
  let contributionReplacement: PublicResult<"client.contributions.snapshot"> | undefined;
  let unsubscribeContributions: (() => Promise<void>) | undefined;
  let portableViews: PortableContributionView[] = [];
  let portableSubscriptions: (() => void)[] = [];
  let contributionStatus = "";
  const portableScrollId = allocateNodeId();
  let portableOffset = 0;
  const portableActions = new Map<string, (input?: UIActionContext) => void>();
  let paletteReplacement: PublicResult<"client.contributions.snapshot"> | undefined;
  let pluginPaletteCommands: {
    id: string;
    label: string;
    owner: string;
    description: string;
    available: boolean;
    navigate: (text?: string) => void;
  }[] = [];

  function clearPortableViews(): void {
    portableOffset = 0;
    portableSubscriptions.forEach((unsubscribe) => unsubscribe());
    portableSubscriptions = [];
    portableViews.forEach((instance) => instance.dispose());
    portableViews = [];
    for (const [id, action] of portableActions)
      if (actions[id] === action) Reflect.deleteProperty(actions, id);
    portableActions.clear();
  }

  function detachContributions(): void {
    contributionGeneration++;
    contributionReplacement = undefined;
    globalSearch?.updateCommands();
    clearPortableViews();
    const unsubscribe = unsubscribeContributions;
    unsubscribeContributions = undefined;
    if (unsubscribe) void unsubscribe().catch(() => {});
  }

  function reconcileContributions(): void {
    const peer = options.pluginClient;
    const identity = runtimeSnapshot.projection.identity;
    const connected = transportAvailable && runtimeSnapshot.connection === "connected" && !disposed;
    const owner = connected && peer ? JSON.stringify([identity, runtimeSnapshot.profile.id]) : "";
    if (owner === contributionOwner) return;
    detachContributions();
    contributionOwner = owner;
    contributionStatus = "";
    if (!owner || !peer) return;
    contributionAttachment = randomUUID();
    const attachmentId = contributionAttachment;
    const generation = contributionGeneration;
    void peer
      .subscribeContributions(
        { attachmentId, identity, afterCursor: "0" },
        (replacement) => {
          if (disposed || generation !== contributionGeneration) return;
          if (JSON.stringify(replacement.snapshot.identity) !== JSON.stringify(identity)) return;
          const prior = contributionReplacement?.snapshot.cursor;
          const next = replacement.snapshot.cursor;
          if (prior?.streamId === next.streamId && BigInt(prior.sequence) > BigInt(next.sequence))
            return;
          const previousDeliveries = contributionReplacement?.snapshot.deliveries;
          const historyChanged =
            replacement.snapshot.deliveries.length !== (previousDeliveries?.length ?? 0) ||
            replacement.snapshot.deliveries.some(
              (item, index) => item.deliveryId !== previousDeliveries?.[index]?.deliveryId,
            );
          clearPortableViews();
          contributionReplacement = replacement;
          globalSearch?.updateCommands();
          portableViews = replacement.snapshot.deliveries.map(({ delivery }) =>
            createPortableContributionView({
              delivery,
              attachmentId,
              binding:
                delivery.kind === "notification"
                  ? null
                  : (replacement.viewBindings.find(
                      ({ scope }) =>
                        scope.viewId === delivery.view.scope.viewId &&
                        scope.viewRevision === delivery.view.scope.viewRevision &&
                        scope.pluginId === delivery.view.scope.pluginId &&
                        scope.pluginGeneration === delivery.view.scope.pluginGeneration,
                    ) ?? null),
              dispatch: (action) => peer.pluginViewAction(action),
            }),
          );
          portableSubscriptions = portableViews.map((instance) =>
            instance.source.subscribe(invalidate),
          );
          // Session snapshots project retained plugin content through the generic transcript.
          if (historyChanged) options.requestResync("plugin-history-changed");
          invalidate();
        },
        () => {
          if (disposed || generation !== contributionGeneration) return;
          contributionReplacement = undefined;
          clearPortableViews();
          contributionStatus = "Plugin contributions unavailable";
          invalidate();
        },
      )
      .then((unsubscribe) => {
        if (disposed || generation !== contributionGeneration) return unsubscribe();
        unsubscribeContributions = unsubscribe;
        return undefined;
      })
      .catch(() => {
        if (disposed || generation !== contributionGeneration) return;
        contributionStatus = "Plugin contributions unavailable";
        invalidate();
      });
  }

  function refreshPortableActions(): void {
    for (const [id, action] of portableActions)
      if (actions[id] === action) Reflect.deleteProperty(actions, id);
    portableActions.clear();
    if (view !== "session" || globalSearch?.isOpen() || pluginsPage || approval || commandApproval)
      return;
    for (const instance of portableViews) {
      for (const [id, childAction] of Object.entries(instance.actions)) {
        const action = (input?: UIActionContext) => {
          if (
            input &&
            actions[id] === action &&
            portableViews.includes(instance) &&
            retainedWorkspaceNodeIds.has(input.nodeId) &&
            !globalSearch?.isOpen()
          )
            void childAction(input);
        };
        actions[id] = action;
        portableActions.set(id, action);
      }
    }
    const scroll = (input?: UIActionContext) => {
      if (
        !input ||
        input.nodeId !== portableScrollId ||
        !retainedWorkspaceNodeIds.has(input.nodeId) ||
        (input.inputRoute !== "keyboard" && input.inputRoute !== "pointer") ||
        globalSearch?.isOpen() ||
        !portableViews.length
      )
        return;
      const key = input.key?.toLowerCase();
      portableOffset = Math.max(
        0,
        portableOffset +
          (key === "arrowup" ? -1 : key === "pageup" ? -10 : key === "pagedown" ? 10 : 1),
      );
      invalidate();
    };
    actions["workspace.plugin-scroll"] = scroll;
    portableActions.set("workspace.plugin-scroll", scroll);
  }

  let layoutRestored = false;
  function renderSessionContributions(
    context: Parameters<AppSource<number>["render"]>[1],
  ): UIElement {
    const layout = contributionReplacement?.snapshot;
    if (
      !layoutRestored &&
      layout?.layout?.some((selection) => selection.contents.length && !selection.collapsed) &&
      !layout.layout.some(
        (selection) =>
          selection.slot === "main-replacement" &&
          selection.contents.length &&
          !selection.collapsed,
      )
    )
      return renderPluginLayout(
        layout,
        (viewport) => shell.source.render(shell.source.getSnapshot(), { ...context, viewport }),
        context?.viewport,
      );
    const host = shell.source.render(shell.source.getSnapshot(), context);
    if (!portableViews.length) return host;
    const viewport = context?.viewport ?? { columns: 80, rows: 24 };
    const contributionRows = Math.max(1, Math.floor(viewport.rows / 3));
    const sessionRows = Math.max(1, viewport.rows - contributionRows);
    return (
      <Stack direction="column" className="col grow min-h-0">
        <Stack
          direction="column"
          className="col overflow-clip"
          style={{ layout: { height: { kind: "cells", value: sessionRows } } }}
        >
          {shell.source.render(shell.source.getSnapshot(), {
            ...context,
            viewport: { ...viewport, rows: sessionRows },
          })}
        </Stack>
        <ScrollArea
          id={portableScrollId}
          label="Plugin contributions"
          offsetRow={portableOffset}
          scrollCommandId="workspace.plugin-scroll"
          bindings={[
            createActionBinding({
              commandId: "workspace.plugin-scroll",
              title: "Scroll plugin contributions",
              keyboardRoutes: ["ArrowUp", "ArrowDown", "PageUp", "PageDown"].map((key) => ({
                keys: [key],
              })),
              pointerRoutes: [{ gesture: "scroll", button: null }],
            }),
          ]}
          className="col min-h-0 w-full"
          style={{ layout: { height: { kind: "cells", value: contributionRows } } }}
        >
          {portableViews.map((instance) =>
            instance.source.render(instance.source.getSnapshot(), {
              ...context,
              viewport: { ...viewport, rows: contributionRows },
            }),
          )}
        </ScrollArea>
      </Stack>
    );
  }
  let admissionPreview:
    | {
        readonly instance: ReturnType<typeof createAdmissionPreview>;
        readonly identityKey: string;
        readonly profileId: string;
        readonly generation: number;
      }
    | undefined;
  let unsubscribeAdmissionPreview: (() => void) | undefined;
  let admissionPreviewGeneration = 0;
  const admissionPreviewActions = new Map<string, (input?: UIActionContext) => void>();
  const recordedLibraryActions = new Map<
    string,
    (input?: UIActionContext) => void | Promise<void>
  >();
  let profileDialogOpen = false;
  let profileContentVisible = false;
  let retainedWorkspaceNodeIds: ReadonlySet<string> = new Set();
  let mainActionGeneration = 0;
  let mainActionScope = "";
  const profileActionBases = new Map<string, (context?: UIActionContext) => void | Promise<void>>();
  function workspaceMainActionScope(): string {
    return JSON.stringify([
      runtimeSnapshot.profile.id,
      runtimeSnapshot.projection.identity,
      runtimeSnapshot.connection,
      transportAvailable,
      activeStop?.identity,
      activeStop?.submissionId,
      activeStop?.execution,
    ]);
  }
  function profileOwnerScope(): string {
    return JSON.stringify([
      workspaceMainActionScope(),
      view,
      profileContentVisible,
      editorLive,
      editorClosed,
      globalSearch?.isOpen() ?? false,
      !!approval,
      !!commandApproval,
    ]);
  }
  function registerProfileAction(
    id: string,
    action: (context?: UIActionContext) => void | Promise<void>,
  ): void {
    profileActionBases.set(id, action);
    const generation = mainActionGeneration;
    const scope = profileOwnerScope();
    const instance = editor;
    const guarded = (input?: UIActionContext) => {
      if (
        disposed ||
        generation !== mainActionGeneration ||
        scope !== profileOwnerScope() ||
        actions[id] !== guarded ||
        instance !== editor ||
        !profileHostVisible() ||
        !input ||
        !retainedWorkspaceNodeIds.has(input.nodeId) ||
        !currentProfileInput(instance, id, input)
      )
        return;
      return action(input);
    };
    actions[id] = guarded;
  }
  function updateProfileOwner(): void {
    const scope = profileOwnerScope();
    if (scope === mainActionScope) return;
    mainActionScope = scope;
    mainActionGeneration++;
    for (const [id, action] of profileActionBases) registerProfileAction(id, action);
  }
  const globalSearchInvokerId = "workspace.global-search.invoker";
  const approvalView = createFileApprovalView(
    { approval, status: approvalStatus, pendingDecision: approvalPending },
    {
      approve: (target) => decideApproval("approve", target),
      deny: (target) => decideApproval("deny", target),
      ...(options.approvalPeer?.getApprovalOffers
        ? {
            consent: {
              load: options.approvalPeer.getApprovalOffers,
              decide: async (
                target: PrivateRuntimeApproval,
                decision: GrantDecision,
                choice: DisplayedGrantChoice,
              ) => {
                const peer = options.approvalPeer;
                if (!peer) throw new Error("Approval connection unavailable");
                if (
                  !transportAvailable ||
                  approvalPending ||
                  !sameFileApprovalTarget(approval, target)
                )
                  throw new Error("Displayed approval changed");
                try {
                  await peer.decideApproval(target, decision, choice);
                } catch (error) {
                  if (!disposed && sameFileApprovalTarget(approval, target)) {
                    approvalOutcomeUnknown = target;
                    approvalPending = true;
                    refreshApprovalView();
                    options.requestResync("file-approval-decision-outcome-unknown");
                  }
                  throw error;
                }
                if (sameFileApprovalTarget(approval, target))
                  setApproval(null, "Runtime accepted the displayed consent choice");
              },
              invalidate,
            },
          }
        : {}),
    },
  );
  const unsubscribeApproval = approvalView.source.subscribe(invalidate);
  const mcpApprovalView = options.mcpPeer
    ? createMcpApprovalView(options.mcpPeer, () => {
        advanceMcpApproval();
        returnToSessionIfSettled();
        invalidate();
      })
    : null;
  const unsubscribeMcpApproval = mcpApprovalView?.source.subscribe(invalidate);
  const pluginApprovalView = options.pluginPeer
    ? createPluginApprovalView(options.pluginPeer, (target) => {
        settlePluginApproval(target);
        returnToSessionIfSettled();
        invalidate();
      })
    : null;
  const unsubscribePluginApproval = pluginApprovalView?.source.subscribe(invalidate);
  const commandApprovalView = createCommandApprovalView(
    {
      approval: commandApproval,
      settings: commandApprovalSettings,
      status: commandApprovalStatus,
      pendingDecision: commandApprovalPending,
      stopStatus: commandStopStatus(),
    },
    {
      approve: (target) => decideCommandApproval("approve", target),
      deny: (target) => decideCommandApproval("deny", target),
      selectMode: (mode) => setCommandApprovalMode(mode),
      revokeGrant: (grantId) => revokeCommandGrant(grantId),
      ...(options.commandPeer?.getCommandApprovalOffers
        ? {
            consent: {
              load: options.commandPeer.getCommandApprovalOffers,
              decide: async (
                target: CommandApprovalDecisionTarget,
                decision: GrantDecision,
                choice: DisplayedGrantChoice,
              ) => {
                const peer = options.commandPeer;
                if (!peer) throw new Error("Command connection unavailable");
                if (
                  !transportAvailable ||
                  commandApprovalPending ||
                  !sameCommandDecisionTarget(target)
                )
                  throw new Error("Displayed command changed");
                try {
                  await peer.decideCommandApproval(target, decision, choice);
                } catch (error) {
                  if (!disposed && sameCommandDecisionTarget(target)) {
                    commandRecoveryTarget = { kind: "decision", target };
                    options.requestCommandResync?.("command-decision-outcome-unknown");
                  }
                  throw error;
                }
                if (sameCommandDecisionTarget(target))
                  setCommandApproval(null, "Runtime accepted the displayed consent choice");
              },
              invalidate,
            },
          }
        : {}),
    },
  );
  const unsubscribeCommandApproval = commandApprovalView.source.subscribe(invalidate);

  let savedUsage: ReturnType<typeof createSavedUsageView> | undefined;
  let unsubscribeSavedUsage: (() => void) | undefined;
  let savedUsageSelection: SavedUsageContext | undefined;
  let savedUsageScope: string | undefined;
  let savedUsageGeneration = 0;
  const savedUsageConnection = allocateNodeId();
  let savedUsageEntryKey: string | undefined;
  let savedUsageEntries: readonly {
    readonly submissionId: string;
    readonly label: string;
    readonly latest: boolean;
    readonly saved?: SavedSessionRequest;
  }[] = [];
  let savedUsageInvokerId = allocateNodeId();
  let savedUsageInvokerScope: string | undefined;
  let savedUsageSelector:
    | {
        entries: typeof savedUsageEntries;
        readonly scope: string;
        readonly profileId: string;
        readonly identity: EventHistoryIdentity;
        readonly generation: number;
        readonly dialogId: string;
        readonly previousId: string;
        readonly nextId: string;
        openId: string;
        readonly closeId: string;
        index: number;
        catalogStatus: string | undefined;
        page: { cursor: string; nextCursor: string | null; previous: string[] } | undefined;
        paged: boolean;
        pending: boolean;
        revision: number;
      }
    | undefined;
  const savedUsageActions = new Map<string, (input?: UIActionContext) => void>();
  const pendingSavedUsageActions = new Set<Promise<void>>();
  let savedUsageActionError = false;

  function savedUsageContextKey(submissionId?: string): string {
    return JSON.stringify([
      runtimeSnapshot.profile.id,
      runtimeSnapshot.projection.identity,
      transportAvailable,
      runtimeSnapshot.connection,
      submissionId === undefined
        ? null
        : runtimeSnapshot.projection.submissions.find(
            (submission) => submission.submissionId === submissionId,
          ),
    ]);
  }
  function savedUsageAvailable(): boolean {
    return (
      !disposed &&
      view === "session" &&
      transportAvailable &&
      runtimeSnapshot.connection === "connected" &&
      !recordedLibrary &&
      !modelBrowser &&
      !mcpSettingsOpen &&
      !admissionPreview &&
      !globalSearch?.isOpen() &&
      !profileDialogOpen &&
      !approval &&
      !commandApproval
    );
  }
  function detachSavedUsage(): void {
    savedUsageGeneration++;
    savedUsageSelector = undefined;
    for (const [id, action] of savedUsageActions) {
      if (actions[id] === action) Reflect.deleteProperty(actions, id);
    }
    savedUsageActions.clear();
    unsubscribeSavedUsage?.();
    unsubscribeSavedUsage = undefined;
    savedUsage?.dispose();
    savedUsage = undefined;
    savedUsageSelection = undefined;
    savedUsageScope = undefined;
    savedUsageActionError = false;
  }
  function updateSavedUsageContext(): void {
    const scope = savedUsageContextKey();
    if (savedUsageSelector && (savedUsageSelector.scope !== scope || !savedUsageAvailable()))
      detachSavedUsage();
    if (
      savedUsage &&
      (savedUsageScope !== savedUsageContextKey(savedUsageSelection?.submissionId) ||
        !savedUsageAvailable())
    )
      detachSavedUsage();
    const projection = runtimeSnapshot.projection;
    const terminalSubmissions = projection.submissions.filter(
      (submission) =>
        submission.terminal !== null &&
        submission.execution?.profileId === runtimeSnapshot.profile.id,
    );
    const latest = projection.recent
      .toReversed()
      .find(
        ({ event }) =>
          event.kind === "submission.terminal" &&
          event.outcome === "completed" &&
          terminalSubmissions.some(
            (submission) =>
              submission.submissionId === event.submissionId && submission.terminal === "completed",
          ),
      );
    const latestId =
      latest?.event.kind === "submission.terminal" ? latest.event.submissionId : undefined;
    const entryKey = JSON.stringify([scope, terminalSubmissions, latestId]);
    if (entryKey !== savedUsageEntryKey) {
      savedUsageEntryKey = entryKey;
      if (scope !== savedUsageInvokerScope) {
        savedUsageInvokerScope = scope;
        savedUsageInvokerId = allocateNodeId();
      }
      savedUsageEntries = terminalSubmissions.map((submission) => ({
        submissionId: submission.submissionId,
        latest: submission.submissionId === latestId,
        label: `Usage · ${submission.submissionId === latestId ? "latest completed" : submission.terminal} request ${submission.submissionId}`,
      }));
    }
  }
  function renderSavedUsageSelector(columns: number): UIElement | null {
    const selector = savedUsageSelector;
    if (!selector) return null;
    const selected = selector.entries[selector.index];
    const style = { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } };
    return (
      <Dialog
        id={selector.dialogId}
        label="Select saved request"
        open
        columns={columns}
        invokerId={savedUsageInvokerId}
        dismissible
        closeOnEscape
        closeOnOutsideClick={false}
        closeCommandId="savedUsage.select.close"
        close={null}
        className="col gap-0 p-1 bg-surface"
      >
        {renderMcpTaskControls(columns - 2)}
        <RichText
          columns={Math.max(1, columns - 4)}
          wrap
          gap={0}
          blocks={[
            { kind: "paragraph", text: selected?.label ?? "No saved request selected." },
            ...(selected?.saved
              ? [
                  {
                    kind: "paragraph" as const,
                    text: `Journal recovery: ${selected.saved.recovery}. Saved view: ${selected.saved.viewStatus ?? "unavailable"}. Admission sequence: ${selected.saved.admissionSequence}.`,
                  },
                ]
              : []),
            ...(selector.catalogStatus
              ? [{ kind: "paragraph" as const, text: selector.catalogStatus }]
              : []),
          ]}
        />
        <Text
          text={`Request ${selected ? selector.index + 1 : 0} of ${selector.entries.length}${selector.paged ? " on this page" : ""}. Opening does not read receipts.`}
        />
        <Stack direction="row" gap={1}>
          <Button
            id={selector.previousId}
            label="Previous"
            commandId="savedUsage.select.previous"
            disabled={
              selector.paged
                ? selector.pending || (selector.index === 0 && !selector.page?.previous.length)
                : selector.entries.length < 2
            }
            style={style}
          >
            Previous
          </Button>
          <Button
            id={selector.nextId}
            label="Next"
            commandId="savedUsage.select.next"
            disabled={
              selector.paged
                ? selector.pending ||
                  (selector.index >= selector.entries.length - 1 && !selector.page?.nextCursor)
                : selector.entries.length < 2
            }
            style={style}
          >
            Next
          </Button>
        </Stack>
        <Stack direction="row" gap={1}>
          <Button
            id={selector.openId}
            label="Open request"
            commandId="savedUsage.select.open"
            disabled={!selected || selector.pending}
            style={style}
          >
            Open request
          </Button>
          <Button
            id={selector.closeId}
            label="Close"
            commandId="savedUsage.select.close"
            style={style}
          >
            Close
          </Button>
        </Stack>
      </Dialog>
    );
  }
  function showSavedUsage(input?: UIActionContext): void {
    updateSavedUsageContext();
    if (
      !input ||
      input.commandId !== "workspace.saved-usage" ||
      input.nodeId !== savedUsageInvokerId ||
      (input.inputRoute !== "keyboard" && input.inputRoute !== "pointer") ||
      !options.profilePeer.getSessionUsage ||
      (!savedUsageEntries.length &&
        !options.profilePeer.getSavedSessionRequests &&
        !options.profilePeer.pageSavedSessionRequests) ||
      savedUsage ||
      savedUsageSelector ||
      !savedUsageAvailable()
    )
      return;
    closeGlobalSearch();
    const selector = {
      entries: savedUsageEntries,
      scope: savedUsageContextKey(),
      profileId: runtimeSnapshot.profile.id,
      identity: { ...runtimeSnapshot.projection.identity },
      generation: savedUsageGeneration,
      dialogId: allocateNodeId(),
      previousId: allocateNodeId(),
      nextId: allocateNodeId(),
      openId: allocateNodeId(),
      closeId: allocateNodeId(),
      index: Math.max(
        0,
        savedUsageEntries.findIndex((entry) => entry.latest),
      ),
      page: undefined as NonNullable<typeof savedUsageSelector>["page"],
      paged: !!options.profilePeer.pageSavedSessionRequests,
      pending: false,
      revision: 0,
      catalogStatus:
        options.profilePeer.getSavedSessionRequests || options.profilePeer.pageSavedSessionRequests
          ? "Reading saved request metadata…"
          : undefined,
    };
    savedUsageSelector = selector;
    bindSavedUsageSelector(selector);
    const readPage = options.profilePeer.pageSavedSessionRequests;
    const readCatalog = options.profilePeer.getSavedSessionRequests;
    if (readPage)
      trackSavedUsageRead(loadSavedUsagePage(selector, readPage.bind(options.profilePeer)));
    else if (readCatalog)
      trackSavedUsageRead(loadSavedUsageCatalog(selector, readCatalog.bind(options.profilePeer)));
    invalidate();
  }
  function trackSavedUsageRead(completion: Promise<void>): void {
    pendingSavedUsageActions.add(completion);
    void completion.then(
      () => void pendingSavedUsageActions.delete(completion),
      () => void pendingSavedUsageActions.delete(completion),
    );
  }
  function bindSavedUsageSelector(selector: NonNullable<typeof savedUsageSelector>): void {
    const revision = selector.revision;
    for (const [commandId, nodeId] of [
      ["savedUsage.select.previous", selector.previousId],
      ["savedUsage.select.next", selector.nextId],
      ["savedUsage.select.open", selector.openId],
      ["savedUsage.select.close", selector.closeId],
    ] as const) {
      const action = (context?: UIActionContext) => {
        updateSavedUsageContext();
        if (
          !context ||
          context.commandId !== commandId ||
          actions[commandId] !== action ||
          savedUsageSelector !== selector ||
          selector.revision !== revision ||
          !savedUsageAvailable() ||
          (context.inputRoute !== "keyboard" && context.inputRoute !== "pointer") ||
          (context.nodeId !== nodeId &&
            !(
              commandId === "savedUsage.select.close" &&
              context.inputRoute === "keyboard" &&
              context.nodeId === selector.dialogId
            ))
        )
          return;
        if (commandId === "savedUsage.select.close") detachSavedUsage();
        else if (commandId === "savedUsage.select.open") {
          const selected = selector.entries[selector.index];
          if (selected && !selector.pending) openSavedUsage(selected);
        } else if (selector.entries.length) {
          const direction = commandId === "savedUsage.select.previous" ? -1 : 1;
          const next = selector.index + direction;
          if (selector.paged) {
            if (selector.pending) return;
            if (next >= 0 && next < selector.entries.length) selector.index = next;
            else {
              const cursor =
                direction === 1 ? selector.page?.nextCursor : selector.page?.previous.at(-1);
              const read = options.profilePeer.pageSavedSessionRequests;
              if (!cursor || !read) return;
              trackSavedUsageRead(
                loadSavedUsagePage(selector, read.bind(options.profilePeer), cursor, direction),
              );
              invalidate();
              return;
            }
          } else
            selector.index =
              (selector.index + direction + selector.entries.length) % selector.entries.length;
          selector.revision++;
          selector.openId = allocateNodeId();
          bindSavedUsageSelector(selector);
        }
        invalidate();
      };
      savedUsageActions.set(commandId, action);
      actions[commandId] = action;
    }
  }
  async function loadSavedUsagePage(
    selector: NonNullable<typeof savedUsageSelector>,
    read: NonNullable<RemoteProfilePeer["pageSavedSessionRequests"]>,
    cursor?: string,
    direction = 1,
  ): Promise<void> {
    const revision = ++selector.revision;
    selector.pending = true;
    selector.openId = allocateNodeId();
    bindSavedUsageSelector(selector);
    const current = () => {
      updateSavedUsageContext();
      return (
        savedUsageSelector === selector &&
        selector.generation === savedUsageGeneration &&
        selector.revision === revision &&
        selector.scope === savedUsageContextKey() &&
        savedUsageAvailable()
      );
    };
    try {
      await Promise.resolve();
      if (!current()) return;
      const page = await read({ ...selector.identity }, cursor);
      if (!current()) return;
      if (
        page.profileId !== selector.profileId ||
        page.identity.runtimeId !== selector.identity.runtimeId ||
        page.identity.historyId !== selector.identity.historyId ||
        page.identity.sessionId !== selector.identity.sessionId ||
        (cursor !== undefined && page.cursor !== cursor)
      )
        throw new Error("Invalid saved request page");
      const selectedId = selector.entries[selector.index]?.submissionId;
      const previous = selector.page ? [...selector.page.previous] : [];
      if (cursor !== undefined && selector.page) {
        if (direction === 1) previous.push(selector.page.cursor);
        else previous.pop();
      }
      selector.entries = page.requests.map((saved) => {
        const live = savedUsageEntries.find((entry) => entry.submissionId === saved.submissionId);
        return Object.freeze({
          submissionId: saved.submissionId,
          label: live?.label ?? `Usage · saved request ${saved.submissionId}`,
          latest: live?.latest ?? false,
          saved: Object.freeze({ ...saved }),
        });
      });
      const retained = selector.entries.findIndex((entry) => entry.submissionId === selectedId);
      selector.index =
        retained >= 0 ? retained : direction === 1 ? 0 : Math.max(0, selector.entries.length - 1);
      selector.page = { cursor: page.cursor, nextCursor: page.nextCursor, previous };
      selector.catalogStatus =
        "Current saved metadata on this page; Refresh or Inspect reads evidence.";
    } catch {
      if (current())
        selector.catalogStatus =
          "Saved request metadata unavailable. Current page retained; navigate again to retry.";
    } finally {
      if (current()) {
        selector.pending = false;
        selector.revision++;
        selector.openId = allocateNodeId();
        bindSavedUsageSelector(selector);
        invalidate();
      }
    }
  }
  async function loadSavedUsageCatalog(
    selector: NonNullable<typeof savedUsageSelector>,
    read: NonNullable<RemoteProfilePeer["getSavedSessionRequests"]>,
  ): Promise<void> {
    const current = () => {
      updateSavedUsageContext();
      return (
        savedUsageSelector === selector &&
        savedUsageGeneration === selector.generation &&
        savedUsageAvailable()
      );
    };
    try {
      const catalog = await read(selector.profileId);
      if (!current()) return;
      if (
        catalog.profileId !== selector.profileId ||
        catalog.identity.runtimeId !== selector.identity.runtimeId ||
        catalog.identity.historyId !== selector.identity.historyId ||
        catalog.identity.sessionId !== selector.identity.sessionId
      ) {
        selector.catalogStatus = "Saved request metadata unavailable.";
      } else {
        const saved = catalog.requests.map((entry) => Object.freeze({ ...entry }));
        const selectedId = selector.entries[selector.index]?.submissionId;
        const live = selector.entries.map((entry) => {
          const request = saved.find((item) => item.submissionId === entry.submissionId);
          return Object.freeze(request ? { ...entry, saved: request } : { ...entry });
        });
        selector.entries = Object.freeze([
          ...live,
          ...saved
            .filter((entry) => !live.some((item) => item.submissionId === entry.submissionId))
            .map((entry) =>
              Object.freeze({
                submissionId: entry.submissionId,
                label: `Usage · saved request ${entry.submissionId}`,
                latest: false,
                saved: entry,
              }),
            ),
        ]);
        selector.index = Math.max(
          0,
          selector.entries.findIndex((entry) => entry.submissionId === selectedId),
        );
        selector.catalogStatus = catalog.truncated
          ? "Saved request metadata truncated at 64 requests; additional requests are not listed."
          : catalog.requests.length
            ? "Saved request metadata only; Refresh or Inspect reads evidence."
            : "No saved request metadata found.";
      }
    } catch {
      if (current()) selector.catalogStatus = "Saved request metadata unavailable.";
    } finally {
      if (current()) invalidate();
    }
  }
  function openSavedUsage(selected: (typeof savedUsageEntries)[number]): void {
    const selector = savedUsageSelector;
    const read = options.profilePeer.getSessionUsage;
    const submission = runtimeSnapshot.projection.submissions.find(
      (entry) => entry.submissionId === selected.submissionId,
    );
    if (
      !selector ||
      !read ||
      selector.entries[selector.index] !== selected ||
      selector.scope !== savedUsageContextKey() ||
      !savedUsageAvailable() ||
      (!selected.saved &&
        (!submission?.terminal || submission.execution?.profileId !== selector.profileId))
    )
      return;
    detachSavedUsage();
    savedUsageScope = savedUsageContextKey(selected.submissionId);
    const selection: SavedUsageContext = {
      identity: { ...selector.identity },
      profileId: selector.profileId,
      submissionId: selected.submissionId,
      connection: savedUsageConnection,
      generation: String(++savedUsageGeneration),
      connected: true,
      open: true,
      invokerId: savedUsageInvokerId,
    };
    savedUsageSelection = selection;
    const inspect = options.profilePeer.getSessionContributors;
    savedUsage = createSavedUsageView(
      selection,
      {
        getSessionUsage: read.bind(options.profilePeer),
        ...(inspect ? { getSessionContributors: inspect.bind(options.profilePeer) } : {}),
        getSubscriptionUsage: async () => {
          const profile = options.profilePeer.resolveDraft(selector.profileId);
          if (profile.sections.appearance.values["subscriptionUsage"] !== "show") return undefined;
          const refs = profile.sections.authReferences.values;
          const bindings = await options.profilePeer.listProviderBindings?.();
          const selectedBinding = bindings?.find(
            (binding) =>
              binding.credentialReference === refs["credentialReference"] &&
              binding.modelReference === refs["modelReference"],
          );
          return {
            accountReference:
              typeof refs["credentialReference"] === "string"
                ? refs["credentialReference"]
                : "unknown",
            usage: selectedBinding?.subscriptionUsage,
          };
        },
      },
      () => {
        detachSavedUsage();
        invalidate();
      },
      renderMcpTaskControls,
      selector.dialogId,
    );
    unsubscribeSavedUsage = savedUsage.source.subscribe(invalidate);
    refreshSavedUsageActions();
    invalidate();
  }
  function refreshSavedUsageActions(): void {
    const instance = savedUsage;
    if (!instance) return;
    for (const [id, action] of savedUsageActions) {
      if (actions[id] === action) Reflect.deleteProperty(actions, id);
    }
    savedUsageActions.clear();
    const generation = savedUsageGeneration;
    for (const [commandId, childAction] of Object.entries(instance.actions)) {
      const action = (context?: UIActionContext) => {
        updateSavedUsageContext();
        if (
          !context ||
          context.commandId !== commandId ||
          actions[commandId] !== action ||
          instance !== savedUsage ||
          generation !== savedUsageGeneration ||
          !savedUsageAvailable()
        )
          return;
        // Retain completion without holding native Close or current-task Stop behind a read.
        const result = childAction(context);
        if (result) {
          const completion = result.then(
            () => void pendingSavedUsageActions.delete(completion),
            () => {
              pendingSavedUsageActions.delete(completion);
              if (instance === savedUsage && generation === savedUsageGeneration) {
                savedUsageActionError = true;
                invalidate();
              }
            },
          );
          pendingSavedUsageActions.add(completion);
        }
      };
      savedUsageActions.set(commandId, action);
      actions[commandId] = action;
    }
  }

  function recordedLibraryContext(): RecordedLibraryContext {
    return {
      connectionId: JSON.stringify(runtimeSnapshot.projection.identity),
      profileId: runtimeSnapshot.profile.id,
      generation: recordedLibraryGeneration,
      connected: !disposed && transportAvailable && runtimeSnapshot.connection === "connected",
    };
  }

  function configuredModelPeer() {
    const peer = options.profilePeer;
    if (!peer.listProviderBindings || !peer.selectProviderBinding || !peer.loadDraft)
      return undefined;
    return {
      listProviderBindings: peer.listProviderBindings.bind(peer),
      selectProviderBinding: peer.selectProviderBinding.bind(peer),
      loadDraft: peer.loadDraft.bind(peer),
      ...(peer.providerAuth ? { providerAuth: peer.providerAuth.bind(peer) } : {}),
      ...(peer.listReportedModels
        ? { listReportedModels: peer.listReportedModels.bind(peer) }
        : {}),
    };
  }

  function modelBrowserContext() {
    return {
      profileId: runtimeSnapshot.profile.id,
      sessionId: JSON.stringify([
        runtimeSnapshot.projection.identity,
        runtimeSnapshot.projection.submissions.findLast((item) => item.disposition === "started")
          ?.execution,
      ]),
      generation: modelBrowserGeneration,
      open: !!modelBrowser && view === "session" && !disposed,
      connected: !disposed && transportAvailable && runtimeSnapshot.connection === "connected",
    };
  }

  function mcpSettingsContext() {
    return {
      ...modelBrowserContext(),
      generation: mcpSettingsGeneration,
      open: mcpSettingsOpen && view === "session" && !disposed,
    };
  }

  function closeMcpSettings(): void {
    mcpSettingsOpen = false;
    mcpSettingsGeneration++;
    mcpCommandOwner = "";
    unsubscribeMcpSettings?.();
    unsubscribeMcpSettings = undefined;
    const instance = mcpSettings;
    mcpSettings = undefined;
    instance?.dispose();
    mcpSettingsOrigins = [];
    refreshMcpSettingsActions();
  }

  function mcpSettingsVisible(): boolean {
    return mcpSettingsOpen && view === "session" && !disposed && !globalSearch?.isOpen();
  }

  function refreshMcpSettingsActions(): void {
    for (const [id, action] of mcpSettingsActions) {
      if (actions[id] === action) Reflect.deleteProperty(actions, id);
    }
    mcpSettingsActions.clear();
    if (!mcpSettingsVisible()) return;
    const instance = mcpSettings;
    const captured = JSON.stringify(mcpSettingsContext());
    const origins = instance?.getActionOrigins() ?? mcpSettingsOrigins;
    const childActions = instance?.actions ?? {
      "mcp.close": () => {
        closeMcpSettings();
        invalidate();
      },
    };
    for (const [commandId, childAction] of Object.entries(childActions)) {
      const action = (input?: UIActionContext) => {
        if (
          !input ||
          input.commandId !== commandId ||
          (input.inputRoute !== "keyboard" && input.inputRoute !== "pointer") ||
          !origins.some(
            (origin) => origin.commandId === commandId && origin.nodeId === input.nodeId,
          ) ||
          actions[commandId] !== action ||
          instance !== mcpSettings ||
          !mcpSettingsVisible() ||
          captured !== JSON.stringify(mcpSettingsContext())
        )
          return;
        // Pending preference requests must not hold modal Close or current-task Stop.
        void childAction(input);
      };
      mcpSettingsActions.set(commandId, action);
      actions[commandId] = action;
    }
  }

  function renderMcpTaskControls(columns: number): UIElement {
    return (
      <Stack direction="row" gap={1}>
        <Button
          id={currentStopControls().task}
          label="Stop current task"
          commandId="workspace.stop"
          disabled={currentTaskStopDisabled()}
          style={{
            layout: {
              height: { kind: "cells", value: 1 },
              padding: 0,
              width: { kind: "cells", value: 18 },
            },
          }}
        >
          Stop current task
        </Button>
        <RichText
          columns={Math.max(1, columns - 19)}
          wrap
          gap={0}
          blocks={[
            {
              kind: "paragraph",
              text:
                currentTaskStopStatus() ||
                (currentTaskStopDisabled()
                  ? "No cancellable current task"
                  : "Current task active · Stop available"),
            },
          ]}
        />
      </Stack>
    );
  }

  function replaceMcpSettingsOwner(): void {
    unsubscribeMcpSettings?.();
    unsubscribeMcpSettings = undefined;
    const previous = mcpSettings;
    mcpSettings = undefined;
    previous?.dispose();
    mcpSettingsOrigins = [];
    mcpUnavailableDialogId = allocateNodeId();
    mcpUnavailableCloseId = allocateNodeId();
    const peer = options.profilePeer;
    if (peer.getMcpSettings && peer.setMcpSettings && peer.clearMcpSettings) {
      mcpSettings = createMcpSettingsEditor({
        peer: {
          getMcpSettings: peer.getMcpSettings.bind(peer),
          setMcpSettings: peer.setMcpSettings.bind(peer),
          clearMcpSettings: peer.clearMcpSettings.bind(peer),
        },
        ...(peer.getMcpCredentialStatus && peer.setMcpBearerToken && peer.clearMcpCredential
          ? {
              credentials: {
                getMcpCredentialStatus: peer.getMcpCredentialStatus.bind(peer),
                setMcpBearerToken: peer.setMcpBearerToken.bind(peer),
                clearMcpCredential: peer.clearMcpCredential.bind(peer),
              },
            }
          : {}),
        ...(peer.listMcpConnections &&
        peer.connectMcpServer &&
        peer.disconnectMcpServer &&
        peer.refreshMcpTools
          ? {
              connections: {
                listMcpConnections: peer.listMcpConnections.bind(peer),
                connectMcpServer: peer.connectMcpServer.bind(peer),
                disconnectMcpServer: peer.disconnectMcpServer.bind(peer),
                refreshMcpTools: peer.refreshMcpTools.bind(peer),
              },
            }
          : {}),
        contexts: peer,
        getContextHistory: getMcpContextHistory,
        onPromptInput: (text) => {
          const draft = shell.draft.snapshot.value;
          const next = draft === mcpPromptDraft ? text : `${draft}${draft ? "\n\n" : ""}${text}`;
          if (next.length > 4096)
            throw new Error("Prompt exceeds composer capacity; read stored output");
          shell.draft.setValue(next);
          mcpPromptDraft = undefined;
        },
        getIdentity: mcpSettingsContext,
        onClose: () => {
          closeMcpSettings();
          invalidate();
        },
        invokerId: globalSearchInvokerId,
        renderTaskControls: renderMcpTaskControls,
      });
      unsubscribeMcpSettings = mcpSettings.source.subscribe(invalidate);
    }
    mcpSettingsIdentity = JSON.stringify(mcpSettingsContext());
  }

  function showMcpSettings(): void {
    if (!globalSearchContext().connected) return;
    closeGlobalSearch();
    detachSavedUsage();
    closeRecordedLibrary();
    closeAdmissionPreview();
    closeModelBrowser();
    closeMcpSettings();
    view = "session";
    mcpSettingsOpen = true;
    replaceMcpSettingsOwner();
    invalidate();
  }

  function closePlugins(): void {
    unsubscribePlugins?.();
    unsubscribePlugins = undefined;
    pluginsPage?.dispose();
    pluginsPage = undefined;
    for (const [id, action] of pluginsActions) {
      if (actions[id] === action) Reflect.deleteProperty(actions, id);
    }
    pluginsActions.clear();
  }

  function showPlugins(): void {
    const peer = options.profilePeer;
    if (
      disposed ||
      !globalSearchContext().connected ||
      !peer.listPlugins ||
      !peer.reviewPlugin ||
      !peer.approvePlugin ||
      !peer.updatePlugin ||
      !peer.settlePluginUpdate ||
      !peer.removePlugin ||
      !peer.setPluginEnabled
    )
      return;
    showSession();
    pluginsIdentity = JSON.stringify(modelBrowserContext());
    pluginsPage = createPluginsPage({
      peer: {
        listPlugins: peer.listPlugins.bind(peer),
        ...(peer.listNetworkDestinations
          ? { listNetworkDestinations: peer.listNetworkDestinations.bind(peer) }
          : {}),
        ...(peer.setNetworkDestination
          ? { setNetworkDestination: peer.setNetworkDestination.bind(peer) }
          : {}),
        ...(peer.removeNetworkDestination
          ? { removeNetworkDestination: peer.removeNetworkDestination.bind(peer) }
          : {}),
        reviewPlugin: peer.reviewPlugin.bind(peer),
        approvePlugin: peer.approvePlugin.bind(peer),
        updatePlugin: peer.updatePlugin.bind(peer),
        settlePluginUpdate: peer.settlePluginUpdate.bind(peer),
        removePlugin: peer.removePlugin.bind(peer),
        setPluginEnabled: peer.setPluginEnabled.bind(peer),
      },
      connected: () =>
        globalSearchContext().connected &&
        pluginsIdentity === JSON.stringify(modelBrowserContext()),
      onClose: () => {
        closePlugins();
        invalidate();
      },
      invokerId: pluginsInvokerId,
    });
    unsubscribePlugins = pluginsPage.source.subscribe(invalidate);
    void pluginsPage.refresh();
    invalidate();
  }

  function refreshPluginsActions(): void {
    for (const [id, action] of pluginsActions) {
      if (actions[id] === action) Reflect.deleteProperty(actions, id);
    }
    pluginsActions.clear();
    const instance = pluginsPage;
    if (!instance || globalSearch?.isOpen()) return;
    for (const [commandId, childAction] of Object.entries(instance.actions)) {
      const action = (input?: UIActionContext) => {
        if (
          input &&
          instance === pluginsPage &&
          actions[commandId] === action &&
          retainedWorkspaceNodeIds.has(input.nodeId) &&
          !globalSearch?.isOpen()
        )
          void childAction(input);
      };
      actions[commandId] = action;
      pluginsActions.set(commandId, action);
    }
  }

  function renderMcpSettings(context: Parameters<AppSource<number>["render"]>[1]): UIElement {
    const rendered = mcpSettings ? (
      mcpSettings.source.render(mcpSettings.source.getSnapshot(), context)
    ) : (
      <Dialog
        id={mcpUnavailableDialogId}
        open={mcpSettingsOpen}
        label="MCP preferences"
        title="MCP preferences"
        columns={context?.viewport.columns ?? 80}
        invokerId={globalSearchInvokerId}
        dismissible
        closeCommandId="mcp.close"
        closeLabel="Close"
        closeId={mcpUnavailableCloseId}
        style={{ layout: { padding: 0, gap: 0 } }}
        partStyles={{
          close: { style: { layout: { height: { kind: "cells", value: 1 }, padding: 0 } } },
        }}
      >
        <Stack direction="column">
          {renderMcpTaskControls(context?.viewport.columns ?? 80)}
          <Text>Unavailable · this connection does not support MCP settings methods.</Text>
          <Text>Preferences do not grant permission, connect, or activate servers.</Text>
        </Stack>
      </Dialog>
    );
    if (!mcpSettings) {
      const close = Button({ id: mcpUnavailableCloseId, label: "Close" });
      mcpSettingsOrigins = [
        ...collectSceneNodeIds({ ...rendered, children: [] }),
        ...collectSceneNodeIds(close),
      ].map((nodeId) => ({ commandId: "mcp.close", nodeId }));
    }
    return rendered;
  }

  function closeModelBrowser(): void {
    modelBrowserGeneration++;
    unsubscribeModelBrowser?.();
    unsubscribeModelBrowser = undefined;
    const instance = modelBrowser;
    modelBrowser = undefined;
    instance?.dispose();
    refreshModelBrowserActions();
  }

  function modelBrowserVisible(): boolean {
    return !!modelBrowser && view === "session" && !disposed && !globalSearch?.isOpen();
  }

  function refreshModelBrowserActions(): void {
    for (const [id, action] of modelBrowserActions) {
      if (actions[id] === action) Reflect.deleteProperty(actions, id);
    }
    modelBrowserActions.clear();
    const instance = modelBrowser;
    if (!instance || !modelBrowserVisible()) return;
    const captured = modelBrowserContext();
    const origins = instance.getActionOrigins();
    for (const [commandId, childAction] of Object.entries(instance.actions)) {
      const action = (input?: UIActionContext) => {
        const live = modelBrowserContext();
        if (
          !input ||
          input.commandId !== commandId ||
          !origins.some(
            (origin) => origin.commandId === commandId && origin.nodeId === input.nodeId,
          ) ||
          (input.inputRoute !== "keyboard" && input.inputRoute !== "pointer") ||
          actions[commandId] !== action ||
          instance !== modelBrowser ||
          !modelBrowserVisible() ||
          captured.profileId !== live.profileId ||
          captured.sessionId !== live.sessionId ||
          captured.generation !== live.generation ||
          captured.connected !== live.connected
        )
          return;
        // A pending provider request must not hold Close or current-task Stop.
        void childAction(input);
      };
      modelBrowserActions.set(commandId, action);
      actions[commandId] = action;
    }
  }

  function showModelBrowser(): void {
    const peer = configuredModelPeer();
    if (!peer || !globalSearchContext().connected) return;
    closeGlobalSearch();
    detachSavedUsage();
    closeRecordedLibrary();
    closeAdmissionPreview();
    closeModelBrowser();
    closeMcpSettings();
    view = "session";
    modelBrowser = createModelBrowser(
      peer,
      modelBrowserContext,
      () => {
        closeModelBrowser();
        invalidate();
      },
      globalSearchInvokerId,
      modelDraftState,
      () => (
        <Stack direction="column">
          <Text text="Escape closes this browser · Stop current task cancels admitted work" />
          <Button
            id={currentStopControls().models}
            label="Stop current task"
            commandId="workspace.stop"
            disabled={currentTaskStopDisabled()}
          />
          <Text
            text={
              currentTaskStopStatus() ||
              (currentTaskStopDisabled()
                ? "No cancellable current task"
                : "Current task active · Stop available")
            }
          />
        </Stack>
      ),
    );
    unsubscribeModelBrowser = modelBrowser.source.subscribe(invalidate);
    invalidate();
  }

  function admissionPreviewContext() {
    const identity = runtimeSnapshot.projection.identity;
    return {
      identityKey: JSON.stringify([identity.runtimeId, identity.historyId, identity.sessionId]),
      profileId: runtimeSnapshot.profile.id,
      connected: !disposed && transportAvailable && runtimeSnapshot.connection === "connected",
    };
  }

  function currentAdmissionPreviewTarget(): StopTarget | undefined {
    const target = activeStop;
    const context = admissionPreviewContext();
    const identity = runtimeSnapshot.projection.identity;
    if (
      !context.connected ||
      !target ||
      target.status !== "active" ||
      target.execution.profileId !== context.profileId ||
      target.identity.runtimeId !== identity.runtimeId ||
      target.identity.historyId !== identity.historyId ||
      target.identity.sessionId !== identity.sessionId
    )
      return undefined;
    const submission = runtimeSnapshot.projection.submissions.find(
      ({ submissionId }) => submissionId === target.submissionId,
    );
    if (
      !submission ||
      submission.terminal !== null ||
      submission.execution === null ||
      !sameExecution(submission.execution, target.execution)
    )
      return undefined;
    return {
      identity: { ...target.identity },
      submissionId: target.submissionId,
      execution: { ...target.execution },
    };
  }

  function admissionPreviewVisible(): boolean {
    const context = admissionPreviewContext();
    return (
      admissionPreview !== undefined &&
      admissionPreview.generation === admissionPreviewGeneration &&
      admissionPreview.identityKey === context.identityKey &&
      admissionPreview.profileId === context.profileId &&
      context.connected &&
      !recordedLibrary &&
      !globalSearch?.isOpen() &&
      view === "session" &&
      !disposed
    );
  }

  function closeAdmissionPreview(): void {
    admissionPreviewGeneration++;
    const current = admissionPreview;
    if (!current) return;
    unsubscribeAdmissionPreview?.();
    unsubscribeAdmissionPreview = undefined;
    admissionPreview = undefined;
    current.instance.dispose();
    refreshAdmissionPreviewActions();
  }

  function refreshAdmissionPreviewActions(): void {
    for (const [commandId, action] of admissionPreviewActions) {
      if (actions[commandId] === action) Reflect.deleteProperty(actions, commandId);
    }
    admissionPreviewActions.clear();
    const current = admissionPreview;
    if (!current || !admissionPreviewVisible()) return;
    const captured = admissionPreviewContext();
    const bindings = [
      {
        commandId: "session.admission.preview",
        nodeId: current.instance.previewNodeId,
        run: () => {
          void current.instance.preview();
        },
      },
      {
        commandId: "session.admission.preview.close",
        nodeId: current.instance.closeNodeId,
        run: () => {
          closeAdmissionPreview();
          invalidate();
        },
      },
    ] as const;
    for (const { commandId, nodeId, run } of bindings) {
      const action = (input?: UIActionContext) => {
        const live = admissionPreviewContext();
        if (
          !input ||
          input.commandId !== commandId ||
          input.nodeId !== nodeId ||
          (input.inputRoute !== "keyboard" && input.inputRoute !== "pointer") ||
          actions[commandId] !== action ||
          admissionPreview !== current ||
          !admissionPreviewVisible() ||
          current.generation !== admissionPreviewGeneration ||
          captured.identityKey !== live.identityKey ||
          captured.profileId !== live.profileId ||
          captured.connected !== live.connected
        )
          return;
        run();
      };
      admissionPreviewActions.set(commandId, action);
      actions[commandId] = action;
    }
  }

  function reconcileAdmissionPreview(): void {
    if (!admissionPreview) return;
    const context = admissionPreviewContext();
    if (
      view !== "session" ||
      !context.connected ||
      admissionPreview.identityKey !== context.identityKey ||
      admissionPreview.profileId !== context.profileId
    )
      closeAdmissionPreview();
  }

  async function showAdmissionPreview(): Promise<void> {
    if (disposed) return;
    const target = currentAdmissionPreviewTarget();
    if (!target) return;
    closeGlobalSearch();
    detachSavedUsage();
    closeRecordedLibrary();
    closeAdmissionPreview();
    closeModelBrowser();
    closeMcpSettings();
    view = "session";
    const context = admissionPreviewContext();
    const pendingGeneration = admissionPreviewGeneration;
    const captured = globalSearchContext();
    // Static imports would load optional route layouts before navigation.
    const { createAdmissionPreview } = await import("../sessions/preview.tsx");
    const liveTarget = currentAdmissionPreviewTarget();
    if (
      disposed ||
      pendingGeneration !== admissionPreviewGeneration ||
      !sameSearchContext(captured) ||
      view !== "session" ||
      !liveTarget ||
      !sameStopTarget(target, liveTarget)
    )
      return;
    const selection: AdmissionPreviewSelection = {
      profileId: target.execution.profileId,
      sessionId: target.identity.sessionId,
      generation: target.execution.generation,
      connection: "connected",
      submissionId: target.submissionId,
    };
    const instance = createAdmissionPreview(selection, options.profilePeer);
    admissionPreview = {
      instance,
      identityKey: context.identityKey,
      profileId: context.profileId,
      generation: ++admissionPreviewGeneration,
    };
    unsubscribeAdmissionPreview = instance.source.subscribe(invalidate);
    invalidate();
  }

  function closeRecordedLibrary(): void {
    recordedLibraryGeneration++;
    unsubscribeRecordedLibrary?.();
    unsubscribeRecordedLibrary = undefined;
    const instance = recordedLibrary;
    recordedLibrary = undefined;
    instance?.dispose();
    refreshRecordedLibraryActions();
  }

  function recordedLibraryVisible(): boolean {
    return !!recordedLibrary && view === "session" && !globalSearch?.isOpen() && !disposed;
  }

  function refreshRecordedLibraryActions(): void {
    for (const [id, action] of recordedLibraryActions) {
      if (actions[id] === action) Reflect.deleteProperty(actions, id);
    }
    recordedLibraryActions.clear();
    const instance = recordedLibrary;
    if (!instance || !recordedLibraryVisible()) return;
    const captured = recordedLibraryContext();
    for (const [commandId, childAction] of Object.entries(instance.actions)) {
      const action = (input?: UIActionContext) => {
        const live = recordedLibraryContext();
        if (
          !input ||
          input.commandId !== commandId ||
          (input.inputRoute !== "keyboard" && input.inputRoute !== "pointer") ||
          actions[commandId] !== action ||
          instance !== recordedLibrary ||
          !recordedLibraryVisible() ||
          captured.connectionId !== live.connectionId ||
          captured.profileId !== live.profileId ||
          captured.generation !== live.generation ||
          captured.connected !== live.connected
        )
          return;
        // Keep Close and Stop responsive while an explicit page read is pending.
        void childAction(input);
      };
      recordedLibraryActions.set(commandId, action);
      actions[commandId] = action;
    }
  }

  async function showRecordedLibrary(selection?: RecordedLibrarySelection): Promise<void> {
    if (disposed) return;
    closeGlobalSearch();
    detachSavedUsage();
    closeAdmissionPreview();
    closeRecordedLibrary();
    closeModelBrowser();
    closeMcpSettings();
    view = "session";
    const pendingGeneration = recordedLibraryGeneration;
    const captured = globalSearchContext();
    // Static imports would load the entire recorded-history graph at startup.
    const { createRecordedSessionLibrary } = await import("../sessions/library.tsx");
    if (
      disposed ||
      pendingGeneration !== recordedLibraryGeneration ||
      !sameSearchContext(captured) ||
      view !== "session"
    )
      return;
    recordedLibraryState ??= { names: new Map(), queries: new Map(), pending: new Map() };
    recordedLibrary = createRecordedSessionLibrary(
      recordedLibraryContext(),
      options.profilePeer,
      showSession,
      recordedLibraryState,
    );
    unsubscribeRecordedLibrary = recordedLibrary.source.subscribe(invalidate);
    if (selection) void recordedLibrary.openSelection(selection);
    invalidate();
  }

  function globalSearchContext(): GlobalSearchContext {
    const identity = runtimeSnapshot.projection.identity;
    return {
      connectionId: JSON.stringify([identity.runtimeId, identity.historyId, identity.sessionId]),
      profileId: runtimeSnapshot.profile.id,
      uiGeneration: JSON.stringify([
        globalSearchGeneration,
        view,
        recordedLibraryGeneration,
        admissionPreviewGeneration,
        modelBrowserGeneration,
        mcpSettingsGeneration,
        savedUsageGeneration,
        editorClosed,
        profileDialogOpen,
        approval?.approvalId,
        commandApproval?.approvalId,
        commandResult?.callId,
      ]),
      connected:
        !disposed &&
        transportAvailable &&
        runtimeSnapshot.connection === "connected" &&
        !approval &&
        !commandApproval &&
        !commandResult &&
        !modelBrowser &&
        !mcpSettingsOpen &&
        !profileDialogOpen &&
        !savedUsage &&
        !savedUsageSelector,
    };
  }

  function sameSearchContext(captured: GlobalSearchContext): boolean {
    const live = globalSearchContext();
    return (
      live.connected &&
      captured.connectionId === live.connectionId &&
      captured.profileId === live.profileId &&
      captured.uiGeneration === live.uiGeneration
    );
  }

  function closeGlobalSearch(): void {
    globalSearchGeneration++;
    globalSearch?.close();
  }

  function searchNavigationCommands() {
    return [
      ...(
        [
          [
            "workspace.session",
            "Session",
            view !== "session" || !!recordedLibrary || !!admissionPreview,
          ],
          [
            "workspace.admission-preview",
            "Current admission metadata",
            currentAdmissionPreviewTarget() !== undefined,
          ],
          ["workspace.recorded-identities", "Recorded identities", !recordedLibrary],
          ["workspace.models", "Model destinations", configuredModelPeer() !== undefined],
          ["workspace.mcp-settings", "MCP preferences", !mcpSettingsOpen],
          ["workspace.plugins", "Plugins", !!options.profilePeer.listPlugins && !pluginsPage],
          ["workspace.profiles", "Profiles", view !== "profiles"],
          ["workspace.approvals", "Approvals", view !== "approval" || commandApprovalViewSelected],
          ["workspace.commands", "Commands", !!options.commandPeer && view !== "approval"],
        ] as const
      ).flatMap(([id, label, available]) => {
        const navigate = actions[id];
        return navigate ? [{ id, label, owner: "SyPi workspace", available, navigate }] : [];
      }),
      ...pluginNavigationCommands().map((entry) => ({ ...entry, invokeWithText: entry.navigate })),
      ...mcpNavigationCommands().map((entry) => ({ ...entry, invokeWithText: entry.navigate })),
    ];
  }

  function mcpNavigationCommands() {
    const profileId = runtimeSnapshot.profile.id;
    const owner = JSON.stringify([runtimeSnapshot.projection.identity, profileId]);
    if (owner !== mcpCommandOwner) {
      mcpCommandOwner = owner;
      mcpCommands = [];
      // A client without MCP settings has no prompt mappings to wait for.
      mcpMappingsState = options.profilePeer.getMcpSettings ? "loading" : "ready";
      void options.profilePeer
        .getMcpSettings?.(profileId)
        .then((settings) => {
          if (disposed || mcpCommandOwner !== owner) return undefined;
          mcpCommands = Object.entries(settings.servers).flatMap(([serverId, setting]) =>
            setting.source === "profile" && setting.definition.enabled
              ? Object.entries(setting.definition.promptCommands ?? {}).map(
                  ([command, prompt]) => ({
                    serverId,
                    command,
                    prompt,
                  }),
                )
              : [],
          );
          mcpMappingsState = "ready";
          invalidate();
          return undefined;
        })
        .catch(() => {
          if (disposed || mcpCommandOwner !== owner) return;
          mcpMappingsState = "failed";
          invalidate();
        });
    }
    return mcpCommands.map(({ serverId, command, prompt }) => ({
      id: `mcp.prompt.${serverId}.${command}`,
      label: command,
      owner: `MCP ${serverId}`,
      description: `Untrusted server prompt: ${prompt}`,
      available: true,
      navigate: (text?: string) => {
        if (disposed || mcpCommandOwner !== owner) return;
        let argumentsValue: Record<string, string>;
        try {
          const value: unknown = JSON.parse(text?.trim() || "{}");
          if (
            !value ||
            typeof value !== "object" ||
            Array.isArray(value) ||
            Object.values(value).some((argument) => typeof argument !== "string")
          )
            throw new Error("Invalid MCP prompt arguments");
          argumentsValue = value as Record<string, string>;
        } catch {
          contributionStatus = "MCP prompt arguments must be a JSON object of string values";
          invalidate();
          return;
        }
        const draft = shell.draft.snapshot.value;
        mcpPromptDraft =
          /^\/(\S+)(?:\s|$)/u.exec(draft.trim())?.[1] === command ? draft : undefined;
        showMcpSettings();
        void mcpSettings?.invokePromptCommand(serverId, command, argumentsValue);
      },
    }));
  }

  function pluginNavigationCommands() {
    const replacement = contributionReplacement;
    if (replacement === paletteReplacement) return pluginPaletteCommands;
    paletteReplacement = replacement;
    const peer = options.pluginClient;
    const attachmentId = contributionAttachment;
    const generation = contributionGeneration;
    pluginPaletteCommands =
      replacement && peer
        ? replacement.snapshot.records.flatMap((contribution) => {
            if (contribution.state !== "eligible" || contribution.descriptor.kind !== "command")
              return [];
            return [
              {
                id: `plugin.command.${contribution.registrationId}`,
                label: contribution.descriptor.name,
                owner: `${contribution.package.origin}/${contribution.package.id}`,
                description: contribution.descriptor.description,
                available: true,
                navigate: (text?: string) => {
                  if (
                    disposed ||
                    generation !== contributionGeneration ||
                    contributionReplacement !== replacement
                  )
                    return;
                  void peer
                    .invokePluginCommand({
                      attachmentId,
                      command: {
                        registrationId: contribution.registrationId,
                        expectedRevision: contribution.revision,
                      },
                      profileId: runtimeSnapshot.profile.id,
                      expectedConfigRevision: replacement.snapshot.configRevision,
                      submissionId: randomUUID(),
                      arguments: text === undefined ? null : { text },
                    })
                    .catch(() => {
                      if (disposed || generation !== contributionGeneration) return;
                      contributionStatus =
                        "Plugin command refused or outcome unknown; refresh before retrying";
                      invalidate();
                    });
                },
              },
            ];
          })
        : [];
    return pluginPaletteCommands;
  }

  function supportsGlobalSetting(field: ProfileSettingDefinition): boolean {
    const peer = options.profilePeer;
    if (field.capability === "context") return typeof peer.setContextSettings === "function";
    if (field.capability === "skills") return typeof peer.setSkillsSelection === "function";
    if (field.capability === "sidebar")
      return (
        typeof peer.openProfileEditor === "function" &&
        typeof peer.setSidebarLayout === "function" &&
        typeof peer.saveProfileEditor === "function" &&
        typeof peer.discardProfileEditor === "function" &&
        typeof peer.getProfileEditorState === "function"
      );
    return true;
  }

  function currentGlobalSettingFields(): readonly GlobalSearchSettingField[] {
    globalSettingsAvailable =
      globalSearchContext().connected &&
      (!editorCreated || editorClosed || editor.settingsSearchAvailable());
    globalSettingFields ??= PROFILE_SETTING_DEFINITIONS.map((field) => ({
      id: field.id,
      label: field.label,
      section: field.section,
      get available() {
        return globalSettingsAvailable && supportsGlobalSetting(field);
      },
      navigate: () => {
        void inspectProfileSetting(field.id);
      },
    }));
    return globalSettingFields;
  }

  async function inspectProfileSetting(fieldId: string): Promise<void> {
    const captured = globalSearchContext();
    if (!captured.connected) return;
    const lookup = { owner: captured };
    globalSettingsLookup = lookup;
    globalSettingsFailure = undefined;
    invalidate();
    try {
      await prepareProfileEditor();
      if (globalSettingsLookup !== lookup || !sameSearchContext(captured)) return;
      if (editorClosed) createEditor();
      const instance = editor;
      if (instance.profileId !== captured.profileId)
        instance.updateSelectedProfile(runtimeSnapshot.profile);
      lookup.owner = globalSearchContext();
      const ready = await instance.whenReady(captured.profileId);
      if (
        globalSettingsLookup !== lookup ||
        instance !== editor ||
        !sameSearchContext(lookup.owner)
      )
        return;
      closeGlobalSearch();
      detachSavedUsage();
      returnToSessionWhenSettled = false;
      view = "profiles";
      if (ready) {
        const presentationOwner = globalSearchContext();
        instance.inspectSetting(
          fieldId,
          captured.profileId,
          () =>
            instance === editor && !globalSearch?.isOpen() && sameSearchContext(presentationOwner),
        );
      }
      invalidate();
    } catch {
      if (globalSettingsLookup === lookup && sameSearchContext(lookup.owner))
        globalSettingsFailure = {
          owner: lookup.owner,
          message: "Profile settings could not be opened; no settings were saved.",
        };
    } finally {
      if (globalSettingsLookup === lookup) {
        globalSettingsLookup = undefined;
        invalidate();
      }
    }
  }

  function showGlobalSearch(
    input?: UIActionContext,
    initialQuery?: string,
    commandText?: string,
    returnFocusId?: string,
  ): void {
    if (
      (initialQuery === undefined &&
        (!input ||
          input.commandId !== "workspace.global-search" ||
          !globalSearchInvokerNodes.has(input.nodeId) ||
          (input.inputRoute !== "keyboard" && input.inputRoute !== "pointer"))) ||
      !globalSearchContext().connected ||
      selectingSearchProfile
    )
      return;
    globalSearchGeneration++;
    if (!globalSearch) {
      globalSearch = createGlobalSearch({
        invokerId: globalSearchInvokerId,
        peer: {
          listProfiles: () =>
            options.profilePeer.selectProfile ? (options.profilePeer.listProfiles?.() ?? []) : [],
        },
        getContext: globalSearchContext,
        getNavigationCommands: searchNavigationCommands,
        getSettingsFields: currentGlobalSettingFields,
        onSelectSetting: (navigate, captured) => {
          if (!sameSearchContext(captured)) return;
          return navigate();
        },
        ...(options.profilePeer.pageSessionCatalog
          ? {
              searchSessionTitles: options.profilePeer.pageSessionCatalog.bind(options.profilePeer),
              onSelectSavedSession: (
                selection: GlobalSessionSelection,
                captured: GlobalSearchContext,
              ) => {
                if (!sameSearchContext(captured)) return;
                void showRecordedLibrary({
                  query: selection.query,
                  identity: selection.row.identity,
                });
              },
            }
          : {}),
        getCapturedEntries: () => runtimeSnapshot.transcript,
        onSelectCapturedEntry: (entry, captured) => {
          if (!sameSearchContext(captured) || !runtimeSnapshot.transcript.includes(entry)) return;
          if (shell.revealCapturedEntry(entry)) showSession();
        },
        onSelectProfile: async (profileId, captured) => {
          if (!sameSearchContext(captured)) return;
          await prepareProfileEditor();
          if (!sameSearchContext(captured)) return;
          if (editorClosed) createEditor();
          const instance = editor;
          const owner = globalSearchContext();
          if (!(await instance.whenReady(captured.profileId))) return;
          if (instance !== editor || !sameSearchContext(owner)) return;
          selectingSearchProfile = true;
          try {
            await instance.selectProfile(profileId);
          } finally {
            selectingSearchProfile = false;
            invalidate();
          }
        },
      });
      unsubscribeGlobalSearch = globalSearch.source.subscribe(invalidate);
    }
    globalSearch.open(initialQuery, commandText, input?.nodeId ?? returnFocusId);
    invalidate();
  }

  function refreshGlobalSearchActions(): void {
    for (const commandId of globalSearchCommands) Reflect.deleteProperty(actions, commandId);
    globalSearchCommands = Object.keys(globalSearch?.actions ?? {}).filter(
      (id) => id !== "input.focus" && id !== "global-search.open",
    );
    const instance = globalSearch;
    const captured = globalSearchContext();
    for (const commandId of globalSearchCommands) {
      const childAction = instance?.actions[commandId];
      const action = (input?: UIActionContext) => {
        if (
          !input ||
          input.commandId !== commandId ||
          (input.inputRoute !== "keyboard" && input.inputRoute !== "pointer") ||
          actions[commandId] !== action ||
          instance !== globalSearch ||
          !sameSearchContext(captured)
        )
          return;
        return childAction?.(input);
      };
      actions[commandId] = action;
    }
  }

  function profileHostVisible(): boolean {
    return (
      profileContentVisible &&
      !disposed &&
      editorCreated &&
      editorLive &&
      !editorClosed &&
      view === "profiles" &&
      transportAvailable &&
      runtimeSnapshot.connection === "connected" &&
      !globalSearch?.isOpen()
    );
  }

  function skillsEditorVisible(): boolean {
    return profileHostVisible() && !profileDialogOpen && !approval && !commandApproval;
  }

  function refreshSkillsActions(): void {
    if (!editorCreated) return;
    const instance = editor;
    const mainGeneration = mainActionGeneration;
    const identity = JSON.stringify([
      runtimeSnapshot.profile.id,
      runtimeSnapshot.projection.identity,
    ]);
    instance.setSkillsVisible(skillsEditorVisible(), identity);
    const previewGeneration = instance.previewGeneration();
    for (const [commandId, childAction] of Object.entries(instance.actions)) {
      const action = (context?: UIActionContext) => {
        if (
          !context ||
          context.commandId !== commandId ||
          (context.inputRoute !== "keyboard" && context.inputRoute !== "pointer") ||
          actions[commandId] !== action ||
          instance !== editor ||
          mainGeneration !== mainActionGeneration ||
          (commandId.startsWith("profile.instructions.preview") &&
            previewGeneration !== instance.previewGeneration()) ||
          !profileHostVisible() ||
          !retainedWorkspaceNodeIds.has(context.nodeId) ||
          (commandId.startsWith("profile.") &&
            !commandId.startsWith("profile.settings.") &&
            !commandId.startsWith("profile.grants.") &&
            !currentProfileInput(instance, commandId, context)) ||
          identity !==
            JSON.stringify([runtimeSnapshot.profile.id, runtimeSnapshot.projection.identity])
        )
          return;
        // Pending child requests must not hold settings Close or current-task Stop.
        void childAction(context);
      };
      actions[commandId] = action;
    }
  }

  function invalidate(): void {
    if (disposed) return;
    reconcileContributions();
    updateProfileOwner();
    updateSavedUsageContext();
    if (view !== "session" && recordedLibrary) closeRecordedLibrary();
    if ((view !== "session" || approval || commandApproval) && modelBrowser) closeModelBrowser();
    if ((view !== "session" || approval || commandApproval) && mcpSettingsOpen) closeMcpSettings();
    if (
      pluginsPage &&
      (view !== "session" ||
        approval ||
        commandApproval ||
        pluginsIdentity !== JSON.stringify(modelBrowserContext()))
    )
      closePlugins();
    const mcpIdentity = JSON.stringify(mcpSettingsContext());
    if (mcpSettingsOpen && mcpIdentity !== mcpSettingsIdentity) {
      mcpSettingsGeneration++;
      replaceMcpSettingsOwner();
    }
    reconcileAdmissionPreview();
    recordedLibrary?.updateContext(recordedLibraryContext(), options.profilePeer);
    globalSearch?.updateContext();
    // Settings wrappers are rebuilt by the render this invalidation schedules. Replacing them here would
    // strand a keyboard dispatch resolved against the still-published scene (Close in Model destinations).
    refreshRecordedLibraryActions();
    refreshModelBrowserActions();
    refreshMcpSettingsActions();
    refreshAdmissionPreviewActions();
    if (!refreshingCommandView) refreshCommandApprovalView();
    appSource.updateState((revision) => revision + 1);
  }

  function stopEditor(): void {
    if (!editorLive) return;
    const appearance = editor.appearancePreview();
    closedAppearance =
      appearance?.profileId === runtimeSnapshot.profile.id ? appearance : undefined;
    editorLive = false;
    unsubscribeEditor?.();
    unsubscribeEditor = undefined;
    editor.dispose();
  }

  function createEditor(): void {
    editorClosed = false;
    editorLive = true;
    editor = createProfileEditor(
      runtimeSnapshot.profile,
      editorPeer,
      () => {
        if (disposed || editorClosed) return;
        editorClosed = true;
        view = approval ? "approval" : "session";
        stopEditor();
        invalidate();
      },
      (snapshot) => applyProfileSnapshot(snapshot),
      (snapshot) => {
        refreshProfileActions();
        if (snapshot) applyProfileSnapshot(snapshot);
      },
      () => transportAvailable && runtimeSnapshot.connection === "connected",
      currentPalette,
      modelDraftState,
      renderMcpTaskControls,
      () => JSON.stringify([profileOwnerScope(), mainActionGeneration]),
      {
        ownerScope: () => runtimeSnapshot.projection.identity.runtimeId,
        isDeleted: (profileId) =>
          confirmedProfileDeletions
            .get(runtimeSnapshot.projection.identity.runtimeId)
            ?.has(profileId) ?? false,
        captureSuccess: (profileId) => {
          const runtimeId = runtimeSnapshot.projection.identity.runtimeId;
          return () => {
            let deleted = confirmedProfileDeletions.get(runtimeId);
            if (!deleted) {
              deleted = new Set();
              confirmedProfileDeletions.set(runtimeId, deleted);
            }
            deleted.add(profileId);
            if (
              !disposed &&
              editorCreated &&
              editorLive &&
              runtimeSnapshot.projection.identity.runtimeId === runtimeId
            )
              editor.noteDeletedProfile(profileId);
          };
        },
      },
      options.requestFocus,
    );
    editorCreated = true;
    unsubscribeEditor = editor.source.subscribe(() => {
      // Only an open palette needs withdrawal; hidden load progress is not a new navigation.
      if (globalSearch?.isOpen()) closeGlobalSearch();
      invalidate();
    });
    refreshProfileActions();
  }

  function refreshApprovalView(): void {
    approvalView.update({
      approval,
      status: displayAppearanceText(approvalStatus, currentPalette()?.textDisplay),
      pendingDecision: approvalPending || !transportAvailable,
    });
  }

  function commandStopStatus(): string {
    if (runtimeSnapshot.connection !== "connected")
      return commandActiveStop ? "Offline · Stop unconfirmed" : "Offline · no active command run";
    if (commandActiveStop?.status === "stopping") return "Stop pending";
    if (!commandActiveStop) return "No active command run";
    if (stopRequest?.status === "unknown") return "Stop unconfirmed";
    if (stopRequest?.status === "sending") return "Requesting stop";
    if (stopRequest?.status === "pending") return "Stop pending";
    if (stopRequest?.status === "stopped")
      return stopRequest.outcomeUnknown ? "Stopped · outcome unknown" : "Stopped";
    if (options.approvalPeer) return "Run active · Stop available";
    return "No active run";
  }

  function refreshCommandApprovalView(reconciled = false): void {
    const displayedResult = currentCommandResult(commandResult, runtimeSnapshot);
    const next = {
      approval: commandApproval,
      settings: commandApprovalSettings,
      status: displayAppearanceText(
        displayedResult ? commandResultStatus(displayedResult) : commandApprovalStatus,
        currentPalette()?.textDisplay,
      ),
      pendingDecision: commandApprovalPending || !transportAvailable,
      stopStatus: commandStopStatus(),
    } satisfies CommandApprovalViewState;
    const key = JSON.stringify(next);
    if (!reconciled && key === lastCommandApprovalViewKey) return;
    lastCommandApprovalViewKey = key;
    refreshingCommandView = true;
    try {
      if (reconciled) commandApprovalView.update(next, { reconciled: true });
      else commandApprovalView.update(next);
    } finally {
      refreshingCommandView = false;
    }
  }

  function continuedProfileLabel(profileId: string): string {
    const profile = options.profilePeer.listProfiles?.().find((item) => item.id === profileId);
    return profile ? `${profile.label} (${profile.id})` : profileId;
  }

  function currentNextDestination(): PrivateNextDestination | undefined {
    if (!transportAvailable || runtimeSnapshot.connection !== "connected") return undefined;
    const cached = options.nextDestinationForProfile?.(runtimeSnapshot.profile.id);
    return options.nextDestinationForProfile && cached !== undefined
      ? (cached ?? undefined)
      : nextDestination;
  }
  function continuationStatus(target: RemoteActiveStopTarget): string | undefined {
    if (sameHistoryIdentity(target.identity, runtimeSnapshot.projection.identity)) return undefined;
    return `Work continues under ${continuedProfileLabel(target.execution.profileId)}`;
  }
  function settlePluginApproval(
    target: Pick<PluginApproval, "approvalId" | "binding" | "execution">,
  ): void {
    const matches = (entry: PluginApproval | null) =>
      entry !== null &&
      entry.approvalId === target.approvalId &&
      entry.binding === target.binding &&
      entry.execution.profileId === target.execution.profileId &&
      entry.execution.runId === target.execution.runId &&
      entry.execution.generation === target.execution.generation &&
      entry.execution.configRevision === target.execution.configRevision;
    const queued = pluginApprovalQueue.findIndex(matches);
    if (queued !== -1) pluginApprovalQueue.splice(queued, 1);
    if (!matches(pluginApproval)) return;
    pluginApproval = pluginApprovalQueue.shift() ?? null;
    pluginApprovalView?.update(pluginApproval);
    returnToSessionIfSettled();
  }

  function advanceMcpApproval(): void {
    const next = mcpApprovalQueue.shift();
    mcpApproval = next?.approval ?? null;
    mcpApprovalTarget = next?.target;
    mcpApprovalOwner = next?.owner;
    mcpApprovalView?.update(mcpApproval);
    returnToSessionIfSettled();
  }

  function setCommandApproval(next: PrivateRuntimeCommandApproval | null, status: string): void {
    const target = next ? { ...next, binding: next.bindings.decision } : null;
    if (next && target && commandApproval && !sameCommandTarget(commandApproval, target)) {
      if (!commandApprovalQueue.some((entry) => sameCommandTarget(entry, target)))
        commandApprovalQueue.push(next);
      return;
    }
    if (!next) next = commandApprovalQueue.shift() ?? null;
    commandApproval = next;
    commandApprovalPending = false;
    commandApprovalStatus =
      !transportAvailable && next ? "Disconnected · approval unavailable" : status;
    if (!next) returnToSessionIfSettled();
    refreshCommandApprovalView();
    invalidate();
  }

  function sameCommandDecisionTarget(target: CommandApprovalDecisionTarget): boolean {
    return sameCommandTarget(commandApproval, target);
  }

  function commandStateReconciles(next: PrivateRuntimeCommandState): boolean {
    const pending = commandRecoveryTarget;
    if (!pending) return false;
    if (pending.kind === "decision")
      return sameCommandTarget(next.pendingApproval ?? null, pending.target);
    if (pending.kind === "mode")
      return next.settings.mode === pending.from || next.settings.mode === pending.to;
    const current = next.settings.grants.find((grant) => grant.id === pending.grant.id);
    return (
      current !== undefined &&
      !current.revoked &&
      current.executable === pending.grant.executable &&
      current.directory === pending.grant.directory &&
      current.requireUserApproval === pending.grant.requireUserApproval
    );
  }

  async function decideCommandApproval(
    decision: "approve" | "deny",
    target: CommandApprovalDecisionTarget,
  ): Promise<void> {
    const peer = options.commandPeer;
    if (disposed) return;
    if (!transportAvailable || !peer || !sameCommandDecisionTarget(target)) {
      commandRecoveryTarget = { kind: "decision", target };
      options.requestCommandResync?.("stale-command-decision-target");
      throw new Error("command decision target is no longer current");
    }
    if (commandApprovalPending) return;
    commandApprovalPending = true;
    commandApprovalStatus =
      decision === "approve" ? "Sending command approval" : "Sending command denial";
    refreshCommandApprovalView();
    try {
      await peer.decideCommandApproval(target, decision === "approve" ? "allow-once" : "deny");
      if (disposed || !sameCommandDecisionTarget(target)) return;
      commandRecoveryTarget = undefined;
      setCommandApproval(
        null,
        decision === "approve"
          ? "Runtime accepted this exact command approval"
          : "Command denied · no effect authorized",
      );
    } catch (error) {
      if (!disposed && sameCommandDecisionTarget(target)) {
        commandApprovalPending = false;
        commandApprovalStatus = "Command decision outcome unknown · resynchronize";
        commandRecoveryTarget = { kind: "decision", target };
        refreshCommandApprovalView();
        options.requestCommandResync?.("command-decision-outcome-unknown");
      }
      throw error;
    }
  }

  async function setCommandApprovalMode(
    mode: RuntimeCommandSettingsSummary["mode"],
  ): Promise<void> {
    const peer = options.commandPeer;
    if (disposed) return;
    if (!transportAvailable || !peer || commandApprovalSettings.mode === mode) {
      throw new Error("command mode change is unavailable");
    }
    const from = commandApprovalSettings.mode;
    const request = ++commandModeRequest;
    commandApprovalStatus = "Updating command mode for future work";
    refreshCommandApprovalView();
    try {
      const settings = await peer.setCommandApprovalMode(mode);
      if (disposed || request !== commandModeRequest) return;
      commandRecoveryTarget = undefined;
      commandApprovalSettings = settings;
      commandApprovalStatus = "Command mode applies to future work only";
      refreshCommandApprovalView();
      invalidate();
    } catch (error) {
      if (!disposed && request === commandModeRequest) {
        commandApprovalStatus = "Command mode outcome unknown · resynchronize";
        commandRecoveryTarget = { kind: "mode", from, to: mode };
        refreshCommandApprovalView();
        options.requestCommandResync?.("command-mode-update-outcome-unknown");
        invalidate();
      }
      throw error;
    }
  }

  async function revokeCommandGrant(grantId: string): Promise<void> {
    const peer = options.commandPeer;
    if (disposed) return;
    if (!transportAvailable || !peer) throw new Error("command grant revocation is unavailable");
    const grant = commandApprovalSettings.grants.find((candidate) => candidate.id === grantId);
    if (!grant || grant.revoked) throw new Error("command grant is no longer current");
    const request = (grantRevocationRequests.get(grantId) ?? 0) + 1;
    grantRevocationRequests.set(grantId, request);
    commandApprovalStatus = "Revoking command grant";
    refreshCommandApprovalView();
    try {
      const settings = await peer.revokeCommandGrant(grantId);
      if (disposed || grantRevocationRequests.get(grantId) !== request) return;
      commandRecoveryTarget = undefined;
      commandApprovalSettings = settings;
      commandApprovalStatus = "Command grant revoked · future effects denied";
      if (commandApproval?.grantId === grantId) {
        setCommandApproval(null, commandApprovalStatus);
      } else {
        refreshCommandApprovalView();
        invalidate();
      }
    } catch (error) {
      if (!disposed && grantRevocationRequests.get(grantId) === request) {
        commandApprovalStatus = "Grant revocation outcome unknown · resynchronize";
        commandRecoveryTarget = { kind: "grant", grant };
        refreshCommandApprovalView();
        options.requestCommandResync?.("command-grant-revocation-outcome-unknown");
        invalidate();
      }
      throw error;
    }
  }

  function applyProfileSnapshot(snapshot: RemoteWorkspaceSnapshot): void {
    if (disposed) return;
    const selected = selectedProfileSnapshot(snapshot);
    const runtime = transportAvailable
      ? selected.runtime
      : { ...selected.runtime, connection: "disconnected" as const };
    const result = session.replaceSnapshot(selected.snapshotFrame, runtime);
    if (result.status !== "applied") {
      options.requestResync("profile-session-snapshot-rejected");
      return;
    }
    nextDestination = destinationForProfile(snapshot.nextDestination, runtime.profile.id);
    if (
      !approval ||
      (approvalTarget && snapshot.activeStop && sameStopTarget(approvalTarget, snapshot.activeStop))
    )
      activeStop = snapshot.activeStop ?? (approval ? activeStop : undefined);
    else if (snapshot.activeStop) stopProjectionNeedsResync = true;
    continuationNotice = activeStop ? continuationStatus(activeStop) : undefined;
    if (snapshot.pendingApproval) {
      showApprovalForPending();
      setApproval(
        snapshot.pendingApproval,
        "User decision required · model output cannot authorize this file change",
      );
    } else if (approval && !approvalTarget) {
      requestApprovalOwnerResync();
    }
    invalidate();
  }

  function refreshProfileActions(): void {
    if (!options.profilePeer.listProfiles || !options.profilePeer.profileCommandId) return;
    for (const profile of options.profilePeer.listProfiles()) {
      const commandId = options.profilePeer.profileCommandId(profile.id);
      registerProfileAction(commandId, () =>
        disposed || !transportAvailable ? undefined : editor.selectProfile(profile.id),
      );
    }
  }

  function showApprovalForPending(): void {
    if (view !== "approval") returnToSessionWhenSettled = true;
    view = "approval";
  }

  function returnToSessionIfSettled(): void {
    if (
      !returnToSessionWhenSettled ||
      approval ||
      commandApproval ||
      commandResult ||
      mcpApproval ||
      pluginApproval
    )
      return;
    returnToSessionWhenSettled = false;
    if (view === "approval") view = "session";
  }

  function approvalBelongsToStop(
    execution: PrivateRuntimeApproval["execution"],
    target: StopTarget,
  ): boolean {
    return (
      sameExecution(execution, target.execution) ||
      !!runtimeSnapshot.queue?.children?.some(
        (child) =>
          sameExecution(child.child.execution, execution) &&
          sameExecution(child.parent.execution, target.execution) &&
          sameHistoryIdentity(child.parent.identity, target.identity) &&
          child.parent.submissionId === target.submissionId,
      )
    );
  }
  function approvalEventOwner(execution: ExecutionIdentity, target: StopTarget) {
    return (
      runtimeSnapshot.queue?.children?.find(
        (child) =>
          sameExecution(child.child.execution, execution) &&
          sameExecution(child.parent.execution, target.execution) &&
          sameHistoryIdentity(child.parent.identity, target.identity) &&
          child.parent.submissionId === target.submissionId,
      )?.child ?? target
    );
  }

  function setApproval(
    next: PrivateRuntimeApproval | null,
    status: string,
    reconciled = false,
  ): void {
    if (
      next &&
      approval &&
      (next.approvalId !== approval.approvalId ||
        next.approvalBinding !== approval.approvalBinding ||
        !sameExecution(next.execution, approval.execution))
    ) {
      if (!approvalProjectionNeedsResync) {
        approvalProjectionNeedsResync = true;
        options.requestResync("pending-file-approval-owner-conflict");
      }
      return;
    }
    if (approvalOutcomeUnknown && next && !reconciled) return;
    if (!next || reconciled) approvalOutcomeUnknown = null;
    if (!next) {
      approvalTarget = undefined;
      approvalOwner = undefined;
      approvalOwnerResyncRequested = false;
    } else if (!approval && activeStop && approvalBelongsToStop(next.execution, activeStop))
      approvalTarget = activeStop;
    if (next && approvalTarget) approvalOwner = approvalEventOwner(next.execution, approvalTarget);
    if (next && !approvalTarget) activeStop = undefined;
    approval = next;
    approvalPending = false;
    approvalStatus = !transportAvailable && next ? "Disconnected · approval unavailable" : status;
    if (!next) returnToSessionIfSettled();
    refreshApprovalView();
    invalidate();
    if (!next && (stopProjectionNeedsResync || approvalProjectionNeedsResync)) {
      const reason = approvalProjectionNeedsResync
        ? "runtime-pending-approval-refresh"
        : "runtime-stop-state-owner-refresh";
      stopProjectionNeedsResync = false;
      approvalProjectionNeedsResync = false;
      options.requestResync(reason);
    }
  }

  function requestApprovalOwnerResync(): void {
    approvalStatus = "User decision required · task association unavailable · resynchronize";
    refreshApprovalView();
    if (approvalOwnerResyncRequested) return;
    approvalOwnerResyncRequested = true;
    options.requestResync("pending-file-approval-owner-unresolved");
  }

  function currentTaskStopDisabled(): boolean {
    return (
      disposed ||
      !!globalSearch?.isOpen() ||
      !transportAvailable ||
      !activeStop ||
      activeStop.status !== "active" ||
      runtimeSnapshot.connection !== "connected" ||
      !options.approvalPeer ||
      (stopRequest !== undefined &&
        (stopRequest.status !== "stopped" || sameStopTarget(stopRequest.target, activeStop)))
    );
  }

  function currentTaskStopStatus(): string {
    return runtimeSnapshot.connection !== "connected"
      ? stopRequest && stopRequest.status !== "stopped"
        ? "Offline · stop unconfirmed"
        : activeStop
          ? "Offline · stop unavailable"
          : ""
      : activeStop?.status === "stopping" || stopRequest?.status === "pending"
        ? "Stop pending"
        : stopRequest?.status === "sending"
          ? "Requesting stop"
          : stopRequest?.status === "unknown"
            ? "Stop unconfirmed"
            : stopRequest?.status === "stopped" &&
                (!activeStop || sameStopTarget(stopRequest.target, activeStop))
              ? stopRequest.outcomeUnknown
                ? "Stopped · outcome unknown"
                : "Stopped"
              : activeStop && !options.approvalPeer
                ? "Stop unavailable"
                : "";
  }

  let stopControlsScope: string | undefined;
  const toolbarStopControls = new Map<string, { button: string; keys: string }>();
  const renderedToolbarStopControls = new Set<string>();
  let stopControlsIds:
    | {
        task: string;
        models: string;
        contentKeys: string;
      }
    | undefined;
  function currentStopControls() {
    const scope = workspaceMainActionScope();
    if (scope !== stopControlsScope || !stopControlsIds) {
      stopControlsScope = scope;
      toolbarStopControls.clear();
      stopControlsIds = {
        task: allocateNodeId(),
        models: allocateNodeId(),
        contentKeys: allocateNodeId(),
      };
    }
    return stopControlsIds;
  }
  function currentStopInput(input: UIActionContext): boolean {
    if (
      input.commandId !== "workspace.stop" ||
      (input.inputRoute !== "keyboard" && input.inputRoute !== "pointer") ||
      !retainedWorkspaceNodeIds.has(input.nodeId)
    )
      return false;
    const ids = currentStopControls();
    return (
      renderedToolbarStopControls.has(input.nodeId) ||
      input.nodeId === ids.contentKeys ||
      [
        Button({ id: ids.task, label: "Stop current task" }),
        Button({ id: ids.models, label: "Stop current task" }),
      ].some((button) => collectSceneNodeIds(button).has(input.nodeId))
    );
  }

  function requestStop(continueQueue = false): void {
    const target = activeStop;
    const peer = options.approvalPeer;
    if (
      disposed ||
      globalSearch?.isOpen() ||
      (continueQueue && workspaceDialogOpen) ||
      !transportAvailable ||
      !target ||
      target.status !== "active" ||
      runtimeSnapshot.connection !== "connected" ||
      !peer
    )
      return;
    if (
      stopRequest &&
      (sameStopTarget(stopRequest.target, target) || stopRequest.status !== "stopped")
    )
      return;
    stopRequest = { target, status: "sending" };
    invalidate();
    const stop = continueQueue ? options.queuePeer?.stopAndContinue : peer.stopSession.bind(peer);
    if (!stop) {
      stopRequest = undefined;
      invalidate();
      return;
    }
    void stop(target.identity, target.submissionId, target.execution).then(
      () => {
        if (
          disposed ||
          !stopRequest ||
          stopRequest.status !== "sending" ||
          !sameStopTarget(stopRequest.target, target)
        )
          return;
        stopRequest = { target, status: "pending" };
        invalidate();
        return null;
      },
      () => {
        if (
          disposed ||
          !stopRequest ||
          stopRequest.status !== "sending" ||
          !sameStopTarget(stopRequest.target, target)
        )
          return;
        stopRequest = { target, status: "unknown" };
        invalidate();
        return null;
      },
    );
  }

  function decideApproval(decision: "approve" | "deny", target: PrivateRuntimeApproval): void {
    const peer = options.approvalPeer;
    if (
      disposed ||
      !transportAvailable ||
      !peer ||
      approvalPending ||
      !sameFileApprovalTarget(approval, target)
    )
      return;
    approvalPending = true;
    approvalStatus =
      decision === "approve" ? "Sending approval to runtime" : "Sending denial to runtime";
    refreshApprovalView();
    void Promise.resolve()
      .then(() => peer.decideApproval(target, decision === "approve" ? "allow-once" : "deny"))
      .then(
        () => {
          if (disposed || !sameFileApprovalTarget(approval, target)) return null;
          setApproval(
            null,
            decision === "approve"
              ? "Runtime accepted this approval"
              : "File change denied; no change authorized",
          );
          return null;
        },
        () => {
          if (disposed || !sameFileApprovalTarget(approval, target)) return null;
          approvalOutcomeUnknown = target;
          approvalPending = true;
          approvalStatus = "Decision outcome unknown · resynchronize before retrying";
          refreshApprovalView();
          options.requestResync("file-approval-decision-outcome-unknown");
          return null;
        },
      );
  }

  // The workspace tree the host last received, kept so stale or foreign actions are refused.
  const profileContentProps = new Set<UIElement["props"]>();
  const profileContentIds = new Set<UIElement["props"]["id"]>();
  function rememberProfileContent(element: UIElement): void {
    profileContentProps.add(element.props);
    if (element.props["id"] !== undefined) profileContentIds.add(element.props["id"]);
    for (const child of element.children) rememberProfileContent(child);
  }
  function retainsProfileContent(element: UIElement): boolean {
    // Canonical resolution can replace ancestors while preserving their public props.
    return (
      profileContentProps.has(element.props) ||
      (element.props["id"] !== undefined && profileContentIds.has(element.props["id"])) ||
      element.children.some(retainsProfileContent)
    );
  }
  let workspaceChromeRendered = false;
  const appSource = createAppSource({
    initialState: 0,
    render: (_revision, context) => {
      updateProfileOwner();
      updateSavedUsageContext();
      const viewport = context?.viewport ?? { columns: 80, rows: 24 };
      const visibleUsage = currentTransientUsage(transientUsage, runtimeSnapshot, activeStop);
      const stopStatus = currentTaskStopStatus();
      const stopDisabled = currentTaskStopDisabled();
      const stopTarget = activeStop;
      const stopControls = currentStopControls();
      renderedToolbarStopControls.clear();
      const toolbarOccurrences = new Map<string, number>();
      let collectingPresentation = true;
      let contentSnapshot: UIElement | undefined;
      const toolbarSnapshots = new Map<string, UIElement>();
      profileContentProps.clear();
      profileContentIds.clear();
      actions["workspace.stop"] = (input) => {
        if (
          stopTarget &&
          activeStop &&
          sameStopTarget(stopTarget, activeStop) &&
          (input === undefined || currentStopInput(input))
        )
          requestStop();
      };
      const stopBinding = createActionBinding({
        commandId: "workspace.stop",
        title: "Stop current task",
        disabled: stopDisabled,
        keyboardRoutes: [{ keys: ["Escape"] }],
        pointerRoutes: [],
      });
      actions["workspace.stop-continue"] = () => {
        if (stopTarget && activeStop && sameStopTarget(stopTarget, activeStop)) requestStop(true);
      };
      const commandViewSelected =
        view === "approval" &&
        !pluginApproval &&
        !mcpApproval &&
        approval === null &&
        commandApprovalViewSelected;
      const fileApprovalViewSelected = view === "approval" && !commandViewSelected;
      const sessionViewSelected =
        view === "session" &&
        !recordedLibrary &&
        !admissionPreview &&
        !savedUsage &&
        !savedUsageSelector &&
        !modelBrowser &&
        !pluginsPage &&
        !mcpSettingsOpen;
      const shownDestination = currentNextDestination();
      mcpNavigationCommands();
      const destinationNotice = sessionViewSelected
        ? destinationChangeNotice(
            admittedDestinations.get(historyKey(runtimeSnapshot.projection.identity)),
            shownDestination,
          )
        : undefined;
      const selectedPalette = currentPalette();
      const showToolbarUsage = view === "session" && !recordedLibrary;
      const preferredToolbarGap =
        selectedPalette?.spacing === "compact"
          ? 0
          : selectedPalette?.spacing === "comfortable"
            ? 2
            : 1;
      const toolbarGap =
        viewport.columns < 48 ? Math.min(preferredToolbarGap, 1) : preferredToolbarGap;
      const toolbarRowGap = viewport.columns < 48 ? toolbarGap : toolbarGap + 1;
      const savedUsageLabel =
        options.profilePeer.getSessionUsage &&
        (savedUsageEntries.length ||
          options.profilePeer.getSavedSessionRequests ||
          options.profilePeer.pageSavedSessionRequests)
          ? "Usage"
          : options.profilePeer.getSessionUsage
            ? "Usage unavailable · no completed request"
            : "Usage unavailable · unsupported peer";
      const presentationMode = options.presentationMode ?? "full";
      let showContextUsage = true;
      try {
        showContextUsage =
          options.profilePeer.resolveDraft(runtimeSnapshot.profile.id).sections.appearance.values[
            "contextUsage"
          ] !== "hide";
      } catch {
        const profileId = runtimeSnapshot.profile.id;
        const runtimeId = runtimeSnapshot.projection.identity.runtimeId;
        showContextUsage = false;
        // The editor owns draft reads while open; a competing read invalidates its guard reply.
        if (!editorLive && contextAppearanceRead !== profileId) {
          contextAppearanceRead = profileId;
          let requested = false;
          void Promise.resolve()
            .then(() => {
              if (
                !disposed &&
                !editorLive &&
                runtimeSnapshot.profile.id === profileId &&
                runtimeSnapshot.projection.identity.runtimeId === runtimeId
              ) {
                requested = true;
                return options.profilePeer.openDraft(profileId);
              }
              return undefined;
            })
            .then(() => {
              if (
                requested &&
                !disposed &&
                runtimeSnapshot.profile.id === profileId &&
                runtimeSnapshot.projection.identity.runtimeId === runtimeId
              ) {
                // The appearance read can supersede an earlier saved-sidebar reply.
                refreshSavedSidebar();
                invalidate();
              }
              return undefined;
            })
            .catch(() => {
              // Keep an unread preference hidden rather than contradicting a saved choice.
            });
        }
      }
      // Controls flow left to right and wrap by their label widths.
      const toolbarLayout = (
        mode: PresentationMode,
        region?: "navigation" | "priority" | "menu",
      ) => {
        const textDisplay = (selectedPalette ?? FULL_PALETTE).textDisplay;
        const marked = mode === "full" || textDisplay !== undefined;
        const control = (key: string, label: string, selected = false) => ({
          key,
          width: label.length + (marked && selected ? 1 : 0),
        });
        const menu = [
          control("search", mode === "minimal" ? "Menu" : "Search"),
          control("session", "Session", sessionViewSelected),
          control("profiles", "Profiles", view === "profiles"),
          ...(options.profilePeer.listPlugins
            ? [control("plugins", "Plugins", !!pluginsPage)]
            : []),
        ];
        const priority = [
          control("approvals", "Approvals", fileApprovalViewSelected),
          ...(options.commandPeer || commandApproval
            ? [control("commands", "Commands", commandViewSelected)]
            : []),
          control("stop", "Stop"),
          ...(showToolbarUsage ? [control("usage", savedUsageLabel)] : []),
          ...(showToolbarUsage && originals ? [control("originals", "Original outputs")] : []),
          ...(viewport.rows < 20
            ? []
            : [
                toolbarText(
                  "next",
                  displayAppearanceText(nextDestinationLabel(shownDestination), textDisplay),
                ),
              ]),
        ];
        const available = Math.max(1, viewport.columns - (mode === "full" ? 2 : 0));
        const contextUsage =
          view === "session" &&
          showContextUsage &&
          viewport.rows >= 20 &&
          options.profilePeer.getContextState
            ? toolbarText("contextUsage", contextView.usage())
            : undefined;
        // Minimal keeps context usage beside its short menu instead of spending a row on it.
        const menuContext = mode === "minimal" && region === "menu" && contextUsage;
        const wanted = region === "priority" ? [] : menu;
        const rest = region === "menu" || region === "navigation" ? [] : priority;
        const rows = packToolbarRows(
          [...wanted, ...(menuContext ? [contextUsage] : []), ...rest],
          available,
          toolbarRowGap,
        );
        // Transient notices keep their own row so they read as messages, not controls.
        if (region === "menu" || region === "navigation") return rows;
        if (stopStatus)
          rows.push([toolbarText("stopStatus", displayAppearanceText(stopStatus, textDisplay))]);
        if (continuationNotice) rows.push([toolbarText("continuation", continuationNotice)]);
        if (destinationNotice)
          rows.push([
            toolbarText("destinationChange", displayAppearanceText(destinationNotice, textDisplay)),
          ]);
        if (contextUsage && !(mode === "minimal" && region === "priority"))
          rows.push([contextUsage]);
        return rows;
      };
      const frame: WorkspacePresentationFrame = {
        viewport,
        ...(selectedPalette === undefined ? {} : { palette: selectedPalette }),
        renderContent: (childViewport) => {
          if (!collectingPresentation || disposed) return contentSnapshot ?? <></>;
          if (view === "profiles" && !profileContentVisible) {
            profileContentVisible = true;
            updateProfileOwner();
          }
          const measuredScrollFor = context?.measuredScrollFor;
          const childContext = {
            viewport: childViewport,
            // The root lookup validates terminal geometry, not this nested content viewport.
            ...(measuredScrollFor ? { measuredScrollFor } : {}),
          };
          const renderView = (renderContext: typeof childContext) => {
            if (view === "profiles") {
              for (const [id, action] of profileActionBases) registerProfileAction(id, action);
              editor.setSkillsVisible(
                skillsEditorVisible(),
                JSON.stringify([runtimeSnapshot.profile.id, runtimeSnapshot.projection.identity]),
              );
              const rendered = editor.source.render(editor.source.getSnapshot(), renderContext);
              rememberProfileContent(rendered);
              profileDialogOpen = hasDialog(rendered);
              const notice = destinationPublicationNotice(runtimeSnapshot.profile.id);
              return notice ? (
                <Stack direction="column" className="col grow overflow-clip">
                  <Text text={notice} />
                  <Button
                    label="Recover destination draft"
                    commandId="workspace.models"
                    disabled={
                      !configuredModelPeer() ||
                      !transportAvailable ||
                      runtimeSnapshot.connection !== "connected"
                    }
                  />
                  {rendered}
                </Stack>
              ) : (
                rendered
              );
            }
            profileDialogOpen = false;
            const pendingExecution = commandViewSelected
              ? commandApproval?.execution
              : (mcpApproval?.execution ?? pluginApproval?.execution ?? approval?.execution);
            const childOrigin = pendingExecution
              ? runtimeSnapshot.queue?.children?.find(
                  (child) =>
                    child.child.execution.runId === pendingExecution.runId &&
                    child.child.execution.profileId === pendingExecution.profileId &&
                    child.child.execution.generation === pendingExecution.generation &&
                    child.child.execution.configRevision === pendingExecution.configRevision,
                )
              : undefined;
            return (
              <Stack
                id={stopControls.contentKeys}
                className="col grow overflow-clip"
                direction="column"
                bindings={[stopBinding]}
              >
                {view === "approval" && childOrigin ? (
                  <Text
                    text={`Child ${childOrigin.roleLabel} · parent run ${childOrigin.parent.execution.runId} · admitted profile ${childOrigin.child.execution.profileId}`}
                  />
                ) : null}
                {view === "session"
                  ? mcpSettingsOpen
                    ? renderMcpSettings(renderContext)
                    : modelBrowser
                      ? modelBrowser.source.render(modelBrowser.source.getSnapshot(), renderContext)
                      : admissionPreview
                        ? admissionPreview.instance.source.render(
                            admissionPreview.instance.source.getSnapshot(),
                            renderContext,
                          )
                        : recordedLibrary
                          ? recordedLibrary.source.render(
                              recordedLibrary.source.getSnapshot(),
                              renderContext,
                            )
                          : renderSessionContributions(renderContext)
                  : commandViewSelected
                    ? commandApprovalView.source.render(
                        commandApprovalView.source.getSnapshot(),
                        renderContext,
                      )
                    : mcpApproval && mcpApprovalView
                      ? mcpApprovalView.source.render(
                          mcpApprovalView.source.getSnapshot(),
                          renderContext,
                        )
                      : pluginApproval && pluginApprovalView
                        ? pluginApprovalView.source.render(
                            pluginApprovalView.source.getSnapshot(),
                            renderContext,
                          )
                        : approvalView.source.render(
                            approvalView.source.getSnapshot(),
                            renderContext,
                          )}
                {contributionStatus ? <Text text={contributionStatus} /> : null}
              </Stack>
            );
          };
          const usageForView =
            view === "session" &&
            !recordedLibrary &&
            !admissionPreview &&
            !modelBrowser &&
            !mcpSettingsOpen
              ? visibleUsage
              : undefined;
          const settingsStatus = globalSettingsLookup
            ? sameSearchContext(globalSettingsLookup.owner)
              ? "Opening profile settings"
              : "Discarding earlier settings lookup"
            : globalSettingsFailure && sameSearchContext(globalSettingsFailure.owner)
              ? globalSettingsFailure.message
              : undefined;
          if (!usageForView && !settingsStatus) {
            contentSnapshot = renderView(childContext);
            return contentSnapshot;
          }
          const usageLines = usageForView
            ? usageForView.calls
                .filter(transientUsageKnown)
                .map((call) =>
                  displayAppearanceText(transientUsageLine(call), selectedPalette?.textDisplay),
                )
            : [];
          if (settingsStatus) usageLines.unshift(settingsStatus);
          const usageRows = usageLines.reduce(
            (rows, line) =>
              rows + Math.max(1, Math.ceil(line.length / Math.max(1, childViewport.columns))),
            0,
          );
          const sessionContext = {
            ...childContext,
            viewport: {
              ...childViewport,
              rows: Math.max(1, childViewport.rows - usageRows),
            },
          };
          const palette = selectedPalette;
          const content = (
            <Stack className="col grow overflow-clip" direction="column">
              {usageLines.map((line) => (
                <Text<TextProps>
                  {...(palette
                    ? {
                        style: {
                          paint: {
                            foreground: appearanceTextColor(
                              palette.muted,
                              palette.canvas,
                              palette.contrast,
                            ),
                          },
                        },
                      }
                    : { className: "fg-muted", tone: "muted" as const })}
                >
                  {line}
                </Text>
              ))}
              <Stack className="col grow overflow-clip" direction="column">
                {renderView(sessionContext)}
              </Stack>
            </Stack>
          );
          contentSnapshot = content;
          return content;
        },
        toolbarRows:
          presentationMode === "minimal"
            ? toolbarLayout("minimal", "menu").length + toolbarLayout("minimal", "priority").length
            : toolbarLayout("full").length,
        renderToolbar: (mode: PresentationMode, region) => {
          const surface = `${mode}:${region ?? "all"}`;
          if (!collectingPresentation || disposed) return toolbarSnapshots.get(surface) ?? <></>;
          const occurrence = toolbarOccurrences.get(surface) ?? 0;
          toolbarOccurrences.set(surface, occurrence + 1);
          const key = `${surface}:${occurrence}`;
          let toolbarControls = toolbarStopControls.get(key);
          if (!toolbarControls) {
            toolbarControls = { button: allocateNodeId(), keys: allocateNodeId() };
            toolbarStopControls.set(key, toolbarControls);
          }
          if (view !== "profiles") renderedToolbarStopControls.add(toolbarControls.keys);
          if (region !== "menu" && region !== "navigation") {
            const button = Button({ id: toolbarControls.button, label: "Stop" });
            for (const id of collectSceneNodeIds(button)) renderedToolbarStopControls.add(id);
          }
          const palette = selectedPalette ?? FULL_PALETTE;
          const applyPalette = mode === "full" || selectedPalette !== undefined;
          const toolbarButtonLayout = {
            width: { kind: "auto" as const },
            height: { kind: "cells" as const, value: 1 },
            padding: 0,
          };
          const buttonProps = (
            active: boolean,
          ): Pick<ButtonProps, "style" | "className" | "semantics"> =>
            applyPalette
              ? {
                  semantics: { role: "button" as const, state: { selected: active } },
                  ...(active ? { className: "bold" } : {}),
                  style: {
                    layout: toolbarButtonLayout,
                    paint: active
                      ? {
                          background: palette.indigo,
                          foreground: appearanceTextColor(
                            palette.selectionForeground,
                            palette.indigo,
                            palette.contrast,
                          ),
                        }
                      : {
                          foreground: appearanceTextColor(
                            palette.muted,
                            palette.surface,
                            palette.contrast,
                          ),
                        },
                  },
                }
              : {
                  semantics: { role: "button" as const, state: { selected: active } },
                  className: active ? "fg-accent bold" : "fg-muted",
                  style: { layout: toolbarButtonLayout },
                };
          const selection = (
            <Text<TextProps>
              {...(applyPalette
                ? {
                    style: {
                      paint: {
                        foreground: appearanceTextColor(
                          palette.selectionForeground,
                          palette.indigo,
                          palette.contrast,
                        ),
                      },
                    },
                  }
                : { className: "fg-accent", tone: "accent" as const })}
              text={palette.textDisplay === "ascii" ? ">" : "▸"}
              {...(palette.textDisplay === "ascii" ? {} : { glyph: "selection" as const })}
            />
          );
          const showSelectionMarker = mode === "full" || palette.textDisplay !== undefined;
          const stopStatusPaint: Pick<TextProps, "style" | "className" | "tone"> = applyPalette
            ? {
                style: {
                  ...(mode === "full" ? { layout: toolbarButtonLayout } : {}),
                  paint: {
                    foreground: appearanceTextColor(
                      stopRequest?.status === "unknown" ? palette.coral : palette.muted,
                      palette.surface,
                      palette.contrast,
                    ),
                  },
                },
              }
            : {
                className: "fg-muted",
                tone: stopRequest?.status === "unknown" ? ("danger" as const) : ("muted" as const),
              };
          const nodes: Record<string, UIElement | null> = {
            contextUsage: <Text text={contextView.usage()} />,
            originals: originals?.entry() ?? null,
            search: (
              <Button
                id={globalSearchInvokerId}
                label="Search"
                commandId="workspace.global-search"
                disabled={!globalSearchContext().connected || selectingSearchProfile}
                {...buttonProps(false)}
              >
                {mode === "minimal" ? "Menu" : "Search"}
              </Button>
            ),
            session: (
              <Button
                label="Session"
                commandId="workspace.session"
                {...buttonProps(sessionViewSelected)}
              >
                {showSelectionMarker && sessionViewSelected ? selection : null}
                Session
              </Button>
            ),
            profiles: (
              <Button
                label="Profiles"
                commandId="workspace.profiles"
                {...buttonProps(view === "profiles")}
              >
                {showSelectionMarker && view === "profiles" ? selection : null}
                Profiles
              </Button>
            ),
            plugins: (
              <Button
                id={pluginsInvokerId}
                label="Plugins"
                commandId="workspace.plugins"
                {...buttonProps(!!pluginsPage)}
              >
                Plugins
              </Button>
            ),
            approvals: (
              <Button
                label="Approvals"
                commandId="workspace.approvals"
                {...buttonProps(fileApprovalViewSelected)}
              >
                {showSelectionMarker && fileApprovalViewSelected ? selection : null}
                Approvals
              </Button>
            ),
            commands:
              options.commandPeer || commandApproval ? (
                <Button
                  label="Commands"
                  commandId="workspace.commands"
                  {...buttonProps(commandViewSelected)}
                >
                  {showSelectionMarker && commandViewSelected ? selection : null}
                  Commands
                </Button>
              ) : null,
            stop: (
              <Button<ButtonProps>
                id={toolbarControls.button}
                label="Stop"
                commandId="workspace.stop"
                disabled={stopDisabled}
                {...(applyPalette
                  ? {
                      style: {
                        layout: toolbarButtonLayout,
                        paint: {
                          foreground: appearanceTextColor(
                            palette.muted,
                            palette.surface,
                            palette.contrast,
                          ),
                        },
                      },
                    }
                  : {
                      className: "fg-muted",
                      style: { layout: toolbarButtonLayout },
                    })}
              >
                Stop
              </Button>
            ),
            usage: showToolbarUsage ? (
              <Button
                id={savedUsageInvokerId}
                label={savedUsageLabel}
                commandId="workspace.saved-usage"
                disabled={
                  !savedUsageAvailable() ||
                  !options.profilePeer.getSessionUsage ||
                  (!savedUsageEntries.length &&
                    !options.profilePeer.getSavedSessionRequests &&
                    !options.profilePeer.pageSavedSessionRequests)
                }
                {...buttonProps(false)}
              >
                {savedUsageLabel}
              </Button>
            ) : null,
            stopStatus: stopStatus ? (
              <Text
                text={displayAppearanceText(stopStatus, palette.textDisplay)}
                {...stopStatusPaint}
              />
            ) : null,
            destinationChange: destinationNotice ? (
              <Text
                text={displayAppearanceText(destinationNotice, palette.textDisplay)}
                tone="accent"
                {...(mode === "full" ? { style: { layout: toolbarButtonLayout } } : {})}
              />
            ) : null,
            continuation: continuationNotice ? (
              <Text
                text={continuationNotice}
                {...(mode === "full" ? { style: { layout: toolbarButtonLayout } } : {})}
              />
            ) : null,
            next: (
              <Text<TextProps>
                text={displayAppearanceText(
                  nextDestinationLabel(shownDestination),
                  palette.textDisplay,
                )}
                {...(applyPalette
                  ? {
                      style: {
                        ...(mode === "full" ? { layout: toolbarButtonLayout } : {}),
                        paint: {
                          foreground: appearanceTextColor(
                            palette.muted,
                            palette.surface,
                            palette.contrast,
                          ),
                        },
                      },
                    }
                  : { className: "fg-muted", tone: "muted" })}
              />
            ),
          };
          const toolbar = (
            <Stack
              id={toolbarControls.keys}
              {...(applyPalette
                ? {
                    style: {
                      paint: {
                        background: palette.surface,
                        foreground: appearanceTextColor(
                          palette.mist,
                          palette.surface,
                          palette.contrast,
                        ),
                      },
                    },
                  }
                : {})}
              className={cx("col", "w-full", applyPalette ? "bg-surface" : undefined)}
              direction="column"
              gap={0}
              bindings={view === "profiles" ? [] : [stopBinding]}
            >
              {toolbarLayout(mode, region).map((row) => (
                <Stack
                  className={cx("row", toolbarRowGap === 0 ? undefined : `gap-${toolbarRowGap}`)}
                  direction="row"
                  gap={toolbarRowGap}
                >
                  {row.map((item) => nodes[item.key] ?? null)}
                </Stack>
              ))}
            </Stack>
          );
          toolbarSnapshots.set(surface, toolbar);
          return toolbar;
        },
      };
      let resolvedWorkspace: UIElement;
      try {
        const workspace = presentation(frame);
        const layout = contributionReplacement?.snapshot;
        const layoutSelected =
          !layoutRestored &&
          sessionViewSelected &&
          layout?.layout?.some(
            (selection) =>
              selection.slot === "main-replacement" &&
              selection.contents.length &&
              !selection.collapsed,
          );
        let layoutControls = toolbarStopControls.get("plugin-layout-host");
        if (!layoutControls) {
          layoutControls = { button: allocateNodeId(), keys: allocateNodeId() };
          toolbarStopControls.set("plugin-layout-host", layoutControls);
        }
        if (layoutSelected) {
          renderedToolbarStopControls.add(layoutControls.keys);
          for (const id of collectSceneNodeIds(
            Button({ id: layoutControls.button, label: "SyPi · Stop" }),
          ))
            renderedToolbarStopControls.add(id);
        }
        const renderedWorkspace = layoutSelected ? (
          <Stack direction="column" className="col w-full h-full">
            <Stack
              id={layoutControls.keys}
              direction="row"
              bindings={[stopBinding]}
              style={HOST_CHROME_STYLE}
            >
              <Text text="SyPi · Host controls" />
              <Button label="SyPi · Restore default layout" commandId="workspace.layout.restore" />
              <Button
                id={`${layoutControls.keys}-search`}
                label="SyPi · Search"
                commandId="workspace.global-search"
              />
              <Button label="SyPi · Approvals" commandId="workspace.approvals" />
              <Button
                id={layoutControls.button}
                label="SyPi · Stop"
                commandId="workspace.stop"
                disabled={stopDisabled}
              />
            </Stack>
            {renderPluginLayout(layout, workspace, viewport)}
          </Stack>
        ) : (
          workspace
        );
        const invoker = Button({ id: globalSearchInvokerId, label: "Search" });
        globalSearchInvokerNodes = collectSceneNodeIds({ ...invoker, children: [] });
        if (layoutSelected)
          globalSearchInvokerNodes = new Set([
            ...globalSearchInvokerNodes,
            ...collectSceneNodeIds(
              Button({ id: `${layoutControls.keys}-search`, label: "SyPi · Search" }),
            ),
          ]);
        // Resolve inside the pass: afterwards the factories above only replay their snapshots.
        resolvedWorkspace = resolveViewportTree(renderedWorkspace, { viewport });
      } finally {
        collectingPresentation = false;
      }
      workspaceChromeRendered = true;
      return resolvedWorkspace;
    },
  });

  /** Learns what the host actually received: the tree every retained-node guard checks against. */
  function observeWorkspaceTree(rendered: UIElement): void {
    if (!workspaceChromeRendered) return;
    workspaceChromeRendered = false;
    retainedWorkspaceNodeIds = collectSceneNodeIds(rendered);
    workspaceDialogOpen = hasDialog(rendered);
    const profileContentRetained = retainsProfileContent(rendered);
    if (profileContentVisible !== profileContentRetained) {
      profileContentVisible = profileContentRetained;
      updateProfileOwner();
    }
    for (const id of renderedToolbarStopControls) {
      if (!retainedWorkspaceNodeIds.has(id)) renderedToolbarStopControls.delete(id);
    }
    refreshGlobalSearchActions();
    if (!globalSearch?.isOpen()) refreshTranscriptActions();
    refreshSkillsActions();
    refreshRecordedLibraryActions();
    refreshAdmissionPreviewActions();
    refreshModelBrowserActions();
    refreshMcpSettingsActions();
    refreshPluginsActions();
    refreshPortableActions();
    refreshSavedUsageActions();
    const entryContext = globalSearchContext();
    const searchEntry = (input?: UIActionContext) => {
      if (actions["workspace.global-search"] === searchEntry && sameSearchContext(entryContext))
        showGlobalSearch(input);
    };
    actions["workspace.global-search"] = searchEntry;
    const usageEntryContext = savedUsageContextKey();
    const usageEntryGeneration = savedUsageGeneration;
    const usageEntry = (input?: UIActionContext) => {
      if (
        input &&
        actions["workspace.saved-usage"] === usageEntry &&
        usageEntryGeneration === savedUsageGeneration &&
        usageEntryContext === savedUsageContextKey() &&
        retainedWorkspaceNodeIds.has(input.nodeId)
      )
        showSavedUsage(input);
    };
    actions["workspace.saved-usage"] = usageEntry;
  }

  // Surfaces that still render natively, each with the same host context as the chrome.
  const savedUsageSelectorSource: AppSource<null> = {
    getSnapshot: () => null,
    subscribe: () => () => undefined,
    render: (_state, context) => renderSavedUsageSelector(context?.viewport.columns ?? 80) ?? <></>,
    dispose: () => undefined,
  };
  // Search refreshes its context immediately before it renders, as it did inside the old pass.
  const searchSources = new WeakMap<AppSource<unknown>, AppSource<unknown>>();
  function searchSource(search: NonNullable<typeof globalSearch>): AppSource<unknown> {
    let wrapped = searchSources.get(search.source);
    if (!wrapped) {
      wrapped = {
        getSnapshot: () => search.source.getSnapshot(),
        subscribe: (listener) => search.source.subscribe(listener),
        render: (_state, context) => {
          search.updateContext();
          return search.source.render(search.source.getSnapshot(), context);
        },
        dispose: () => undefined,
      };
      searchSources.set(search.source, wrapped);
    }
    return wrapped;
  }
  const workspaceFrame = createWorkspaceFrame(
    {
      subscribe: (listener) => appSource.subscribe(listener),
      getSnapshot: () => appSource.getSnapshot(),
      hostApproval: () => view === "approval",
      chrome: appSource as AppSource<unknown>,
      overlays: () => {
        const slots: WorkspaceFrameSlot[] = [];
        if (pluginsPage) slots.push({ key: "plugins", source: pluginsPage.source });
        if (view === "session") slots.push({ key: "context", source: contextView.source });
        if (globalSearch) slots.push({ key: "search", source: searchSource(globalSearch) });
        slots.push({ key: "saved-usage-selector", source: savedUsageSelectorSource });
        if (savedUsage) slots.push({ key: "saved-usage", source: savedUsage.source });
        if (originals) slots.push({ key: "originals", source: originals.source });
        slots.push({ key: "results", source: results.source });
        return slots;
      },
      savedUsageActionError: () => savedUsageActionError,
    },
    observeWorkspaceTree,
  );
  /** Renders the frame in a private root for hosts that still consume a native source. */
  let frameBridge: AppSource<null> | undefined;

  const source: AppSource<number> = {
    getSnapshot: () => appSource.getSnapshot(),
    subscribe: (listener) => appSource.subscribe(listener),
    render: (_revision, context) => (frameBridge ??= workspaceFrame.bridge()).render(null, context),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      detachContributions();
      detachSavedUsage();
      closeRecordedLibrary();
      closeAdmissionPreview();
      closeModelBrowser();
      closeMcpSettings();
      closePlugins();
      unsubscribeGlobalSearch?.();
      globalSearch?.dispose();
      transientUsage = undefined;
      unsubscribeShell();
      unsubscribeOriginals?.();
      unsubscribeContext();
      contextView.dispose();
      originals?.dispose();
      unsubscribeResults();
      results.dispose();
      unsubscribeSavedSidebar?.();
      withdrawSavedSidebar();
      stopEditor();
      frameBridge?.dispose();
      appSource.dispose();
      shell.dispose();
      unsubscribeApproval();
      approvalView.dispose();
      unsubscribeMcpApproval?.();
      mcpApprovalView?.dispose();
      unsubscribePluginApproval?.();
      pluginApprovalView?.dispose();
      unsubscribeCommandApproval();
      commandApprovalView.dispose();
    },
  };

  function showSession(): void {
    if (disposed) return;
    closeGlobalSearch();
    detachSavedUsage();
    closeRecordedLibrary();
    closeAdmissionPreview();
    closeModelBrowser();
    closeMcpSettings();
    closePlugins();
    returnToSessionWhenSettled = false;
    view = "session";
    invalidate();
  }

  async function showProfiles(): Promise<void> {
    if (disposed) return;
    const owner = profileOwnerScope();
    await prepareProfileEditor();
    if (disposed || owner !== profileOwnerScope()) return;
    closeGlobalSearch();
    detachSavedUsage();
    if (editorClosed) createEditor();
    returnToSessionWhenSettled = false;
    view = "profiles";
    invalidate();
  }

  async function showApprovals(): Promise<void> {
    if (disposed) return;
    closeGlobalSearch();
    detachSavedUsage();
    commandApprovalViewSelected = false;
    view = "approval";
    returnToSessionWhenSettled = false;
    invalidate();
  }

  async function showCommands(): Promise<void> {
    if (disposed) return;
    closeGlobalSearch();
    detachSavedUsage();
    commandApprovalViewSelected = true;
    view = "approval";
    returnToSessionWhenSettled = false;
    refreshCommandApprovalView();
    invalidate();
  }

  function disconnect(): void {
    if (disposed || !transportAvailable) return;
    closeGlobalSearch();
    detachSavedUsage();
    closeAdmissionPreview();
    transportAvailable = false;
    withdrawSavedSidebar();
    session.setConnection("disconnected");
    if (approval) {
      approvalStatus = approvalPending
        ? "Connection lost · approval outcome unknown"
        : "Disconnected · approval unavailable";
      approvalPending = false;
    }
    refreshApprovalView();
    if (commandApproval) {
      commandApprovalStatus = commandApprovalPending
        ? "Connection lost · command decision outcome unknown"
        : "Disconnected · command approval unavailable";
    }
    refreshCommandApprovalView();
  }

  Object.assign(actions, {
    "workspace.layout.restore": () => {
      layoutRestored = true;
      invalidate();
    },
    "workspace.global-search": showGlobalSearch,
    "workspace.global-search-key": (input?: UIActionContext) => {
      if (
        !input ||
        input.inputRoute !== "keyboard" ||
        input.signal?.aborted ||
        workspaceDialogOpen ||
        globalSearch?.isOpen() ||
        input.commandId !== "workspace.global-search-key"
      )
        return;
      showGlobalSearch(input, "");
    },
    "workspace.session": showSession,
    "workspace.saved-usage": showSavedUsage,
    "workspace.admission-preview": showAdmissionPreview,
    "workspace.recorded-identities": () => showRecordedLibrary(),
    "workspace.models": showModelBrowser,
    "workspace.mcp-settings": showMcpSettings,
    "workspace.plugins": showPlugins,
    "workspace.profiles": showProfiles,
    "workspace.approvals": showApprovals,
    "workspace.commands": showCommands,
    "workspace.stop": () => requestStop(),
    "workspace.stop-continue": () => requestStop(true),
    "workspace.stop-continue-pointer": () => requestStop(true),
    "profile.close.request": () => {
      if (!disposed) editor.requestClose();
    },
    "profile.close.save": () => (disposed ? undefined : editor.saveAndClose()),
    "profile.close.discard": () => {
      if (!disposed) editor.discardAndClose();
    },
    "profile.close.cancel": () => {
      if (!disposed) editor.cancelClose();
    },
    "profile.close.dismiss": () => {
      if (!disposed) editor.cancelClose();
    },
    "profile.delete.request": () => {
      if (!disposed) editor.requestDelete();
    },
    "profile.delete.confirm": () => {
      if (!disposed) editor.confirmDelete();
    },
    "profile.delete.cancel": () => {
      if (!disposed) editor.cancelDelete();
    },
    "profile.delete.dismiss": () => {
      if (!disposed) editor.cancelDelete();
    },
    "profile.theme.toggle": () => (disposed ? undefined : editor.toggleTheme()),
    "profile.theme.revert": () => {
      if (!disposed) editor.revertTheme();
    },
    "profile.appearance.freeze": () => {
      if (!disposed) editor.freezeAppearance();
    },
    "profile.appearance.detach": () => {
      if (!disposed) editor.detachAppearance();
    },
    "profile.appearance.follow": () => {
      if (!disposed) editor.followAppearanceSource();
    },
    "profile.appearance.color-role.open": () => {
      if (!disposed) editor.openAppearanceColorRoles();
    },
    "profile.appearance.color-role.close": () => {
      if (!disposed) editor.closeAppearanceColorRoles();
    },
    "profile.appearance.optional.toggle": () => {
      if (!disposed) editor.toggleOptionalAppearance();
    },
    "profile.appearance.optional.colors": () => {
      if (!disposed) editor.setOptionalAppearanceTab("colors");
    },
    "profile.appearance.optional.modes": () => {
      if (!disposed) editor.setOptionalAppearanceTab("modes");
    },
    "profile.appearance.color.preview": () =>
      disposed ? undefined : editor.previewAppearanceColor(),
    "profile.appearance.color.reset": () => (disposed ? undefined : editor.resetAppearanceColor()),
    "profile.appearance.contrast.toggle": () =>
      disposed ? undefined : editor.toggleAppearanceContrast(),
    "profile.appearance.contrast.reset": () =>
      disposed ? undefined : editor.resetAppearanceContrast(),
    "profile.appearance.spacing.toggle": () =>
      disposed ? undefined : editor.toggleAppearanceSpacing(),
    "profile.appearance.spacing.reset": () =>
      disposed ? undefined : editor.resetAppearanceSpacing(),
    "profile.appearance.text-display.toggle": () =>
      disposed ? undefined : editor.toggleAppearanceTextDisplay(),
    "profile.appearance.text-display.reset": () =>
      disposed ? undefined : editor.resetAppearanceTextDisplay(),
    "profile.authReferences.freeze": () => {
      if (!disposed) editor.freezeAuthReferences();
    },
    "profile.authReferences.detach": () => {
      if (!disposed) editor.detachAuthReferences();
    },
    "profile.authReferences.follow": () => {
      if (!disposed) editor.followAuthReferencesSource();
    },
    "profile.layout.apply": () => (disposed ? undefined : editor.applyPluginLayout()),
    ...Object.fromEntries(
      (["previous", "next"] as const).map((direction) => [
        `profile.layout.${direction}`,
        (input?: UIActionContext) => {
          if (
            !disposed &&
            input &&
            currentProfileInput(editor, `profile.layout.${direction}`, input)
          )
            editor.choosePluginLayout(direction);
        },
      ]),
    ),
    ...Object.fromEntries(
      (["left", "right", "earlier", "later", "remove", "expand", "collapse"] as const).map(
        (operation) => [
          `profile.layout.${operation}`,
          (input?: UIActionContext) => {
            if (
              !disposed &&
              input &&
              currentProfileInput(editor, `profile.layout.${operation}`, input)
            )
              return editor.changePluginLayout(operation);
            return undefined;
          },
        ],
      ),
    ),
    "profile.authReferences.binding.choose": (context?: UIActionContext) =>
      !disposed && context ? editor.selectProviderBindingChoice(context) : undefined,
    "profile.authReferences.binding.use": () =>
      disposed ? undefined : editor.useSelectedProviderBinding(),
    "profile.pluginConfiguration.freeze": () =>
      disposed ? undefined : editor.freezePluginConfiguration(),
    "profile.pluginConfiguration.detach": () =>
      disposed ? undefined : editor.detachPluginConfiguration(),
    "profile.pluginConfiguration.follow": () =>
      disposed ? undefined : editor.followPluginConfigurationSource(),
    "profile.pluginConfiguration.section": () => {
      if (!disposed) editor.showPluginConfigurationControls();
    },
    "profile.instructions.section": () => {
      if (!disposed) editor.showInstructionsControls();
    },
    "profile.instructions.freeze": () => (disposed ? undefined : editor.freezeInstructions()),
    "profile.instructions.detach": () => (disposed ? undefined : editor.detachInstructions()),
    "profile.instructions.follow": () => (disposed ? undefined : editor.followInstructionsSource()),
    "profile.authReferences.detail.toggle": () => {
      if (!disposed) editor.toggleCompactAuthReferenceDetail();
    },
    "profile.section.toggle": () => {
      if (!disposed) editor.toggleCompactSection();
    },
    "profile.discard": () => (disposed ? undefined : editor.discard()),
    "profile.save": () => (disposed ? undefined : editor.save()),
    "profile.editor.open": (context?: UIActionContext) =>
      disposed ? undefined : editor.actions["profile.editor.open"]?.(context),
    "profile.create": () => (disposed ? undefined : editor.create()),
    "profile.copy": () => (disposed ? undefined : editor.saveAsCopy()),
    "profile.select.open": () => {
      if (!disposed) editor.openProfileOptions();
    },
    "profile.select.close": () => {
      if (!disposed) editor.closeProfileOptions();
    },
    "consent.activate": (context?: UIActionContext) => {
      if (
        disposed ||
        !context ||
        view !== "approval" ||
        !transportAvailable ||
        context.commandId !== "consent.activate" ||
        (context.inputRoute !== "keyboard" && context.inputRoute !== "pointer") ||
        !retainedWorkspaceNodeIds.has(context.nodeId)
      )
        return;
      if (mcpApproval && mcpApprovalView)
        return mcpApprovalView.actions["consent.activate"](context);
      if (pluginApproval && pluginApprovalView)
        return pluginApprovalView.actions["consent.activate"](context);
      return approval === null && commandApprovalViewSelected
        ? commandApprovalView.actions["consent.activate"]?.(context)
        : approvalView.actions["consent.activate"]?.(context);
    },
    "approval.approve": (context?: UIActionContext) =>
      !disposed && context ? approvalView.actions["approval.approve"](context) : undefined,
    "approval.deny": (context?: UIActionContext) =>
      !disposed && context ? approvalView.actions["approval.deny"](context) : undefined,
    "approval.scroll": (context?: UIActionContext) =>
      !disposed && context ? approvalView.actions["approval.scroll"](context) : undefined,
    "command-approval.approve": (context?: UIActionContext) =>
      !disposed && context
        ? commandApprovalView.actions["command-approval.approve"](context)
        : undefined,
    "command-approval.deny": (context?: UIActionContext) =>
      !disposed && context
        ? commandApprovalView.actions["command-approval.deny"](context)
        : undefined,
    "command-approval.scroll": (context?: UIActionContext) =>
      !disposed && context
        ? commandApprovalView.actions["command-approval.scroll"](context)
        : undefined,
    "command-approval.mode.always-ask": (context?: UIActionContext) =>
      !disposed && context
        ? commandApprovalView.actions["command-approval.mode.always-ask"](context)
        : undefined,
    "command-approval.mode.auto-approve": (context?: UIActionContext) =>
      !disposed && context
        ? commandApprovalView.actions["command-approval.mode.auto-approve"](context)
        : undefined,
    "command-approval.mode.approve-all": (context?: UIActionContext) =>
      !disposed && context
        ? commandApprovalView.actions["command-approval.mode.approve-all"](context)
        : undefined,
    "command-approval.grant.revoke": (context?: UIActionContext) =>
      !disposed && context
        ? commandApprovalView.actions["command-approval.grant.revoke"](context)
        : undefined,
  });

  for (const preset of NAMED_APPEARANCE_PRESETS) {
    actions[`profile.appearance.preset.${preset.id}`] = () =>
      disposed ? undefined : editor.previewAppearancePreset(preset.name);
  }

  for (const role of APPEARANCE_COLOR_ROLES) {
    actions[`profile.appearance.color-role.${role}`] = () =>
      disposed ? undefined : editor.selectAppearanceColorRole(role);
  }

  for (const [id, action] of Object.entries(actions)) {
    if (id.startsWith("profile.") && !profileActionBases.has(id)) registerProfileAction(id, action);
  }

  let transcriptCommands: string[] = [];
  function refreshTranscriptActions(): void {
    for (const commandId of transcriptCommands) Reflect.deleteProperty(actions, commandId);
    const current = shell.actions;
    transcriptCommands = Object.keys(current);
    for (const [commandId, action] of Object.entries(current)) {
      actions[commandId] = (context?: UIActionContext) => {
        if (
          !disposed &&
          view === "session" &&
          !recordedLibrary &&
          !savedUsage &&
          !savedUsageSelector &&
          !modelBrowser &&
          !mcpSettingsOpen &&
          !approval &&
          !commandApproval
        )
          action(context);
      };
    }
  }
  refreshTranscriptActions();
  const unsubscribeShell = shell.source.subscribe(() => {
    refreshTranscriptActions();
    invalidate();
  });
  const unsubscribeSavedSidebar =
    options.profilePeer.subscribeSavedSidebarChanges?.(refreshSavedSidebar);
  savedSidebarReady = true;
  refreshSavedSidebar();
  reconcileContributions();

  function applyQueue(queue: NonNullable<RuntimeClientSnapshot["queue"]>): void {
    if (disposed || !transportAvailable) return;
    const previous = runtimeSnapshot.queue;
    const stale =
      previous && previous.epoch === queue.epoch && BigInt(previous.cursor) > BigInt(queue.cursor);
    const next = stale ? previous : queue;
    const older = stale ? queue : previous;
    const rows = [...next.rows];
    for (const row of older?.rows ?? []) {
      if (
        row.state !== "removed" &&
        row.state !== "completed" &&
        row.state !== "failed" &&
        row.state !== "cancelled"
      )
        continue;
      const index = rows.findIndex(
        (current) =>
          current.scope.clientId === row.scope.clientId &&
          current.scope.submissionId === row.scope.submissionId &&
          matchesHistoryIdentity(current.scope.identity, row.scope.identity),
      );
      const current = rows[index];
      if (current && BigInt(current.version) < BigInt(row.version)) rows[index] = row;
      // Readback receipts can outlive the snapshot's bounded terminal tail.
      else if (!current && stale) rows.push(row);
    }
    session.updateRuntimeSnapshot({ ...runtimeSnapshot, queue: { ...next, rows } });
  }
  return {
    actions,
    keymap,
    session,
    source,
    /** The workspace for the application's React root; its source must call `observeTree`. */
    Frame: workspaceFrame.Frame,
    /** Reports the tree the host received so retained-node guards match what is on screen. */
    observeTree: observeWorkspaceTree,
    /**
     * Where focus belongs when nothing else holds it: a pending decision's Deny button, else
     * the message editor.
     */
    defaultFocusNodeId: (): string =>
      commandApprovalView.decisionFocusNodeId() ??
      approvalView.decisionFocusNodeId() ??
      shell.composerId,
    getPendingApproval: () => approval,
    disconnect,
    updateQueue: applyQueue,
    receiveNotification(frame: Uint8Array): void {
      if (disposed || !transportAvailable) return;
      // One runtime notice may update several child sources; publish only the settled view.
      const publication = appSource.beginTransaction();
      try {
        let envelope;
        try {
          envelope = parseRpcEnvelope(frame);
        } catch {
          options.requestResync("invalid-runtime-notification");
          return;
        }
        if (envelope.kind !== "notification" || !record(envelope.params)) return;
        const params = envelope.params;
        if (envelope.method.startsWith("runtime.context.")) {
          void contextView.refresh();
          return;
        }
        if (envelope.method === "runtime.queue.changed") {
          try {
            applyQueue(privateRuntimeQueue(params));
          } catch {
            options.requestResync("invalid-runtime-queue");
          }
        } else if (envelope.method === "runtime.session.event") {
          if (typeof params["frame"] !== "string") {
            options.requestResync("invalid-runtime-event-notification");
            return;
          }
          const eventFrame = new TextEncoder().encode(params["frame"]);
          let event: unknown;
          try {
            event = parseControlFrame(eventFrame).value;
          } catch {
            options.requestResync("invalid-runtime-event-notification");
            return;
          }
          if (record(event) && record(event["event"])) {
            const settled = event["event"];
            const execution = executionIdentity(settled["execution"]);
            if (
              settled["kind"] === "approval.resolved" &&
              (settled["decision"] === "approved" ||
                settled["decision"] === "denied" ||
                settled["decision"] === "cancelled") &&
              execution
            ) {
              const index = mcpApprovalQueue.findIndex(
                (entry) =>
                  entry.approval.approvalId === settled["approvalId"] &&
                  entry.owner.submissionId === settled["submissionId"] &&
                  matchesHistoryIdentity(event["identity"], entry.owner.identity) &&
                  sameExecution(execution, entry.approval.execution),
              );
              if (index !== -1) mcpApprovalQueue.splice(index, 1);
            }
            if (
              settled["kind"] === "approval.resolved" &&
              (settled["decision"] === "approved" ||
                settled["decision"] === "denied" ||
                settled["decision"] === "cancelled") &&
              mcpApproval &&
              mcpApprovalOwner &&
              settled["approvalId"] === mcpApproval.approvalId &&
              settled["submissionId"] === mcpApprovalOwner.submissionId &&
              matchesHistoryIdentity(event["identity"], mcpApprovalOwner.identity) &&
              execution &&
              sameExecution(execution, mcpApproval.execution)
            ) {
              advanceMcpApproval();
            }
            if (
              settled["kind"] === "approval.resolved" &&
              (settled["decision"] === "approved" ||
                settled["decision"] === "denied" ||
                settled["decision"] === "cancelled") &&
              approval &&
              approvalOwner &&
              settled["approvalId"] === approval.approvalId &&
              settled["submissionId"] === approvalOwner.submissionId &&
              matchesHistoryIdentity(event["identity"], approvalOwner.identity) &&
              execution &&
              sameExecution(execution, approval.execution)
            )
              setApproval(null, "File decision settled");
          }
          if (
            !record(event) ||
            !matchesHistoryIdentity(event["identity"], runtimeSnapshot.projection.identity)
          )
            return;
          const result = session.receiveEventFrames([eventFrame]);
          if (result.status !== "applied") options.requestResync("runtime-event-replay-required");
        } else if (envelope.method === "runtime.session.progress") {
          if (
            typeof params["submissionId"] !== "string" ||
            params["profileId"] !== runtimeSnapshot.profile.id ||
            !matchesHistoryIdentity(params["identity"], runtimeSnapshot.projection.identity) ||
            typeof params["text"] !== "string"
          )
            return;
          const execution = executionIdentity(params["execution"]);
          const activeSubmission = runtimeSnapshot.projection.submissions.find(
            (submission) =>
              submission.submissionId === params["submissionId"] &&
              submission.terminal === null &&
              submission.execution !== null &&
              execution !== undefined &&
              sameExecution(submission.execution, execution),
          );
          if (!activeSubmission) return;
          const id = `assistant-${params["submissionId"]}`;
          const previous = runtimeSnapshot.transcript.filter((entry) => entry.id !== id);
          const next: RuntimeClientSnapshot = {
            ...runtimeSnapshot,
            transcript: [
              ...previous,
              {
                id,
                kind: "assistant",
                status: "running",
                title: "assistant",
                content: params["text"],
              },
            ],
          };
          session.updateRuntimeSnapshot(next);
        } else if (envelope.method === "runtime.session.stop.state") {
          if (!record(params["snapshot"])) {
            options.requestResync("invalid-runtime-stop-state-notification");
            return;
          }
          let nextStop: RemoteActiveStopTarget | undefined;
          try {
            nextStop = privateRuntimeActiveStop(params["snapshot"]["activeStop"]);
          } catch {
            options.requestResync("invalid-runtime-stop-target");
            return;
          }
          if (!nextStop) {
            options.requestResync("runtime-stop-state-target-missing");
            return;
          }
          if (stopRequest?.status === "stopped" && sameStopTarget(stopRequest.target, nextStop))
            return;
          if (approval && !approvalTarget && approvalBelongsToStop(approval.execution, nextStop))
            approvalTarget = nextStop;
          if (approval && approvalTarget)
            approvalOwner = approvalEventOwner(approval.execution, approvalTarget);
          if (approval && (!approvalTarget || !sameStopTarget(approvalTarget, nextStop))) {
            stopProjectionNeedsResync = true;
            if (!approvalTarget) requestApprovalOwnerResync();
            return;
          }
          activeStop = nextStop;
          continuationNotice = continuationStatus(nextStop);
          if (
            nextStop.status === "stopping" &&
            stopRequest &&
            sameStopTarget(stopRequest.target, nextStop)
          ) {
            stopRequest = { target: nextStop, status: "pending" };
          }
        } else if (envelope.method === "runtime.session.terminal") {
          const settledTarget = terminalTarget(params);
          if (!settledTarget) {
            options.requestResync("invalid-runtime-terminal-target");
            return;
          }
          const settlesApproval = approvalTarget && sameStopTarget(approvalTarget, settledTarget);
          const settlesMcpApproval =
            mcpApprovalTarget && sameStopTarget(mcpApprovalTarget, settledTarget);
          const settlesObservedWork =
            settlesApproval ||
            settlesMcpApproval ||
            (activeStop && sameStopTarget(activeStop, settledTarget)) ||
            (stopRequest && sameStopTarget(stopRequest.target, settledTarget));
          if (activeStop && sameStopTarget(activeStop, settledTarget)) activeStop = undefined;
          if (stopRequest && sameStopTarget(stopRequest.target, settledTarget)) {
            stopRequest =
              params["status"] === "stopped"
                ? {
                    target: settledTarget,
                    status: "stopped",
                    outcomeUnknown: params["outcomeUnknown"] === true,
                  }
                : undefined;
          }
          if (settlesApproval) setApproval(null, "File decision settled");
          else if (approval && !approvalTarget) requestApprovalOwnerResync();
          for (let index = mcpApprovalQueue.length - 1; index >= 0; index--) {
            const entry = mcpApprovalQueue[index];
            if (entry && sameStopTarget(entry.target, settledTarget))
              mcpApprovalQueue.splice(index, 1);
          }
          if (settlesMcpApproval) advanceMcpApproval();
          if (!sameHistoryIdentity(settledTarget.identity, runtimeSnapshot.projection.identity)) {
            if (settlesObservedWork)
              continuationNotice = `Finished under ${continuedProfileLabel(settledTarget.execution.profileId)}; its result remains in that session's history`;
            invalidate();
            return;
          }
          const id = `assistant-${settledTarget.submissionId}`;
          const existing = runtimeSnapshot.transcript.find((entry) => entry.id === id);
          const stoppedCleanly =
            params["status"] === "stopped" && params["outcomeUnknown"] !== true;
          const content =
            typeof params["text"] === "string" && params["text"] !== ""
              ? params["text"]
              : params["status"] === "stopped"
                ? stoppedCleanly
                  ? "Stopped before any reply"
                  : "No reply was saved before Stop"
                : (existing?.content ?? "Run finished without a saved reply");
          const next: RuntimeClientSnapshot = {
            ...runtimeSnapshot,
            transcript: [
              ...runtimeSnapshot.transcript.filter((entry) => entry.id !== id),
              {
                id,
                kind: "assistant",
                status:
                  params["status"] === "completed"
                    ? "completed"
                    : stoppedCleanly
                      ? "cancelled"
                      : "failed",
                title:
                  params["status"] === "stopped" && !stoppedCleanly
                    ? "outcome unknown"
                    : "assistant",
                content,
              },
            ],
          };
          session.updateRuntimeSnapshot(next);
          continuationNotice = undefined;
        } else if (envelope.method === "runtime.approval.pending") {
          const next = approvalProjection(params);
          if (!next) return;
          showApprovalForPending();
          commandApprovalViewSelected = false;
          setApproval(
            next,
            "User decision required · model output cannot authorize this file change",
          );
        } else if (envelope.method === "runtime.command.approval.pending") {
          let next: PrivateRuntimeCommandApproval | undefined;
          try {
            next = privateRuntimeCommandApproval(params);
          } catch {
            options.requestCommandResync?.("invalid-command-approval-notification");
            return;
          }
          if (!next) return;
          showApprovalForPending();
          commandApprovalViewSelected = true;
          setCommandApproval(next, "User decision required for this exact command");
        } else if (envelope.method === "runtime.command.approval.resolved") {
          if (
            params["decision"] !== "approved" &&
            params["decision"] !== "denied" &&
            params["decision"] !== "cancelled"
          )
            return;
          const raw = params["approval"];
          const execution = record(raw) ? executionIdentity(raw["execution"]) : undefined;
          if (
            !record(raw) ||
            Object.keys(raw).length !== 4 ||
            typeof raw["approvalId"] !== "string" ||
            typeof raw["callId"] !== "string" ||
            typeof raw["binding"] !== "string" ||
            !execution
          ) {
            options.requestCommandResync?.("invalid-command-settlement-notification");
            return;
          }
          const target = {
            approvalId: raw["approvalId"],
            callId: raw["callId"],
            binding: raw["binding"],
            execution,
          };
          for (let index = commandApprovalQueue.length - 1; index >= 0; index--)
            if (sameCommandTarget(commandApprovalQueue[index] ?? null, target))
              commandApprovalQueue.splice(index, 1);
          if (sameCommandTarget(commandApproval, target))
            setCommandApproval(null, "Command decision settled");
        } else if (envelope.method === "runtime.mcp.approval.pending") {
          if (!mcpApprovalView || !transportAvailable) return;
          let next: McpApproval;
          try {
            next = parseMcpApprovalPending(params);
          } catch {
            return;
          }
          const parentStop = activeStop;
          if (
            !parentStop ||
            (!sameExecution(next.execution, parentStop.execution) &&
              !runtimeSnapshot.queue?.children?.some(
                (child) =>
                  sameExecution(child.child.execution, next.execution) &&
                  sameExecution(child.parent.execution, parentStop.execution),
              ))
          )
            return;
          if (mcpApproval && JSON.stringify(mcpApproval) !== JSON.stringify(next)) {
            if (
              !mcpApprovalQueue.some(
                (entry) => JSON.stringify(entry.approval) === JSON.stringify(next),
              )
            )
              mcpApprovalQueue.push({
                approval: next,
                target: parentStop,
                owner: approvalEventOwner(next.execution, parentStop),
              });
            return;
          }
          mcpApproval = next;
          mcpApprovalTarget = parentStop;
          mcpApprovalOwner = approvalEventOwner(next.execution, parentStop);
          mcpApprovalView.update(next);
          commandApprovalViewSelected = false;
          showApprovalForPending();
        } else if (envelope.method === "runtime.plugin.approval.pending") {
          if (!pluginApprovalView || !transportAvailable) return;
          let next: PluginApproval;
          try {
            next = parsePluginApproval(params);
          } catch {
            return;
          }
          if (pluginApproval && JSON.stringify(pluginApproval) !== JSON.stringify(next)) {
            if (
              !pluginApprovalQueue.some((entry) => JSON.stringify(entry) === JSON.stringify(next))
            )
              pluginApprovalQueue.push(next);
            return;
          }
          pluginApproval = next;
          pluginApprovalView.update(next);
          commandApprovalViewSelected = false;
          showApprovalForPending();
        } else if (envelope.method === "runtime.plugin.approval.resolved") {
          if (params["decision"] === "approved" || params["decision"] === "denied") {
            const raw = params["approval"];
            const execution = record(raw) ? raw["execution"] : undefined;
            if (
              !record(raw) ||
              Object.keys(raw).length !== 3 ||
              typeof raw["approvalId"] !== "string" ||
              typeof raw["binding"] !== "string" ||
              !record(execution) ||
              Object.keys(execution).length !== 4 ||
              typeof execution["profileId"] !== "string" ||
              typeof execution["generation"] !== "string" ||
              typeof execution["configRevision"] !== "string" ||
              !(execution["runId"] === null || typeof execution["runId"] === "string")
            )
              return;
            settlePluginApproval({
              approvalId: raw["approvalId"],
              binding: raw["binding"],
              execution: {
                profileId: execution["profileId"],
                runId: execution["runId"],
                generation: execution["generation"],
                configRevision: execution["configRevision"],
              },
            });
          }
        } else if (envelope.method === "runtime.command.stop.state") {
          const previous = commandActiveStop;
          let next: RemoteActiveStopTarget | undefined;
          try {
            const raw = params["activeStop"];
            next = raw === null ? undefined : privateRuntimeActiveStop(raw);
          } catch {
            options.requestCommandResync?.("invalid-command-stop-state");
            return;
          }
          commandActiveStop = next;
          if (
            next &&
            commandResult &&
            (next.submissionId !== commandResult.submissionId ||
              !sameExecution(next.execution, commandResult.execution))
          ) {
            commandResult = null;
          }
          if (
            !next &&
            previous &&
            commandApproval &&
            sameExecution(previous.execution, commandApproval.execution)
          ) {
            setCommandApproval(null, "Command run stopped · reconcile status");
          } else {
            refreshCommandApprovalView();
          }
        } else if (envelope.method === "runtime.command.result") {
          let next: RuntimeCommandResultProjection;
          try {
            next = privateRuntimeCommandResult(params);
          } catch {
            options.requestCommandResync?.("invalid-command-result-notification");
            return;
          }
          const currentIdentity = runtimeSnapshot.projection.identity;
          if (
            !sameHistoryIdentity(next.identity, currentIdentity) ||
            next.execution.profileId !== runtimeSnapshot.profile.id ||
            !commandActiveStop ||
            commandActiveStop.submissionId !== next.submissionId ||
            !sameExecution(commandActiveStop.execution, next.execution)
          ) {
            options.requestCommandResync?.("stale-command-result-target");
            return;
          }
          commandResult = next;
          if (
            commandApproval?.callId === next.callId &&
            sameExecution(commandApproval.execution, next.execution)
          ) {
            setCommandApproval(null, "Command result is bound to the current execution");
          }
          commandApprovalStatus = "Command result is bound to the current execution";
          commandApprovalViewSelected = true;
          view = "approval";
          refreshCommandApprovalView();
        } else if (envelope.method === "runtime.command.settings.changed") {
          try {
            commandApprovalSettings = privateRuntimeCommandSettings(params["settings"]);
          } catch {
            options.requestCommandResync?.("invalid-command-settings-notification");
            return;
          }
          refreshCommandApprovalView();
        } else if (envelope.method === "runtime.session.usage") {
          const next = parseTransientUsage(params);
          if (!next || !currentTransientUsage(next, runtimeSnapshot, activeStop)) return;
          transientUsage = next;
        }
        invalidate();
      } finally {
        publication.commit();
      }
    },
    updateCommandState(
      next: PrivateRuntimeCommandState,
      updateOptions: { readonly reconciled?: boolean } = {},
    ): void {
      if (disposed) return;
      const reconciled = updateOptions.reconciled === true && commandStateReconciles(next);
      if (updateOptions.reconciled === true) commandRecoveryTarget = undefined;
      commandApprovalSettings = next.settings;
      if (
        next.activeStop &&
        commandResult &&
        (next.activeStop.submissionId !== commandResult.submissionId ||
          !sameExecution(next.activeStop.execution, commandResult.execution))
      ) {
        commandResult = null;
      }
      commandActiveStop = next.activeStop;
      if (next.pendingApproval) {
        const target = {
          ...next.pendingApproval,
          binding: next.pendingApproval.bindings.decision,
        };
        // The runtime snapshot names the oldest pending command; earlier entries have settled.
        const index = commandApprovalQueue.findIndex((entry) => sameCommandTarget(entry, target));
        if (index !== -1) commandApprovalQueue.splice(0, index + 1);
        commandApproval = next.pendingApproval;
        commandApprovalPending = false;
        commandApprovalStatus = "Command decision state confirmed by runtime";
        commandApprovalViewSelected = true;
        showApprovalForPending();
      } else if (commandApproval) {
        commandApprovalQueue.length = 0;
        commandApproval = null;
        commandApprovalPending = false;
        commandApprovalStatus = "No command approval is pending";
        returnToSessionIfSettled();
      }
      refreshCommandApprovalView(reconciled);
      invalidate();
    },
    updateSnapshot(
      next: RuntimeClientSnapshot,
      frame: Uint8Array,
      pendingApproval: PrivateRuntimeApproval | undefined,
      nextStop: RemoteActiveStopTarget | undefined,
      currentDestination?: PrivateNextDestination,
    ): void {
      if (disposed) return;
      const runtime = transportAvailable ? next : { ...next, connection: "disconnected" as const };
      const ownerChanged =
        runtimeSnapshot.profile.id !== runtime.profile.id ||
        runtimeSnapshot.projection.identity.runtimeId !== runtime.projection.identity.runtimeId;
      const result = session.replaceSnapshot(frame, runtime);
      if (result.status !== "applied") {
        options.requestResync("runtime-snapshot-rejected");
        return;
      }
      if (!approval || (approvalTarget && nextStop && sameStopTarget(approvalTarget, nextStop)))
        activeStop = nextStop ?? (approval ? activeStop : undefined);
      else if (nextStop) stopProjectionNeedsResync = true;
      nextDestination = destinationForProfile(currentDestination, runtime.profile.id);
      continuationNotice = nextStop ? continuationStatus(nextStop) : undefined;
      if (!ownerChanged) refreshSavedSidebar();
      if (pendingApproval) {
        showApprovalForPending();
        setApproval(
          pendingApproval,
          "User decision required · model output cannot authorize this file change",
          true,
        );
      } else if (approval && !approvalTarget) {
        requestApprovalOwnerResync();
      }
      invalidate();
    },
  };
}

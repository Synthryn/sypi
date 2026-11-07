#!/usr/bin/env node
/** @jsxImportSource @sytui/react */

import { silenceSqliteExperimentalWarning } from "../../../packages/runtime/src/sqlite-warning.ts";
import { createDefaultHostedIndexClient } from "../../../packages/runtime/src/plugins/index/client.ts";
import { run, type RenderContext, type SytuiClipboard, type SytuiHandle } from "sytui";
import { clipboardWriteStatus } from "./transcript/result-clipboard.ts";
import { attachOrStartRuntime, takeEarlyLaunch } from "./app/runtime-host.ts";
import {
  createRoot,
  useClipboard,
  useRenderContext,
  type AppServices,
  type ReactRoot,
} from "@sytui/react";
import { useLayoutEffect, type ReactElement, type ReactNode } from "react";
import { ExitDialogShell, createExitDialog } from "./app/exit-dialog.tsx";
import { createExitPeer } from "../../../packages/client/src/exit-peer.ts";
import type { QuitChoice } from "../../../packages/runtime/src/service/quit-settings.ts";
import { OnboardingSwitch } from "./app/onboarding-switch.tsx";
import { LiveActionRegistry } from "./presentation/live-action-registry.ts";
import { createOnboarding } from "./app/onboarding.tsx";
import { realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../packages/protocol/src/session-contract.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import type { PluginManagementPeer } from "../../../packages/client/src/plugins.ts";
import { createPluginClient } from "../../../packages/client/src/plugin-client.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import type {
  PrivateRuntimeApplication,
  PrivateRuntimeProvider,
  RuntimeCommandPolicy,
} from "../../../packages/runtime/src/main.ts";
import type { CommandApprovalMode } from "../../../packages/runtime/src/commands/command-approval.ts";
import type {
  CommandRisk,
  CommandReviewerSelection,
} from "../../../packages/runtime/src/commands/command-review.ts";
import type {
  PrivateRuntimeApproval,
  PrivateRuntimeCommandApproval,
  PrivateRuntimeCommandApprovalTarget,
} from "../../../packages/runtime/src/service/application.ts";
import type { ManagedFileUserPolicy } from "../../../packages/runtime/src/tools/managed-files.ts";
import {
  createClientWorkspace,
  workspaceKeymap,
  composerMaximumRows,
  type WorkspaceUiOptions,
} from "./app/client-app.tsx";
import type { MultilineComposerOptions } from "./composer/composer.tsx";
import {
  parsePresentationArguments,
  prepareMinimalPresentation,
  prepareFullPresentation,
  selectPresentation,
  type PresentationMode,
} from "./presentation/select.ts";
import { sypiTheme } from "./presentation/theme.ts";

const ESCAPE_TRANSPORT_TIMEOUT_MS = 100;

function isControlObject(value: ControlValue): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function trackPrivateRequests(
  connection: PrivateLocalConnection,
  pendingRequests: Set<Promise<Uint8Array>>,
  pendingApprovalDecisions: Set<Promise<Uint8Array>> | undefined,
  isConnected: () => boolean,
): PrivateLocalConnection {
  return {
    sendFrame(frame) {
      if (!isConnected())
        return Promise.reject(new Error("private runtime connection is disconnected"));
      let isApprovalDecision = false;
      try {
        const call = parseRpcEnvelope(frame);
        isApprovalDecision =
          call.kind === "request" &&
          (call.method === "client.approval.decide" ||
            call.method === "client.command.approval.decide");
      } catch {
        // The original connection path reports malformed request frames.
      }
      let request: Promise<Uint8Array>;
      request = connection.sendFrame(frame).finally(() => {
        pendingRequests.delete(request);
        if (isApprovalDecision) pendingApprovalDecisions?.delete(request);
      });
      pendingRequests.add(request);
      if (isApprovalDecision) pendingApprovalDecisions?.add(request);
      return request;
    },
    onFrame: (listener) => connection.onFrame(listener),
    onDisconnect: (listener) => connection.onDisconnect?.(listener) ?? (() => {}),
    close: () => connection.close(),
  };
}

type CommandApprovalNotice = Pick<
  PrivateRuntimeCommandApproval,
  "approvalId" | "callId" | "grantId" | "execution" | "bindings"
>;

type ApprovalNotice = Pick<PrivateRuntimeApproval, "approvalId" | "approvalBinding" | "execution">;

function identifier(value: ControlValue | undefined): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0")
  );
}

function approvalNotice(frame: Uint8Array): ApprovalNotice | undefined {
  try {
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind !== "notification" || envelope.method !== "runtime.approval.pending")
      return undefined;
    const params = envelope.params;
    if (!params || !isControlObject(params)) return undefined;
    const execution = params["execution"];
    if (execution === undefined || !isControlObject(execution)) return undefined;
    const { approvalId, approvalBinding } = params;
    const profileId = execution["profileId"];
    const runId = execution["runId"];
    const generation = execution["generation"];
    const configRevision = execution["configRevision"];
    if (
      !identifier(approvalId) ||
      !identifier(approvalBinding) ||
      !identifier(profileId) ||
      !identifier(runId) ||
      !identifier(generation) ||
      !identifier(configRevision)
    )
      return undefined;
    return {
      approvalId,
      approvalBinding,
      execution: { profileId, runId, generation, configRevision },
    };
  } catch {
    return undefined;
  }
}

function sameApprovalNotice(notice: ApprovalNotice, approval: PrivateRuntimeApproval): boolean {
  return (
    notice.approvalId === approval.approvalId &&
    notice.approvalBinding === approval.approvalBinding &&
    notice.execution.profileId === approval.execution.profileId &&
    notice.execution.runId === approval.execution.runId &&
    notice.execution.generation === approval.execution.generation &&
    notice.execution.configRevision === approval.execution.configRevision
  );
}

function commandApprovalNotice(frame: Uint8Array): CommandApprovalNotice | undefined {
  try {
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind !== "notification" || envelope.method !== "runtime.command.approval.pending")
      return undefined;
    const params = envelope.params;
    if (!params || !isControlObject(params)) return undefined;
    const execution = params["execution"];
    const bindings = params["bindings"];
    const { approvalId, callId, grantId } = params;
    if (
      !identifier(approvalId) ||
      !identifier(callId) ||
      !identifier(grantId) ||
      execution === undefined ||
      !isControlObject(execution) ||
      bindings === undefined ||
      !isControlObject(bindings)
    )
      return undefined;
    const profileId = execution["profileId"];
    const runId = execution["runId"];
    const generation = execution["generation"];
    const configRevision = execution["configRevision"];
    const action = bindings["action"];
    const context = bindings["context"];
    const policy = bindings["policy"];
    const decision = bindings["decision"];
    if (
      !identifier(profileId) ||
      !identifier(runId) ||
      !identifier(generation) ||
      !identifier(configRevision) ||
      !identifier(action) ||
      !identifier(context) ||
      !identifier(policy) ||
      !identifier(decision)
    )
      return undefined;
    return {
      approvalId,
      callId,
      grantId,
      execution: { profileId, runId, generation, configRevision },
      bindings: { action, context, policy, decision },
    };
  } catch {
    return undefined;
  }
}

function sameCommandApprovalNotice(
  notice: CommandApprovalNotice,
  approval: PrivateRuntimeCommandApproval,
): boolean {
  return (
    notice.approvalId === approval.approvalId &&
    notice.callId === approval.callId &&
    notice.grantId === approval.grantId &&
    notice.execution.profileId === approval.execution.profileId &&
    notice.execution.runId === approval.execution.runId &&
    notice.execution.generation === approval.execution.generation &&
    notice.execution.configRevision === approval.execution.configRevision &&
    notice.bindings.decision === approval.bindings.decision
  );
}

function createApprovalNotificationSignal(): {
  notify(notice: ApprovalNotice): void;
  hasQueued(): boolean;
  take(): ApprovalNotice | undefined;
  wait(): { readonly promise: Promise<ApprovalNotice>; cancel(): void };
} {
  const queued: ApprovalNotice[] = [];
  let resolveNext: ((notice: ApprovalNotice) => void) | undefined;
  return {
    notify(notice) {
      const deliver = resolveNext;
      if (deliver) {
        resolveNext = undefined;
        deliver(notice);
      } else {
        queued.push(notice);
      }
    },
    hasQueued() {
      return queued.length > 0;
    },
    take() {
      return queued.shift();
    },
    wait() {
      const existing = queued.shift();
      if (existing) {
        return { promise: Promise.resolve(existing), cancel() {} };
      }
      let resolveWait!: (notice: ApprovalNotice) => void;
      const promise = new Promise<ApprovalNotice>((deliver) => {
        resolveWait = deliver;
      });
      resolveNext = resolveWait;
      return {
        promise,
        cancel() {
          if (resolveNext === resolveWait) resolveNext = undefined;
        },
      };
    },
  };
}

function createCommandApprovalNotificationSignal(): {
  notify(notice: CommandApprovalNotice): void;
  hasQueued(): boolean;
  take(): CommandApprovalNotice | undefined;
  wait(): { readonly promise: Promise<CommandApprovalNotice>; cancel(): void };
} {
  const queued: CommandApprovalNotice[] = [];
  let resolveNext: ((notice: CommandApprovalNotice) => void) | undefined;
  return {
    notify(notice) {
      const deliver = resolveNext;
      if (deliver) {
        resolveNext = undefined;
        deliver(notice);
      } else {
        queued.push(notice);
      }
    },
    hasQueued() {
      return queued.length > 0;
    },
    take() {
      return queued.shift();
    },
    wait() {
      const existing = queued.shift();
      if (existing) return { promise: Promise.resolve(existing), cancel() {} };
      let resolveWait!: (notice: CommandApprovalNotice) => void;
      const promise = new Promise<CommandApprovalNotice>((deliver) => {
        resolveWait = deliver;
      });
      resolveNext = resolveWait;
      return {
        promise,
        cancel() {
          if (resolveNext === resolveWait) resolveNext = undefined;
        },
      };
    },
  };
}

async function settlePendingApprovalsBeforeQuit(
  approvalPeer: ReturnType<typeof createRemoteProfilePeer> | undefined,
  pendingRequests: Set<Promise<Uint8Array>>,
  pendingApprovalDecisions: Set<Promise<Uint8Array>>,
  approvalNotifications: ReturnType<typeof createApprovalNotificationSignal>,
): Promise<void> {
  if (!approvalPeer) return;
  let observedNotice: ApprovalNotice | undefined;
  while (observedNotice || approvalNotifications.hasQueued() || pendingRequests.size > 0) {
    if (pendingApprovalDecisions.size > 0) {
      await Promise.allSettled(pendingApprovalDecisions);
      continue;
    }
    const notice = observedNotice ?? approvalNotifications.take();
    observedNotice = undefined;
    if (notice) {
      const recovered = await approvalPeer.openWorkspace();
      const pending = recovered.pendingApproval;
      if (pending && sameApprovalNotice(notice, pending))
        await approvalPeer.decideApproval(recovered.pendingApproval, "deny");
      continue;
    }
    if (pendingRequests.size === 0) break;
    const signal = approvalNotifications.wait();
    try {
      const wake = await Promise.race([
        signal.promise.then((value) => ({ kind: "approval" as const, value })),
        Promise.allSettled(pendingRequests).then(() => ({ kind: "settled" as const })),
      ]);
      if (wake.kind === "approval") observedNotice = wake.value;
    } finally {
      signal.cancel();
    }
  }
}

async function settlePendingCommandApprovalsBeforeQuit(
  approvalPeer: ReturnType<typeof createRemoteProfilePeer> | undefined,
  pendingRequests: Set<Promise<Uint8Array>>,
  pendingApprovalDecisions: Set<Promise<Uint8Array>>,
  approvalNotifications: ReturnType<typeof createCommandApprovalNotificationSignal>,
): Promise<void> {
  if (!approvalPeer) return;
  let observedNotice: CommandApprovalNotice | undefined;
  while (observedNotice || approvalNotifications.hasQueued() || pendingRequests.size > 0) {
    if (pendingApprovalDecisions.size > 0) {
      await Promise.allSettled(pendingApprovalDecisions);
      continue;
    }
    const notice = observedNotice ?? approvalNotifications.take();
    observedNotice = undefined;
    if (notice) {
      const recovered = await approvalPeer.getCommandState();
      const pending = recovered.pendingApproval;
      if (pending && sameCommandApprovalNotice(notice, pending)) {
        const target: PrivateRuntimeCommandApprovalTarget = {
          approvalId: pending.approvalId,
          callId: pending.callId,
          execution: pending.execution,
          binding: pending.bindings.decision,
        };
        await approvalPeer.decideCommandApproval(target, "deny");
      }
      continue;
    }
    if (pendingRequests.size === 0) break;
    const signal = approvalNotifications.wait();
    try {
      const wake = await Promise.race([
        signal.promise.then((value) => ({ kind: "approval" as const, value })),
        Promise.allSettled(pendingRequests).then(() => ({ kind: "settled" as const })),
      ]);
      if (wake.kind === "approval") observedNotice = wake.value;
    } finally {
      signal.cancel();
    }
  }
}

/** What the workspace asks of the running terminal; the root fills it in once mounted. */
interface HostServicesState {
  requestFocus?: ((nodeId: string) => void) | undefined;
  clipboard?: SytuiClipboard | undefined;
}

/** Hands the application's focus requests and clipboard to the workspace, which lives outside React. */
function HostServices({
  services,
  children,
}: {
  readonly services: HostServicesState;
  readonly children?: ReactNode;
}): ReactElement {
  const clipboard = useClipboard();
  const context = useRenderContext<RenderContext>();
  useLayoutEffect(() => {
    services.clipboard = clipboard;
    services.requestFocus = (nodeId) => context.requestFocus?.(BigInt(nodeId));
    return () => {
      services.clipboard = undefined;
      services.requestFocus = undefined;
    };
  }, [services, clipboard, context]);
  return <>{children}</>;
}

const unavailableCapabilities = (): never => {
  throw new TypeError("terminal capabilities are unavailable without a running terminal");
};

/** The application services of a root that no terminal runs: nothing can exit, copy or probe. */
const detachedApp: AppServices = {
  exit: () => undefined,
  clipboard: {
    write: async () => ({
      ok: false,
      code: "SYTUI_CLIPBOARD_UNAVAILABLE",
      message: "no terminal is running",
    }),
  },
  capabilities: {
    get snapshot() {
      return unavailableCapabilities();
    },
    get pointer() {
      return unavailableCapabilities();
    },
    get: unavailableCapabilities,
    supports: unavailableCapabilities,
  },
};

export type PrivateNativeWorkspace = ReturnType<typeof createClientWorkspace>;
/** The workspace as the UI runs it: rendered through the application's React root. */
export type PrivateNativeUi = Omit<PrivateNativeWorkspace, "source"> & {
  readonly source: ReactRoot;
};

export interface PrivateNativeApplicationOptions extends WorkspaceUiOptions {
  readonly stateDirectory?: string;
  readonly workspaceDirectory?: string;
  readonly provider?: PrivateRuntimeProvider;
  readonly grants?: ManagedFileUserPolicy["grants"];
  readonly commandPolicy?: RuntimeCommandPolicy;
  readonly attach?: { readonly socketPath: string; readonly userCredentialPath: string };
  readonly presentation?: PresentationMode;
  /** Used by the compiled native consumer test; production uses the public SyTUI runner. */
  readonly runUi?: (
    workspace: PrivateNativeUi,
    runtime: PrivateRuntimeApplication | undefined,
  ) => Promise<unknown>;
}

interface ParsedApplicationCommand extends WorkspaceUiOptions {
  readonly presentation: PresentationMode;
  readonly runtime:
    | {
        readonly stateDirectory: string;
        readonly workspaceDirectory: string;
        readonly grants?: ManagedFileUserPolicy["grants"];
        readonly commandPolicy?: RuntimeCommandPolicy;
      }
    | { readonly socketPath: string; readonly userCredentialPath: string };
  readonly fixtureProvider: boolean;
}

function validGrantDirectory(value: string): boolean {
  if (isAbsolute(value) || value.includes("\0")) return false;
  if (value === ".") return true;
  return value.split(/[\\/]/u).every((part) => part.length > 0 && part !== "." && part !== "..");
}

export function parsePrivateNativeArguments(args: readonly string[]): ParsedApplicationCommand {
  const presentation = parsePresentationArguments(args);
  let stateDirectory: string | undefined;
  let workspaceDirectory = process.cwd();
  let grantDirectory: string | undefined;
  let writeDirectory: string | undefined;
  let socketPath: string | undefined;
  let userCredentialPath: string | undefined;
  let fixtureProvider = false;
  let submitKey: MultilineComposerOptions["submitKey"];
  let stopContinueKey: string | undefined;
  let searchKey: string | undefined;
  let composerHeight: number | undefined;
  const commandExecutables: string[] = [];
  let commandMode: CommandApprovalMode | undefined;
  let reviewerProvider: CommandReviewerSelection["providerReference"] | undefined;
  let reviewerModel: string | undefined;
  let reviewerCredential: string | undefined;
  let reviewMaximumRisk: CommandRisk | undefined;
  for (let index = 0; index < args.length; index++) {
    const option = args[index];
    const value = args[index + 1];
    if (option === "--ui") {
      index++;
    } else if (option === "--stop-continue-key") {
      if (stopContinueKey !== undefined || !value || value.startsWith("--"))
        throw new Error("--stop-continue-key requires one keymap shortcut");
      stopContinueKey = value;
      index++;
    } else if (option === "--composer-max-rows") {
      if (composerHeight !== undefined || !value || value.startsWith("--"))
        throw new Error("--composer-max-rows requires one positive safe integer");
      composerHeight = composerMaximumRows(Number(value));
      index++;
    } else if (option === "--search-key") {
      if (searchKey !== undefined || !value || value.startsWith("--"))
        throw new Error("--search-key requires one keymap shortcut");
      searchKey = value;
      index++;
    } else if (option === "--submit-key") {
      if (submitKey !== undefined) throw new Error("--submit-key may be specified only once");
      if (!value || value.startsWith("--"))
        throw new Error("--submit-key requires exactly one value: enter or control-enter");
      if (value !== "enter" && value !== "control-enter")
        throw new Error("--submit-key must be enter or control-enter");
      submitKey = value;
      index++;
    } else if (option === "--state-directory" && value) {
      stateDirectory = resolve(value);
      index++;
    } else if (option === "--workspace" && value) {
      workspaceDirectory = resolve(value);
      index++;
    } else if (option === "--allow-files" && value && !value.startsWith("--")) {
      if (!validGrantDirectory(value))
        throw new Error("--allow-files must be a relative workspace directory");
      grantDirectory = value;
      index++;
    } else if (option === "--allow-file-writes" && value && !value.startsWith("--")) {
      if (!validGrantDirectory(value))
        throw new Error("--allow-file-writes must be a relative workspace directory");
      writeDirectory = value;
      index++;
    } else if (option === "--allow-command" && value && !value.startsWith("--")) {
      if (!isAbsolute(value) || value.includes("\0"))
        throw new Error("--allow-command must be an absolute executable path");
      commandExecutables.push(realpathSync(value));
      index++;
    } else if (option === "--command-approval" && value && !value.startsWith("--")) {
      if (value !== "always-ask" && value !== "auto-approve" && value !== "approve-all")
        throw new Error("--command-approval must be always-ask, auto-approve, or approve-all");
      commandMode = value;
      index++;
    } else if (option === "--command-reviewer-provider" && value && !value.startsWith("--")) {
      if (
        value !== "anthropic-messages" &&
        value !== "google-generate-content" &&
        value !== "openai-responses"
      ) {
        throw new Error("--command-reviewer-provider is unsupported");
      }
      reviewerProvider = value;
      index++;
    } else if (option === "--command-reviewer-model" && value && !value.startsWith("--")) {
      reviewerModel = value;
      index++;
    } else if (option === "--command-reviewer-credential" && value && !value.startsWith("--")) {
      reviewerCredential = value;
      index++;
    } else if (option === "--command-reviewer-maximum-risk" && value && !value.startsWith("--")) {
      if (value !== "low" && value !== "moderate" && value !== "high" && value !== "critical")
        throw new Error("--command-reviewer-maximum-risk is unsupported");
      reviewMaximumRisk = value;
      index++;
    } else if (option === "--socket-path" && value) {
      socketPath = resolve(value);
      index++;
    } else if (option === "--user-credential" && value) {
      userCredentialPath = resolve(value);
      index++;
    } else if (option === "--fixture-provider") {
      fixtureProvider = true;
    } else {
      throw new Error(
        "usage: node dist/apps/tui/src/main.js --state-directory <pre-created-private-dir> [--ui full|minimal] [--submit-key enter|control-enter] [--composer-max-rows <positive-integer>] [--search-key <shortcut>] [--stop-continue-key <shortcut>] [--workspace <dir>] [--allow-files <relative-dir>] [--allow-file-writes <relative-dir>] [--allow-command <absolute-executable>] [--command-approval always-ask|auto-approve|approve-all] [--command-reviewer-provider <provider> --command-reviewer-model <model> --command-reviewer-credential <reference> [--command-reviewer-maximum-risk low|moderate|high|critical]] [--fixture-provider] OR --socket-path <runtime.sock> --user-credential <runtime-user.token> [--ui full|minimal] [--submit-key enter|control-enter] [--composer-max-rows <positive-integer>] [--search-key <shortcut>] [--stop-continue-key <shortcut>]",
      );
    }
  }
  workspaceKeymap({
    ...(stopContinueKey === undefined ? {} : { stopContinueKey }),
    ...(searchKey === undefined ? {} : { searchKey }),
  });
  if (socketPath || userCredentialPath) {
    if (
      !socketPath ||
      !userCredentialPath ||
      stateDirectory ||
      grantDirectory ||
      writeDirectory ||
      commandExecutables.length > 0 ||
      commandMode !== undefined ||
      reviewerProvider !== undefined ||
      reviewerModel !== undefined ||
      reviewerCredential !== undefined ||
      reviewMaximumRisk !== undefined ||
      fixtureProvider
    )
      throw new Error(
        "attach mode requires both socket and user credential paths, without runtime options",
      );
    return {
      presentation,
      ...(submitKey === undefined ? {} : { submitKey }),
      ...(stopContinueKey === undefined ? {} : { stopContinueKey }),
      ...(searchKey === undefined ? {} : { searchKey }),
      ...(composerHeight === undefined ? {} : { composerHeight }),
      runtime: { socketPath, userCredentialPath },
      fixtureProvider: false,
    };
  }
  if (!stateDirectory)
    throw new Error(
      "--state-directory is required; create it with mode 0700 outside the workspace",
    );
  const grants = [
    ...(grantDirectory === undefined
      ? []
      : [
          {
            id: "user-selected-workspace-files",
            directory: grantDirectory,
            operations: ["read", "edit"] as const,
          },
        ]),
    ...(writeDirectory === undefined
      ? []
      : [
          {
            id: "user-selected-file-writes",
            directory: writeDirectory,
            operations: ["write"] as const,
          },
        ]),
  ];
  const anyReviewerSetting =
    reviewerProvider !== undefined ||
    reviewerModel !== undefined ||
    reviewerCredential !== undefined;
  if (
    anyReviewerSetting &&
    (!reviewerProvider ||
      !reviewerModel ||
      !reviewerCredential ||
      reviewerModel.includes("\0") ||
      reviewerCredential.includes("\0"))
  ) {
    throw new Error(
      "command reviewer configuration requires provider, model, and credential reference",
    );
  }
  const commandPolicy: RuntimeCommandPolicy | undefined =
    commandExecutables.length === 0 &&
    commandMode === undefined &&
    !anyReviewerSetting &&
    reviewMaximumRisk === undefined
      ? undefined
      : {
          grants: commandExecutables.map((executable, index) => ({
            id: `command-${index + 1}`,
            executable,
            directory: ".",
          })),
          approval: {
            ...(commandMode === undefined ? {} : { mode: commandMode }),
            ...(anyReviewerSetting
              ? {
                  reviewer: {
                    backend: "chat-judge" as const,
                    providerReference:
                      reviewerProvider as CommandReviewerSelection["providerReference"],
                    credentialReference: reviewerCredential as string,
                    modelReference: reviewerModel as string,
                  },
                }
              : {}),
            ...(reviewMaximumRisk === undefined && !anyReviewerSetting
              ? {}
              : { criteria: { maximumRisk: reviewMaximumRisk ?? "moderate" } }),
          },
        };
  return {
    presentation,
    ...(submitKey === undefined ? {} : { submitKey }),
    ...(stopContinueKey === undefined ? {} : { stopContinueKey }),
    ...(searchKey === undefined ? {} : { searchKey }),
    ...(composerHeight === undefined ? {} : { composerHeight }),
    runtime: {
      stateDirectory,
      workspaceDirectory,
      ...(grants.length === 0 ? {} : { grants }),
      ...(commandPolicy === undefined ? {} : { commandPolicy }),
    },
    fixtureProvider,
  };
}

/** Launches compiled SyTUI UI against the runtime over its authenticated private socket. */
export async function runPrivateNativeApplication(
  options: PrivateNativeApplicationOptions,
): Promise<unknown> {
  const presentationMode = options.presentation ?? "full";
  if (presentationMode === "minimal") await prepareMinimalPresentation();
  else await prepareFullPresentation();
  const presentation = selectPresentation(presentationMode);
  let runtime: PrivateRuntimeApplication | undefined;
  let socketPath: string;
  let userCredentialPath: string;
  if (options.attach) {
    socketPath = options.attach.socketPath;
    userCredentialPath = options.attach.userCredentialPath;
  } else {
    if (!options.stateDirectory || !options.workspaceDirectory)
      throw new Error("private native app needs a state directory and workspace");
    // Attached clients must not load a second copy of the headless runtime.
    const { startPrivateRuntimeApplication } =
      await import("../../../packages/runtime/src/main.ts");
    runtime = await startPrivateRuntimeApplication({
      stateDirectory: options.stateDirectory,
      workspaceDirectory: options.workspaceDirectory,
      ...(options.provider === undefined ? {} : { provider: options.provider }),
      ...(options.grants === undefined ? {} : { grants: options.grants }),
      ...(options.commandPolicy === undefined ? {} : { commandPolicy: options.commandPolicy }),
    });
    socketPath = runtime.socketPath;
    userCredentialPath = runtime.credentialPaths.user;
  }
  let clientConnection: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
  let approvalConnection: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
  let approvalPeer: ReturnType<typeof createRemoteProfilePeer> | undefined;
  let workspace: PrivateNativeWorkspace | undefined;
  let disposeOnboarding: (() => void) | undefined;
  let unsubscribe: (() => void) | undefined;
  let unsubscribeClientDisconnect: (() => void) | undefined;
  let unsubscribeApprovalDisconnect: (() => void) | undefined;
  let transportAvailable = true;
  const pendingRequests = new Set<Promise<Uint8Array>>();
  const pendingApprovalDecisions = new Set<Promise<Uint8Array>>();
  const pendingSubmissions = new Map<string, () => void>();
  const ownedApprovalIds = new Set<string>();
  const approvalNotifications = createApprovalNotificationSignal();
  const commandApprovalNotifications = createCommandApprovalNotificationSignal();
  let result: unknown;
  let runFailure: unknown;
  let runFailed = false;
  let quitChoice: QuitChoice = null;
  let disposeExitDialog: (() => void) | undefined;
  const hostServices: HostServicesState = {};
  const markDisconnected = (): void => {
    if (!transportAvailable) return;
    transportAvailable = false;
    for (const settle of pendingSubmissions.values()) settle();
    workspace?.disconnect();
  };
  try {
    clientConnection = await connectPrivateLocalService({
      socketPath,
      credentialPath: userCredentialPath,
    });
    unsubscribeClientDisconnect = clientConnection.onDisconnect?.(markDisconnected) ?? (() => {});
    approvalConnection = await connectPrivateLocalService({
      socketPath,
      credentialPath: userCredentialPath,
    });
    unsubscribeApprovalDisconnect =
      approvalConnection.onDisconnect?.(markDisconnected) ?? (() => {});
    const trackedClientConnection = trackPrivateRequests(
      clientConnection,
      pendingRequests,
      undefined,
      () => transportAvailable,
    );
    const trackedApprovalConnection = trackPrivateRequests(
      approvalConnection,
      pendingRequests,
      pendingApprovalDecisions,
      () => transportAvailable,
    );
    const profilePeer = createRemoteProfilePeer(trackedClientConnection);
    const commandPeer = createRemoteProfilePeer(trackedApprovalConnection);
    approvalPeer = commandPeer;
    const initial = await profilePeer.openWorkspace();
    if (initial.runtime.selectionRevision !== undefined)
      await profilePeer.loadDraft(initial.runtime.profile.id);
    const initialCommandState = await commandPeer.getCommandState();
    let resyncing = false;
    let commandResyncing = false;
    let pendingResync: string | undefined;
    const requestResync = (reason: string): void => {
      if (!transportAvailable) return;
      if (resyncing) {
        pendingResync = reason;
        return;
      }
      resyncing = true;
      void profilePeer
        .openWorkspace()
        .then(
          (snapshot) => {
            workspace?.updateSnapshot(
              snapshot.runtime,
              snapshot.snapshotFrame,
              snapshot.pendingApproval,
              snapshot.activeStop,
              snapshot.nextDestination,
            );
            return null;
          },
          () => {
            process.stderr.write(`private runtime resynchronization failed: ${reason}\n`);
            return null;
          },
        )
        .finally(() => {
          resyncing = false;
          if (pendingResync !== undefined) {
            const nextReason = pendingResync;
            pendingResync = undefined;
            requestResync(nextReason);
          }
        });
    };
    const hostedPluginIndex = options.stateDirectory
      ? createDefaultHostedIndexClient(options.stateDirectory)
      : undefined;
    const hostCommands = [
      { id: "host.quit", label: "Quit", navigate: () => void exitDialog.requestQuit() },
      {
        id: "host.quit.settings",
        label: "Quit settings",
        navigate: () => void exitDialog.actions["host.quit.settings"]?.(),
      },
    ];
    workspace = createClientWorkspace({
      pluginClient: createPluginClient(trackedClientConnection, portableContributionMode, [
        "table",
      ]),
      initialSnapshotFrame: initial.snapshotFrame,
      initialSnapshot: initial.runtime,
      requestFocus: (nodeId) => hostServices.requestFocus?.(nodeId),
      copyResult: async (text) =>
        hostServices.clipboard === undefined
          ? "Clipboard unavailable; nothing copied."
          : clipboardWriteStatus(await hostServices.clipboard.write(text)),
      ...(options.submitKey === undefined ? {} : { submitKey: options.submitKey }),
      profilePeer,
      providerLabel: initial.providerLabel,
      ...(initial.nextDestination === undefined
        ? {}
        : { nextDestination: initial.nextDestination }),
      nextDestinationForProfile: (profileId) => profilePeer.getNextDestination(profileId),
      ...(initial.activeStop === undefined ? {} : { initialStopTarget: initial.activeStop }),
      initialCommandState,
      commandPeer: approvalPeer,
      // Stable identities: the palette re-checks an entry by its `navigate` reference.
      hostCommands: () => hostCommands,
      queuePeer: profilePeer,
      requestResync,
      requestCommandResync: (reason) => {
        if (commandResyncing || !transportAvailable) return;
        commandResyncing = true;
        void commandPeer
          .getCommandState()
          .then(
            (state) => {
              workspace?.updateCommandState(state, { reconciled: true });
              return null;
            },
            () => {
              process.stderr.write(`private runtime command resynchronization failed: ${reason}\n`);
              return null;
            },
          )
          .finally(() => {
            commandResyncing = false;
          });
      },
      sendFrame: (frame) => {
        let sequenceId: string;
        try {
          const request = parseRpcEnvelope(frame);
          if (request.kind !== "request" || request.method !== "client.session.submit")
            throw new Error("private runtime client received an invalid session submission");
          const requestParams = request.params;
          if (
            requestParams === undefined ||
            !isControlObject(requestParams) ||
            typeof requestParams["sequenceId"] !== "string" ||
            requestParams["sequenceId"].length === 0
          )
            throw new Error("private runtime client received an invalid session submission");
          sequenceId = requestParams["sequenceId"];
        } catch (error) {
          return Promise.reject(error);
        }
        // Queue admission ends the RPC, not the turn that may still need consent during quit.
        let resolveSubmission!: (frame: Uint8Array) => void;
        const submission = new Promise<Uint8Array>((accept) => {
          resolveSubmission = accept;
        });
        const settleSubmission = (): void => {
          pendingSubmissions.delete(sequenceId);
          pendingRequests.delete(submission);
          resolveSubmission(frame);
        };
        pendingSubmissions.set(sequenceId, settleSubmission);
        pendingRequests.add(submission);
        return trackedClientConnection
          .sendFrame(frame)
          .then((responseFrame) => {
            const response = parseRpcEnvelope(responseFrame);
            if (response.kind !== "response")
              throw new Error("private runtime omitted its response");
            if ("error" in response) throw new Error(response.error.message);
            if (!isControlObject(response.result))
              throw new Error("private runtime returned an invalid submission outcome");
            if (response.result["status"] === "reconciliation-required") {
              settleSubmission();
              return {
                status: "reconciliation-required" as const,
                sequenceId,
              };
            }
            if (response.result["status"] === "admitted")
              return { status: "admitted" as const, sequenceId };
            if (response.result["status"] === "conflict")
              throw new Error("private runtime rejected the request as a submission conflict");
            throw new Error("private runtime did not acknowledge the session submission");
          })
          .catch((error: unknown) => {
            settleSubmission();
            throw error;
          });
      },
      approvalPeer,
      mcpPeer: profilePeer,
      pluginPeer: profilePeer,
      ...(hostedPluginIndex ? { hostedPluginIndex } : {}),
      presentationMode,
      ...(options.stopContinueKey === undefined
        ? {}
        : { stopContinueKey: options.stopContinueKey }),
      ...(options.searchKey === undefined ? {} : { searchKey: options.searchKey }),
      ...(options.composerHeight === undefined ? {} : { composerHeight: options.composerHeight }),
      presentation,
      ...(initial.pendingApproval === undefined
        ? {}
        : { initialApproval: initial.pendingApproval }),
    });
    if (!transportAvailable) workspace.disconnect();
    else {
      unsubscribe = clientConnection.onFrame((frame) => {
        if (!transportAvailable) return;
        const envelope = parseRpcEnvelope(frame);
        if (
          envelope.kind === "notification" &&
          envelope.method === "runtime.session.event" &&
          envelope.params !== undefined &&
          isControlObject(envelope.params) &&
          typeof envelope.params["frame"] === "string"
        ) {
          const value = parseControlFrame(new TextEncoder().encode(envelope.params["frame"])).value;
          const event = isControlObject(value) ? value["event"] : undefined;
          if (event !== undefined && isControlObject(event)) {
            if (
              event["kind"] === "approval.waiting" &&
              typeof event["submissionId"] === "string" &&
              pendingSubmissions.has(event["submissionId"]) &&
              typeof event["approvalId"] === "string"
            ) {
              ownedApprovalIds.add(event["approvalId"]);
            }
            if (
              event["kind"] === "submission.removed" &&
              typeof event["submissionId"] === "string"
            ) {
              pendingSubmissions.get(event["submissionId"])?.();
            }
          }
        }
        const notice = approvalNotice(frame);
        if (notice && ownedApprovalIds.delete(notice.approvalId))
          approvalNotifications.notify(notice);
        const commandNotice = commandApprovalNotice(frame);
        if (commandNotice && ownedApprovalIds.delete(commandNotice.approvalId))
          commandApprovalNotifications.notify(commandNotice);
        workspace?.receiveNotification(frame);
        if (
          envelope.kind === "notification" &&
          envelope.method === "runtime.session.terminal" &&
          envelope.params !== undefined &&
          isControlObject(envelope.params) &&
          typeof envelope.params["submissionId"] === "string"
        ) {
          pendingSubmissions.get(envelope.params["submissionId"])?.();
          // Reuse journal readback so live tool results match a reopened workspace.
          requestResync("runtime-terminal-results");
        }
      });
    }
    if (initial.runtime.queue && profilePeer.followQueue) {
      workspace.updateQueue(await profilePeer.followQueue(initial.runtime.queue));
    }
    const baseWorkspace = workspace;
    let onboardingSwitch:
      | {
          onboarding: ReturnType<typeof createOnboarding>;
          workspace: typeof workspace;
        }
      | undefined;
    if (initial.onboarding) {
      const onboarding = createOnboarding({
        initial,
        peer: profilePeer,
        commandPeer,
        pluginPeer: profilePeer as PluginManagementPeer,
        importRoots: { project: options.workspaceDirectory ?? process.cwd() },
        onFinish: (snapshot) => {
          baseWorkspace.updateSnapshot(
            snapshot.runtime,
            snapshot.snapshotFrame,
            snapshot.pendingApproval,
            snapshot.activeStop,
            snapshot.nextDestination,
          );
          void commandPeer.getCommandState().then(
            (state) => baseWorkspace.updateCommandState(state),
            () => undefined,
          );
        },
      });
      onboardingSwitch = { onboarding, workspace: baseWorkspace };
      disposeOnboarding = () => onboarding.dispose();
    }
    const exitDialog = createExitDialog({
      actions: baseWorkspace.actions,
      peer: createExitPeer(trackedClientConnection),
      onQuit: (choice) => {
        quitChoice = choice;
      },
    });
    const liveActions = new LiveActionRegistry(exitDialog.actions);
    // The one React tree: the exit chrome around the onboarding or the workspace.
    const element = (
      <HostServices services={hostServices}>
        <ExitDialogShell exit={exitDialog}>
          {(viewport) =>
            onboardingSwitch ? (
              <OnboardingSwitch {...onboardingSwitch} viewport={viewport} />
            ) : (
              <baseWorkspace.Frame viewport={viewport} />
            )
          }
        </ExitDialogShell>
      </HostServices>
    );
    if (options.runUi) {
      // Without a terminal the root still has an application; nothing in it can exit or copy.
      const root = createRoot({ actionRegistry: liveActions, app: detachedApp });
      root.render(element);
      disposeExitDialog = () => {
        exitDialog.dispose();
        root.unmount();
      };
      result = await options.runUi(
        { ...baseWorkspace, source: root, actions: exitDialog.actions },
        runtime,
      );
    } else {
      disposeExitDialog = () => exitDialog.dispose();
      const requestQuit = () => {
        void exitDialog.requestQuit();
      };
      // run leaves process ownership to us; fatal cleanup must bypass the quit dialog.
      let fatalSignal: NodeJS.Signals | undefined;
      let fatalFailure: { cause: unknown } | undefined;
      let handle: SytuiHandle | undefined;
      const closeAfterFailure = (cause: unknown) => {
        fatalFailure ??= { cause };
        handle?.exit();
      };
      const fatalSignals = ["SIGQUIT", "SIGABRT", "SIGPIPE"] as const;
      const fatalListeners = fatalSignals.map((signal) => {
        const listener = () => {
          fatalSignal ??= signal;
          handle?.exit();
        };
        process.on(signal, listener);
        return { signal, listener };
      });
      process.on("uncaughtException", closeAfterFailure);
      process.on("unhandledRejection", closeAfterFailure);
      process.on("SIGINT", requestQuit);
      process.on("SIGTERM", requestQuit);
      process.on("SIGHUP", requestQuit);
      try {
        handle = run(element, {
          actions: liveActions,
          theme: sypiTheme(),
          keymap: baseWorkspace.keymap,
          // Development builds surface the cause of a render that keeps asking for its next frame.
          ...(process.env["SYPI_DEV"] === "1"
            ? {
                onRenderFeedbackLoop: ({ consecutiveFrames }) =>
                  process.emitWarning(
                    `SyPi render feedback loop: ${consecutiveFrames} consecutive frames invalidated their own source`,
                  ),
              }
            : {}),
          keymapOptions: { transportTimeoutMs: ESCAPE_TRANSPORT_TIMEOUT_MS },
          advanced: { interrupts: { enabled: false } },
          interactionOptions: {
            defaultFocusTarget: () => BigInt(baseWorkspace.defaultFocusNodeId()),
            onKey: (event) => {
              if (
                (event.key.toLowerCase() === "c" && event.modifiers.includes("ctrl")) ||
                event.key.toLowerCase() === "control-c"
              ) {
                requestQuit();
                return true;
              }
              return false;
            },
            onSignal: (event) => {
              if (event.signal === "interrupt" || event.signal === "terminate") requestQuit();
            },
          },
        });
        result = await handle.waitUntilExit();
      } finally {
        process.removeListener("SIGINT", requestQuit);
        process.removeListener("SIGTERM", requestQuit);
        process.removeListener("SIGHUP", requestQuit);
        for (const { signal, listener } of fatalListeners) process.removeListener(signal, listener);
        process.removeListener("uncaughtException", closeAfterFailure);
        process.removeListener("unhandledRejection", closeAfterFailure);
        if (fatalFailure) {
          const { cause } = fatalFailure;
          process.nextTick(() => {
            throw cause;
          });
        } else if (fatalSignal) process.kill(process.pid, fatalSignal);
      }
    }
  } catch (error) {
    runFailure = error;
    runFailed = true;
  }

  let drainFailure: unknown;
  const cleanupFailures: unknown[] = [];
  try {
    if (quitChoice !== "continue") {
      await Promise.all([
        settlePendingApprovalsBeforeQuit(
          approvalPeer,
          pendingRequests,
          pendingApprovalDecisions,
          approvalNotifications,
        ),
        settlePendingCommandApprovalsBeforeQuit(
          approvalPeer,
          pendingRequests,
          pendingApprovalDecisions,
          commandApprovalNotifications,
        ),
      ]);
    }
    unsubscribe?.();
    unsubscribeClientDisconnect?.();
    unsubscribeApprovalDisconnect?.();
    if (quitChoice !== "continue") {
      while (pendingRequests.size > 0) {
        await Promise.allSettled(pendingRequests);
      }
      if (runtime) {
        await runtime.waitForActiveDispatches();
        await runtime.close();
      }
    }
  } catch (error) {
    drainFailure = error;
  }
  try {
    disposeOnboarding?.();
    disposeExitDialog?.();
    workspace?.dispose();
  } catch (error) {
    cleanupFailures.push(error);
  }
  const connectionResults = await Promise.allSettled([
    clientConnection?.close(),
    approvalConnection?.close(),
  ]);
  for (const connectionResult of connectionResults) {
    if (connectionResult.status === "rejected") cleanupFailures.push(connectionResult.reason);
  }

  const extraFailures = [...(drainFailure === undefined ? [] : [drainFailure]), ...cleanupFailures];
  if (runFailed) {
    if (extraFailures.length === 0) throw runFailure;
    const summary = extraFailures
      .map((error) => (error instanceof Error ? error.message : String(error)))
      .join("; ");
    throw new Error(`private application and shutdown failed: ${summary}`, { cause: runFailure });
  }
  if (drainFailure !== undefined) {
    if (cleanupFailures.length === 0) throw drainFailure;
    const summary = cleanupFailures
      .map((error) => (error instanceof Error ? error.message : String(error)))
      .join("; ");
    throw new Error(`private app drain and connection cleanup failed: ${summary}`, {
      cause: drainFailure,
    });
  }
  if (cleanupFailures.length > 0) {
    const summary = cleanupFailures
      .map((error) => (error instanceof Error ? error.message : String(error)))
      .join("; ");
    throw new AggregateError(cleanupFailures, `private app connection cleanup failed: ${summary}`);
  }
  return result;
}

// A run that ended because the terminal host failed must not look like a normal quit.
function reportRunReceipt(receipt: unknown): void {
  if (
    receipt === null ||
    typeof receipt !== "object" ||
    Reflect.get(receipt, "outcome") !== "unavailable"
  )
    return;
  const error: unknown = Reflect.get(receipt, "error");
  const code = error !== null && typeof error === "object" ? Reflect.get(error, "code") : undefined;
  process.stderr.write(
    `SyPi terminal UI stopped unexpectedly (${String(code ?? "unavailable")})\n`,
  );
  process.exitCode = 1;
}

async function main(): Promise<void> {
  if (process.argv[2] === "import-history") {
    // History migration is not part of interactive startup.
    const { runHistoryImportCommand } =
      await import("../../../packages/runtime/src/migration/history/cli.ts");
    process.exitCode = await runHistoryImportCommand(process.argv.slice(3), (line) =>
      process.stdout.write(`${line}\n`),
    );
    return;
  }
  const parsed = parsePrivateNativeArguments(process.argv.slice(2));
  if ("socketPath" in parsed.runtime) {
    reportRunReceipt(
      await runPrivateNativeApplication({
        attach: parsed.runtime,
        presentation: parsed.presentation,
        ...(parsed.submitKey === undefined ? {} : { submitKey: parsed.submitKey }),
        ...(parsed.stopContinueKey === undefined
          ? {}
          : { stopContinueKey: parsed.stopContinueKey }),
        ...(parsed.searchKey === undefined ? {} : { searchKey: parsed.searchKey }),
        ...(parsed.composerHeight === undefined ? {} : { composerHeight: parsed.composerHeight }),
      }),
    );
    return;
  }
  const runtimeArgs = process.argv.slice(2);
  const attach = await (takeEarlyLaunch(
    parsed.runtime.stateDirectory,
    parsed.runtime.workspaceDirectory,
    runtimeArgs,
  ) ??
    attachOrStartRuntime(
      parsed.runtime.stateDirectory,
      parsed.runtime.workspaceDirectory,
      runtimeArgs,
    ));
  reportRunReceipt(
    await runPrivateNativeApplication({
      attach,
      presentation: parsed.presentation,
      ...(parsed.submitKey === undefined ? {} : { submitKey: parsed.submitKey }),
      ...(parsed.stopContinueKey === undefined ? {} : { stopContinueKey: parsed.stopContinueKey }),
      ...(parsed.searchKey === undefined ? {} : { searchKey: parsed.searchKey }),
      ...(parsed.composerHeight === undefined ? {} : { composerHeight: parsed.composerHeight }),
    }),
  );
}

function isMainModule(): boolean {
  const entryPath = process.argv[1];
  if (!entryPath) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entryPath)).href;
  } catch {
    return false;
  }
}

/** The command-line entry shared by `bin.ts` and direct execution of this module. */
export function runCommandLine(): void {
  silenceSqliteExperimentalWarning();
  void main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}

if (isMainModule()) runCommandLine();

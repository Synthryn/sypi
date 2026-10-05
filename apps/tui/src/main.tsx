#!/usr/bin/env node

import { runApp } from "sytui";
import { realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import type {
  ControlObject,
  ControlValue,
} from "../../../packages/protocol/src/session-contract.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import {
  loadPrivateFixtureProvider,
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
  type PrivateRuntimeProvider,
} from "../../../packages/runtime/src/main.ts";
import type { PrivateRuntimeApproval } from "../../../packages/runtime/src/service/application.ts";
import type { ManagedFileUserPolicy } from "../../../packages/runtime/src/tools/managed-files.ts";
import { createClientWorkspace } from "./app/client-app.tsx";
import {
  parsePresentationArguments,
  selectPresentation,
  type PresentationMode,
} from "./presentation/select.ts";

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
        isApprovalDecision = call.kind === "request" && call.method === "client.approval.decide";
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

export type PrivateNativeWorkspace = ReturnType<typeof createClientWorkspace>;

export interface PrivateNativeApplicationOptions {
  readonly stateDirectory?: string;
  readonly workspaceDirectory?: string;
  readonly provider?: PrivateRuntimeProvider;
  readonly grants?: ManagedFileUserPolicy["grants"];
  readonly attach?: { readonly socketPath: string; readonly userCredentialPath: string };
  readonly presentation?: PresentationMode;
  /** Used by the compiled native consumer test; production uses the public SyTUI runner. */
  readonly runUi?: (
    workspace: PrivateNativeWorkspace,
    runtime: PrivateRuntimeApplication | undefined,
  ) => Promise<unknown>;
}

interface ParsedApplicationCommand {
  readonly presentation: PresentationMode;
  readonly runtime:
    | {
        readonly stateDirectory: string;
        readonly workspaceDirectory: string;
        readonly grants?: ManagedFileUserPolicy["grants"];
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
  for (let index = 0; index < args.length; index++) {
    const option = args[index];
    const value = args[index + 1];
    if (option === "--ui") {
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
        "usage: node dist/apps/tui/src/main.js --state-directory <pre-created-private-dir> [--ui full|minimal] [--workspace <dir>] [--allow-files <relative-dir>] [--allow-file-writes <relative-dir>] [--fixture-provider] OR --socket-path <runtime.sock> --user-credential <runtime-user.token> [--ui full|minimal]",
      );
    }
  }
  if (socketPath || userCredentialPath) {
    if (
      !socketPath ||
      !userCredentialPath ||
      stateDirectory ||
      grantDirectory ||
      writeDirectory ||
      fixtureProvider
    )
      throw new Error(
        "attach mode requires both socket and user credential paths, without runtime options",
      );
    return { presentation, runtime: { socketPath, userCredentialPath }, fixtureProvider: false };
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
  return {
    presentation,
    runtime: {
      stateDirectory,
      workspaceDirectory,
      ...(grants.length === 0 ? {} : { grants }),
    },
    fixtureProvider,
  };
}

/** Launches compiled SyTUI UI against the runtime over its authenticated private socket. */
export async function runPrivateNativeApplication(
  options: PrivateNativeApplicationOptions,
): Promise<unknown> {
  const presentationMode = options.presentation ?? "full";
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
    runtime = await startPrivateRuntimeApplication({
      stateDirectory: options.stateDirectory,
      workspaceDirectory: options.workspaceDirectory,
      ...(options.provider === undefined ? {} : { provider: options.provider }),
      ...(options.grants === undefined ? {} : { grants: options.grants }),
    });
    socketPath = runtime.socketPath;
    userCredentialPath = runtime.credentialPaths.user;
  }
  let clientConnection: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
  let approvalConnection: Awaited<ReturnType<typeof connectPrivateLocalService>> | undefined;
  let approvalPeer: ReturnType<typeof createRemoteProfilePeer> | undefined;
  let workspace: PrivateNativeWorkspace | undefined;
  let unsubscribe: (() => void) | undefined;
  let unsubscribeClientDisconnect: (() => void) | undefined;
  let unsubscribeApprovalDisconnect: (() => void) | undefined;
  let transportAvailable = true;
  const pendingRequests = new Set<Promise<Uint8Array>>();
  const pendingApprovalDecisions = new Set<Promise<Uint8Array>>();
  const approvalNotifications = createApprovalNotificationSignal();
  let result: unknown;
  let runFailure: unknown;
  let runFailed = false;
  const markDisconnected = (): void => {
    if (!transportAvailable) return;
    transportAvailable = false;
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
    approvalPeer = createRemoteProfilePeer(trackedApprovalConnection);
    const initial = await profilePeer.openWorkspace();
    let resyncing = false;
    workspace = createClientWorkspace({
      initialSnapshotFrame: initial.snapshotFrame,
      initialSnapshot: initial.runtime,
      profilePeer,
      providerLabel: initial.providerLabel,
      ...(initial.nextDestination === undefined
        ? {}
        : { nextDestination: initial.nextDestination }),
      nextDestinationForProfile: (profileId) => profilePeer.getNextDestination(profileId),
      ...(initial.activeStop === undefined ? {} : { initialStopTarget: initial.activeStop }),
      requestResync: (reason) => {
        if (resyncing || !transportAvailable) return;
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
        return trackedClientConnection.sendFrame(frame).then((responseFrame) => {
          const response = parseRpcEnvelope(responseFrame);
          if (response.kind !== "response") throw new Error("private runtime omitted its response");
          if ("error" in response) throw new Error(response.error.message);
          if (!isControlObject(response.result))
            throw new Error("private runtime returned an invalid submission outcome");
          if (response.result["status"] === "reconciliation-required") {
            return {
              status: "reconciliation-required" as const,
              sequenceId,
            };
          }
          if (response.result["status"] === "admitted") return undefined;
          if (response.result["status"] === "conflict")
            throw new Error("private runtime rejected the request as a submission conflict");
          throw new Error("private runtime did not acknowledge the session submission");
        });
      },
      approvalPeer,
      presentationMode,
      presentation,
      ...(initial.pendingApproval === undefined
        ? {}
        : { initialApproval: initial.pendingApproval }),
    });
    if (!transportAvailable) workspace.disconnect();
    else {
      unsubscribe = clientConnection.onFrame((frame) => {
        if (!transportAvailable) return;
        const notice = approvalNotice(frame);
        if (notice) approvalNotifications.notify(notice);
        workspace?.receiveNotification(frame);
      });
    }
    result = options.runUi
      ? await options.runUi(workspace, runtime)
      : await runApp({ source: workspace.source, actions: workspace.actions });
  } catch (error) {
    runFailure = error;
    runFailed = true;
  }

  let drainFailure: unknown;
  const cleanupFailures: unknown[] = [];
  try {
    await settlePendingApprovalsBeforeQuit(
      approvalPeer,
      pendingRequests,
      pendingApprovalDecisions,
      approvalNotifications,
    );
    unsubscribe?.();
    unsubscribeClientDisconnect?.();
    unsubscribeApprovalDisconnect?.();
    while (pendingRequests.size > 0) {
      await Promise.allSettled(pendingRequests);
    }
    if (runtime) {
      await runtime.waitForActiveDispatches();
      await runtime.close();
    }
  } catch (error) {
    drainFailure = error;
  }
  try {
    workspace?.source.dispose();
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

async function main(): Promise<void> {
  const parsed = parsePrivateNativeArguments(process.argv.slice(2));
  if ("socketPath" in parsed.runtime) {
    await runPrivateNativeApplication({
      attach: parsed.runtime,
      presentation: parsed.presentation,
    });
    return;
  }
  const provider = parsed.fixtureProvider ? await loadPrivateFixtureProvider() : undefined;
  await runPrivateNativeApplication({
    stateDirectory: parsed.runtime.stateDirectory,
    workspaceDirectory: parsed.runtime.workspaceDirectory,
    presentation: parsed.presentation,
    ...(provider === undefined ? {} : { provider }),
    ...(parsed.runtime.grants === undefined ? {} : { grants: parsed.runtime.grants }),
  });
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

if (isMainModule()) {
  void main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}

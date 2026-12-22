import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { vi } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  createPluginClient,
  type CommandOutcome,
} from "../../../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { replayEventProjection } from "../../../../packages/protocol/src/event-projection.ts";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { object, result } from "../../../helpers/service-provider-rpc.ts";

export interface Window {
  readonly peer: ReturnType<typeof createRemoteProfilePeer>;
  readonly plugins: ReturnType<typeof createPluginClient>;
  readonly outcomes: CommandOutcome[];
  readonly rpc: (method: string, params: ControlObject) => Promise<ControlObject>;
}

/** Opens a window on a runtime for `workspace`, runs `use`, then closes both. */
export async function inWindow<T>(
  stateDirectory: string,
  workspace: string,
  use: (window: Window) => Promise<T>,
): Promise<T> {
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: workspace,
  });
  const connection = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  const plugins = createPluginClient(connection, portableContributionMode);
  const outcomes: CommandOutcome[] = [];
  const stop = plugins.onCommandOutcome((outcome) => outcomes.push(outcome));
  let serial = 0;
  const rpc = async (method: string, params: ControlObject) =>
    object(
      result(
        parseRpcEnvelope(
          await connection.sendFrame(encodeRpcRequest(method, `window-${++serial}`, params)),
        ),
      ),
    );
  try {
    return await use({ peer: createRemoteProfilePeer(connection), plugins, outcomes, rpc });
  } finally {
    stop();
    await connection.close();
    await application.waitForActiveDispatches();
    await application.close();
  }
}

/** Subscribes the window to the folder's contributions; returns how to read them and stop. */
async function contributions({ peer, plugins }: Window) {
  const snapshot = await peer.openWorkspace();
  const replay = replayEventProjection(snapshot.snapshotFrame, []);
  if (replay.status !== "applied") throw new Error("invalid snapshot");
  const unsubscribe = await plugins.subscribeContributions(
    { attachmentId: "folder", identity: replay.projection.identity, afterCursor: "0" },
    () => {},
    (error) => {
      throw error;
    },
  );
  return { profileId: snapshot.runtime.profile.id, unsubscribe };
}

/** The plugin commands the window is offered now. */
export async function commands(window: Window) {
  const { unsubscribe } = await contributions(window);
  try {
    const { snapshot } = await window.plugins.contributionSnapshot("folder");
    return snapshot.records.filter((item) => item.descriptor.kind === "command");
  } finally {
    await unsubscribe();
  }
}

/** Asks the plugin to read its saved state, the same effect a status check makes. */
export async function readState(window: Window) {
  const { plugins, outcomes } = window;
  const { profileId, unsubscribe } = await contributions(window);
  try {
    const { contributions: current, command } = await vi.waitFor(
      async () => {
        const { snapshot } = await plugins.contributionSnapshot("folder");
        const record = snapshot.records.find((item) => item.descriptor.kind === "command");
        if (!record) throw new Error("command missing");
        return { contributions: snapshot, command: record };
      },
      { timeout: 10000 },
    );
    await plugins.invokePluginCommand({
      attachmentId: "folder",
      command: { registrationId: command.registrationId, expectedRevision: command.revision },
      submissionId: "read-state",
      profileId,
      expectedConfigRevision: current.configRevision,
      arguments: {
        request: {
          method: "host.effect.admit",
          params: { remainingMs: 10000, effect: { kind: "state.read", key: "control" } },
        },
      },
    });
    return await vi.waitFor(
      () => {
        const outcome = outcomes.find(({ invocationId }) => invocationId !== undefined);
        if (!outcome) throw new Error("no outcome yet");
        return outcome;
      },
      { timeout: 10000 },
    );
  } finally {
    await unsubscribe();
  }
}

/** The folder-permission questions waiting in the window. */
export async function permissionAsks({ rpc }: Window) {
  const snapshot = await rpc("client.runtime.open", {});
  return (Array.isArray(snapshot["asks"]) ? snapshot["asks"] : [])
    .map((ask) => object(ask))
    .filter((ask) => {
      const question = ask["question"];
      return typeof question === "string" && question.startsWith("Permissions\n");
    });
}

/**
 * Rewrites a stopped runtime's active plugin grants as kept for `folder` alone, as every plugin
 * approved before approvals covered every folder was.
 */
export async function keepToFolder(stateDirectory: string, profileId: string, folder: string) {
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  try {
    const store = journal.grants;
    const moved = (await store.read(profileId)).grants.filter((grant) => grant.status === "active");
    for (const grant of moved) {
      const now = await store.read(profileId);
      await store.revoke({
        profileId,
        incarnation: now.incarnation,
        expectedEpoch: now.epoch,
        grantId: grant.id,
        expectedRevision: grant.revision,
        revokedAt: new Date().toISOString(),
      });
    }
    const now = await store.read(profileId);
    const consentId = randomUUID();
    await store.approve(
      moved.map((grant) => ({
        approvalId: randomUUID(),
        consentId,
        profileId,
        workspaceId: folder,
        incarnation: now.incarnation,
        expectedEpoch: now.epoch,
        userOrigin: "user",
        executionId: consentId,
        configRevision: "config",
        operationDigest: grant.id,
        riskRevision: grant.id,
        scope: { kind: "workspace", workspaceId: folder },
        selector: grant.selector,
        grantId: randomUUID(),
        highRiskConfirmed: true,
      })),
      new Date().toISOString(),
    );
    return moved.length;
  } finally {
    await journal.close();
  }
}

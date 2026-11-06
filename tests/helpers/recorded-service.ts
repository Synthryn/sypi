import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteProfilePeerWithTransfer,
} from "../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../packages/protocol/src/rpc-envelope.ts";
import type { EventHistoryIdentity } from "../../packages/protocol/src/event-contract.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import { openJournal, type PrivateJournal } from "../../packages/runtime/src/storage/journal.ts";

// Real sockets and persistence are intentional: these readers must enforce caller authority
// without launching provider work. Keep feature-specific records and expectations in each test.
export interface RecordedServiceFixture {
  readonly stateDirectory: string;
  readonly workspaceDirectory: string;
  readonly identity: EventHistoryIdentity;
  readonly peer: RemoteProfilePeerWithTransfer;
  readonly journal: PrivateJournal;
  readonly connect: (principal: "user" | "model" | "plugin") => Promise<PrivateLocalConnection>;
  readonly rpc: (connection: PrivateLocalConnection, params: ControlObject) => Promise<RpcEnvelope>;
  close(): Promise<void>;
}
export async function recordedServiceFixture(
  name: string,
  method: string,
): Promise<RecordedServiceFixture> {
  const root = mkdtempSync(join(realpathSync(tmpdir()), `sypi-${name}-`));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  let providerCalls = 0;
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: {
      kind: "generate-content",
      label: "Offline provider",
      credentialReference: "offline-account",
      modelReference: "offline-binding",
      selection: { accountId: "offline-account", apiKey: "dummy-key", model: "offline-model" },
      maxOutputTokens: 64,
      fetcher: async () => {
        providerCalls++;
        throw new Error("saved reads must not call provider");
      },
    },
  });
  const connections: PrivateLocalConnection[] = [];
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  let request = 0;
  async function connect(principal: "user" | "model" | "plugin") {
    const connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths[principal],
    });
    connections.push(connection);
    return connection;
  }
  const peer = createRemoteProfilePeer(await connect("user"));
  const workspace = await peer.openWorkspace();
  return {
    stateDirectory,
    workspaceDirectory,
    identity: workspace.runtime.projection.identity,
    peer,
    journal,
    connect,
    rpc: async (connection: PrivateLocalConnection, params: ControlObject) =>
      parseRpcEnvelope(
        await connection.sendFrame(encodeRpcRequest(method, `${name}-${++request}`, params)),
      ),
    async close() {
      // Background reads (the Sessions rail) may still be dispatching when a test body ends.
      await application.waitForActiveDispatches();
      await journal.close();
      for (const connection of connections) await connection.close();
      await application.close();
      rmSync(root, { recursive: true, force: true });
      assert.equal(providerCalls, 0, "saved reads must not call provider");
    },
  };
}

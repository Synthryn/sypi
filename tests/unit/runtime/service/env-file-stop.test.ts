import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { reply } from "../../../helpers/messages-reply.ts";
import { object } from "../../../helpers/service-provider-rpc.ts";

it("stopping a run closes its secret-file question", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-env-stop-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  writeFileSync(join(workspaceDirectory, ".env"), "TOKEN=abc\n");
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: {
      kind: "messages",
      label: "Offline",
      credentialReference: "credential",
      modelReference: "model",
      selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic" },
      maxOutputTokens: 32,
      fetcher: async () =>
        reply({ type: "tool_use", id: "call", name: "read", input: { path: ".env" } }),
    },
    grants: [{ id: "root", directory: ".", operations: ["read"] }],
  });
  const client = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
    clientInstanceId: "env-stop",
  });
  try {
    let id = 0;
    const rpc = async (method: string, params: ControlObject = {}) => {
      const answer = parseRpcEnvelope(
        await client.sendFrame(encodeRpcRequest(method, `stop-${++id}`, params)),
      );
      if (answer.kind !== "response" || "error" in answer) throw new Error(JSON.stringify(answer));
      return object(answer.result);
    };
    const opened = await rpc("client.runtime.open");
    await rpc("client.session.submit", {
      sequenceId: "one",
      payload: { text: "read it" },
      selectionRevision: opened["selectionRevision"],
    });
    const running = await eventually(async () => {
      const snapshot = await rpc("client.runtime.open");
      expect(snapshot["asks"]).toHaveLength(1);
      return snapshot;
    });
    const { status: _status, ...target } = object(running["activeStop"]);
    await rpc("client.session.stop", target);
    await eventually(async () => {
      const snapshot = await rpc("client.runtime.open");
      expect(snapshot["asks"]).toBeUndefined();
      expect(snapshot["activeStop"]).toBeUndefined();
    });
  } finally {
    await client.close();
    await application.stopActiveWork();
    await application.waitForActiveDispatches();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

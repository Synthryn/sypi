import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

function object(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("expected object");
  return value as ControlObject;
}
async function rpc(connection: PrivateLocalConnection, method: string, params: ControlObject) {
  const reply = parseRpcEnvelope(
    await connection.sendFrame(encodeRpcRequest(method, "tools-1", params)),
  );
  if (reply.kind !== "response" || "error" in reply) throw new Error(JSON.stringify(reply));
  return object(reply.result);
}

it("tool preview lists the built-in tools with their definition cost and no provider call", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-tool-preview-"));
  const stateDirectory = join(directory, "state");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(directory, "workspace"));
  let requests = 0;
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: join(directory, "workspace"),
    provider: {
      kind: "responses",
      label: "Preview control",
      credentialReference: "credential",
      modelReference: "model-reference",
      selection: { accountId: "account", apiKey: "synthetic-key", model: "model" },
      fetcher: () => {
        requests++;
        throw new Error("a tool preview must not call the provider");
      },
    },
  });
  const user = await connectPrivateLocalService({
    clientInstanceId: "private-user",
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  try {
    const profileId = object((await rpc(user, "client.runtime.open", {}))["profile"])["id"];
    if (typeof profileId !== "string") throw new Error("missing profile");
    const preview = await createRemoteProfilePeer(user).previewTools?.(profileId);
    const tools = preview?.["tools"];
    if (!Array.isArray(tools)) throw new Error("tool preview is not ready");
    const names = tools.map((tool) => object(tool)["name"]);
    expect(names).toEqual(expect.arrayContaining(["read", "edit", "command"]));
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.every((tool) => object(tool)["basis"] === "definition")).toBe(true);
    const command = object(tools.find((tool) => object(tool)["name"] === "command"));
    expect(Number(command["tokens"])).toBeGreaterThan(50);
    expect(requests).toBe(0);
  } finally {
    await user.close();
    await application.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 10_000);

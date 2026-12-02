import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";

const SECRET = "destination-token-0123456789";
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

it("a destination token is stored by the user only, never read back, and cleared on request", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-network-secret-")));
  mkdirSync(join(root, "workspace"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  const app = await startPrivateRuntimeApplication({
    stateDirectory: join(root, "state"),
    workspaceDirectory: join(root, "workspace"),
  });
  const connections = [];
  try {
    for (const principal of ["plugin", "model"] as const) {
      const connection = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths[principal],
      });
      connections.push(connection);
      for (const [method, params] of [
        ["client.network.credential.set", { reference: "git-api", value: SECRET, scheme: "token" }],
        ["client.network.credential.status", { reference: "git-api" }],
        ["client.network.credential.clear", { reference: "git-api" }],
      ] as const) {
        const reply = parseRpcEnvelope(
          await connection.sendFrame(encodeRpcRequest(method, method, params)),
        );
        expect(reply).toMatchObject({ error: { code: -32001 } });
      }
    }
    const user = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    connections.push(user);
    const peer = createRemoteProfilePeer(user);
    if (!peer.setNetworkCredential || !peer.networkCredentialStored || !peer.clearNetworkCredential)
      throw new Error("credential methods unavailable");
    expect(await peer.networkCredentialStored("git-api")).toBe(false);
    expect(await peer.setNetworkCredential("git-api", SECRET, "token")).toBe(true);
    expect(await peer.networkCredentialStored("git-api")).toBe(true);
    expect(await peer.networkCredentialStored("other")).toBe(false);
    expect(await peer.setNetworkCredential("git-api", SECRET, "plain")).toBe(true);
    await expect(peer.setNetworkCredential("git-api", SECRET, "digest" as never)).rejects.toThrow(
      "invalid network credential",
    );
    // Basic takes `user:token`: a bare token, an empty user or an empty token is refused.
    for (const bad of [SECRET, ":tok", "me@example.com:"])
      await expect(peer.setNetworkCredential("git-api", bad, "basic")).rejects.toThrow(
        "invalid network credential",
      );
    expect(await peer.setNetworkCredential("git-api", `me@example.com:${SECRET}`, "basic")).toBe(
      true,
    );
    await expect(peer.setNetworkCredential("git-api", "has space", "token")).rejects.toThrow(
      "invalid network credential",
    );
    expect(await peer.networkCredentialStored("git-api")).toBe(true);
    // Never listed or echoed: destinations carry only the reference.
    expect(JSON.stringify(await peer.listNetworkDestinations?.())).not.toContain(SECRET);
    expect(await peer.clearNetworkCredential("git-api")).toBe(false);
    expect(await peer.networkCredentialStored("git-api")).toBe(false);
  } finally {
    for (const connection of connections) await connection.close();
    await app.close();
    // The secret never lands in a plain-text file outside the credential store's own directory.
    const leaks = filesUnder(root).filter(
      (file) => !file.includes("/network/") && readFileSync(file).includes(SECRET),
    );
    expect(leaks).toEqual([]);
    rmSync(root, { recursive: true, force: true });
  }
});

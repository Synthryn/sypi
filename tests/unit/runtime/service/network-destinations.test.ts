import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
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

it("destination CRUD is private user-only and revisions revoke edits and deletions", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-destination-route-")));
  mkdirSync(join(root, "workspace"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  const app = await startPrivateRuntimeApplication({
    stateDirectory: join(root, "state"),
    workspaceDirectory: join(root, "workspace"),
  });
  const connections = [];
  try {
    const destination = {
      id: "alerts",
      url: "https://example.invalid/alerts",
      method: "POST" as const,
      credentialReference: "private-reference",
      allowPrivateAddresses: false,
      loopbackDevelopment: false,
    };
    for (const principal of ["plugin", "model"] as const) {
      const connection = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths[principal],
      });
      connections.push(connection);
      for (const [method, params] of [
        ["client.network.destinations.list", {}],
        ["client.network.destinations.set", { destination }],
        ["client.network.destinations.remove", { id: "alerts" }],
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
    const listDestinations = peer.listNetworkDestinations?.bind(peer);
    const setDestination = peer.setNetworkDestination?.bind(peer);
    const removeDestination = peer.removeNetworkDestination?.bind(peer);
    if (!listDestinations || !setDestination || !removeDestination)
      throw new Error("destination methods unavailable");
    expect(await listDestinations()).toEqual([]);
    const first = (await setDestination(destination))[0];
    expect(first).toMatchObject(destination);
    const second = (
      await setDestination({
        ...destination,
        url: "https://example.invalid/updated",
        method: "GET",
        credentialReference: null,
      })
    )[0];
    expect(second?.revision).not.toBe(first?.revision);
    expect(second?.method).toBe("GET");
    expect(await listDestinations()).toEqual([second]);
    expect(await removeDestination("alerts")).toEqual([]);
    await expect(
      setDestination({ ...destination, url: "https://user:secret@example.invalid/" }),
    ).rejects.toThrow("invalid destination");
    expect(await listDestinations()).toEqual([]);
  } finally {
    for (const connection of connections) await connection.close();
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

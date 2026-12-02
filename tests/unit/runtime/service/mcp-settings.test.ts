import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";

it("trusted MCP settings and credentials preserve authority persistence and explicit auth failures", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-rpc-"));
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  mkdirSync(join(root, "state"), { mode: 0o700 });
  let application: PrivateRuntimeApplication | undefined;
  const clients: PrivateLocalConnection[] = [];
  let requests = 0;
  const options = {
    stateDirectory: join(root, "state"),
    workspaceDirectory,
    provider: {
      label: "Synthetic",
      credentialReference: "credential-a",
      modelReference: "model-a",
      selection: { accountId: "account-a", apiKey: "synthetic-key", model: "model-a" },
      fetcher: async () => {
        requests++;
        throw new Error("settings must not request a provider");
      },
    },
  };
  try {
    application = await startPrivateRuntimeApplication(options);
    const connect = async (principal: "user" | "model" | "plugin") => {
      const currentApplication = application;
      if (!currentApplication) throw new Error("runtime application is unavailable");
      const client = await connectPrivateLocalService({
        socketPath: currentApplication.socketPath,
        credentialPath: currentApplication.credentialPaths[principal],
      });
      clients.push(client);
      return client;
    };
    const user = await connect("user");
    const peer = createRemoteProfilePeer(user);
    const created = await peer.createProfile("MCP settings profile");
    if (created.status !== "created") throw new Error("profile creation failed");
    const profileId = created.profile.id;
    const server = {
      id: "server-a",
      name: "Inert server",
      enabled: true,
      transport: { kind: "stdio" as const, command: "/not-an-executable", argv: [] },
    };
    expect(await peer.getMcpSettings(profileId)).toEqual({ revision: 0, servers: {} });
    expect(await peer.setMcpSettings(profileId, "global", 0, server)).toEqual({
      status: "updated",
      revision: 1,
    });
    expect(
      await peer.setMcpSettings(profileId, "profile", 1, {
        ...server,
        enabled: false,
        transport: { kind: "remote", url: "https://example.invalid/mcp" },
      }),
    ).toEqual({ status: "updated", revision: 2 });
    const captured = await peer.getMcpSettings(profileId);
    expect(captured.servers[server.id]).toMatchObject({
      source: "profile",
      definition: { enabled: false },
    });
    const token = "synthetic-private-mcp-bearer";
    expect(await peer.getMcpCredentialStatus(profileId, server.id)).toBe(false);
    await peer.setMcpBearerToken(profileId, server.id, token, "https://example.invalid");
    expect(await peer.getMcpCredentialStatus(profileId, server.id)).toBe(true);
    const statusReply = parseRpcEnvelope(
      await user.sendFrame(
        encodeRpcRequest("client.mcp.credential.status", "credential-status", {
          profileId,
          serverId: server.id,
        }),
      ),
    );
    expect(
      statusReply.kind === "response" && "result" in statusReply ? statusReply.result : undefined,
    ).toEqual({ stored: true });
    expect(JSON.stringify(await peer.getMcpSettings(profileId))).not.toContain(token);
    expect(JSON.stringify(await peer.exportProfile(profileId))).not.toContain(token);
    expect(await peer.setMcpSettings(profileId, "global", 0, server)).toEqual({
      status: "conflict",
      revision: 2,
    });
    for (const principal of ["model", "plugin"] as const) {
      const client = await connect(principal);
      for (const method of ["get", "set", "clear"]) {
        const denied = parseRpcEnvelope(
          await client.sendFrame(
            encodeRpcRequest(`client.mcp.settings.${method}`, `${principal}-${method}`, {
              profileId,
            }),
          ),
        );
        expect(
          denied.kind === "response" && "error" in denied ? denied.error.code : undefined,
        ).toBe(-32001);
      }
      for (const method of ["set", "clear", "status"]) {
        const denied = parseRpcEnvelope(
          await client.sendFrame(
            encodeRpcRequest(
              `client.mcp.credential.${method}`,
              `${principal}-credential-${method}`,
              { profileId, serverId: server.id, token: "attacker-token" },
            ),
          ),
        );
        expect(
          denied.kind === "response" && "error" in denied ? denied.error.code : undefined,
        ).toBe(-32001);
      }
    }
    await expect(
      peer.setMcpSettings(profileId, "global", 2, {
        ...server,
        transport: { kind: "remote", url: "https://user:password@example.invalid/" },
      }),
    ).rejects.toThrow("private runtime request failed without changing caller authority");
    const invalid = parseRpcEnvelope(
      await user.sendFrame(
        encodeRpcRequest("client.mcp.settings.set", "invalid", {
          profileId,
          scope: "global",
          expectedRevision: 2,
          server: { ...server, auth: {} },
        }),
      ),
    );
    expect(invalid.kind === "response" && "error" in invalid).toBe(true);
    for (const client of clients.splice(0)) await client.close();
    await application.close();
    application = await startPrivateRuntimeApplication(options);
    const reopened = createRemoteProfilePeer(await connect("user"));
    expect(await reopened.getMcpSettings(profileId)).toEqual(captured);
    expect(await reopened.getMcpCredentialStatus(profileId, server.id)).toBe(true);
    await reopened.clearMcpCredential(profileId, server.id);
    expect(await reopened.getMcpCredentialStatus(profileId, server.id)).toBe(false);
    expect(await reopened.clearMcpSettings(profileId, "profile", 2, server.id)).toEqual({
      status: "updated",
      revision: 3,
    });
    await reopened.deleteProfile(profileId);
    await expect(reopened.getMcpSettings(profileId)).rejects.toThrow("profile is unavailable");
    await expect(reopened.setMcpSettings(profileId, "profile", 3, server)).rejects.toThrow(
      "profile is unavailable",
    );
    const replacement = await reopened.createProfile("MCP settings profile");
    if (replacement.status !== "created") throw new Error("replacement creation failed");
    expect(replacement.profile.id).not.toBe(profileId);
    expect((await reopened.getMcpSettings(replacement.profile.id)).servers[server.id]?.source).toBe(
      "global",
    );
    expect(captured.servers[server.id]?.source).toBe("profile");
    const authHeaders: (string | undefined)[] = [];
    const remote = createServer((request, response) => {
      authHeaders.push(request.headers.authorization);
      response.writeHead(401).end();
    });
    remote.listen(0, "127.0.0.1");
    await once(remote, "listening");
    try {
      const address = remote.address();
      if (!address || typeof address === "string") throw new Error("missing auth fixture port");
      await reopened.setMcpSettings(replacement.profile.id, "profile", 3, {
        ...server,
        transport: { kind: "remote", url: "https://origin-a.invalid/mcp" },
      });
      const entrySettings = await reopened.getMcpSettings(replacement.profile.id);
      const entryTransport = entrySettings.servers[server.id]?.definition.transport;
      if (entryTransport?.kind !== "remote") throw new Error("expected remote entry");
      const displayedOrigin = new URL(entryTransport.url).origin;
      const destination = `http://127.0.0.1:${address.port}/mcp`;
      await reopened.setMcpSettings(replacement.profile.id, "profile", entrySettings.revision, {
        ...server,
        transport: { kind: "remote", url: destination },
      });
      await expect(
        reopened.setMcpBearerToken(replacement.profile.id, server.id, token, displayedOrigin),
      ).rejects.toThrow("MCP server origin changed; refresh before setting a token");
      expect(await reopened.getMcpCredentialStatus(replacement.profile.id, server.id)).toBe(false);
      expect(authHeaders).toEqual([]);
      await expect(reopened.connectMcpServer(replacement.profile.id, server.id)).rejects.toThrow(
        "MCP HTTP authentication failed (401)",
      );
      expect(authHeaders).toEqual([undefined]);
      await reopened.setMcpBearerToken(
        replacement.profile.id,
        server.id,
        token,
        new URL(destination).origin,
      );
      expect(authHeaders).toEqual([undefined]);
      await expect(reopened.connectMcpServer(replacement.profile.id, server.id)).rejects.toThrow(
        "MCP HTTP authentication failed (401)",
      );
      expect(authHeaders).toEqual([undefined, "Bearer " + token]);
      expect(JSON.stringify(await reopened.exportProfile(replacement.profile.id))).not.toContain(
        token,
      );
    } finally {
      remote.closeAllConnections();
      await new Promise<void>((resolve) => remote.close(() => resolve()));
    }
    expect(
      readdirSync(options.stateDirectory, { recursive: true, encoding: "utf8" }).length,
    ).toBeGreaterThan(0);
    for (const path of readdirSync(options.stateDirectory, { recursive: true, encoding: "utf8" })) {
      const file = join(options.stateDirectory, path);
      if (!statSync(file).isFile() || file.endsWith(join("mcp", "auth", "auth.json"))) continue;
      expect(readFileSync(file).includes(Buffer.from(token))).toBe(false);
    }
    const malformedPeer = createRemoteProfilePeer({
      async sendFrame(frame) {
        const request = parseRpcEnvelope(frame);
        if (request.kind !== "request") throw new Error("expected request");
        return encodeRpcResponse(request.id, { result: { revision: -1, servers: {} } });
      },
      onFrame: () => () => undefined,
      close: async () => undefined,
    });
    await expect(malformedPeer.getMcpSettings(profileId)).rejects.toThrow("invalid MCP settings");
    await expect(malformedPeer.getMcpCredentialStatus(profileId, server.id)).rejects.toThrow(
      "invalid MCP credential status",
    );
    expect(Object.isFrozen(captured.servers[server.id]?.definition.transport)).toBe(true);
    expect(requests).toBe(0);
  } finally {
    for (const client of clients) await client.close();
    await application?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("MCP settings clients preserve strictly validated discovery preferences", async () => {
  const definition = {
    id: "peer",
    name: "Discovery peer",
    enabled: true,
    transport: { kind: "stdio", command: "/fixture", argv: [] },
    discovery: { strategy: "pinned", tools: ["lookup"] },
  };
  const peer = createRemoteProfilePeer({
    async sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      if (request.kind !== "request") throw new Error("expected request");
      return encodeRpcResponse(request.id, {
        result: { revision: 1, servers: { peer: { definition, source: "profile" } } },
      });
    },
    onFrame: () => () => undefined,
    close: async () => undefined,
  });
  const pinned = await peer.getMcpSettings("profile");
  expect(pinned.servers["peer"]?.definition.discovery).toEqual({
    strategy: "pinned",
    tools: ["lookup"],
  });
  expect(Object.isFrozen(pinned.servers["peer"]?.definition.discovery)).toBe(true);
  definition.discovery = { strategy: "on-demand", tools: [] };
  await expect(peer.getMcpSettings("profile")).rejects.toThrow("unsupported MCP settings field");
  definition.discovery = { strategy: "pinned", tools: ["lookup", "lookup"] };
  await expect(peer.getMcpSettings("profile")).rejects.toThrow("duplicate MCP pinned tool");
});

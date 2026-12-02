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
import { startFakeOAuth } from "../mcp/oauth-fixture.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";

it("signs in to a remote MCP server over the private peer, renews nothing for others, and signs out with revocation", async () => {
  const fake = await startFakeOAuth();
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-oauth-rpc-"));
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  mkdirSync(join(root, "state"), { mode: 0o700 });
  let application: PrivateRuntimeApplication | undefined;
  const clients: PrivateLocalConnection[] = [];
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory: join(root, "state"),
      workspaceDirectory,
      provider: {
        label: "Synthetic",
        credentialReference: "credential-a",
        modelReference: "model-a",
        selection: { accountId: "account-a", apiKey: "synthetic-key", model: "model-a" },
        fetcher: () => Promise.reject(new Error("sign-in must not request a provider")),
      },
    });
    const connect = async (principal: "user" | "model" | "plugin") => {
      const client = await connectPrivateLocalService({
        socketPath: application?.socketPath ?? "",
        credentialPath: application?.credentialPaths[principal] ?? "",
      });
      clients.push(client);
      return client;
    };
    const user = await connect("user");
    const peer = createRemoteProfilePeer(user);
    const created = await peer.createProfile("OAuth profile");
    if (created.status !== "created") throw new Error("profile creation failed");
    const profileId = created.profile.id;
    await peer.setMcpSettings(profileId, "global", 0, {
      id: "docs",
      name: "Docs",
      enabled: true,
      transport: { kind: "remote", url: fake.mcpUrl },
    });
    expect(await peer.getMcpOAuthStatus(profileId, "docs")).toEqual({ state: "none" });

    const challenge = await peer.beginMcpOAuth(profileId, "docs");
    expect(challenge).toMatchObject({ authorizationOrigin: fake.origin, scope: "read write" });
    const redirected = await fetch(challenge.url, { redirect: "manual" });
    const callback = redirected.headers.get("location") ?? "";
    // No local browser: the redirect address is pasted instead of reaching the loopback port.
    const view = await peer.completeMcpOAuth(profileId, "docs", callback);
    expect(view).toMatchObject({ state: "signed-in", account: "ada@example.com" });
    expect(await peer.getMcpCredentialStatus(profileId, "docs")).toBe(true);
    expect(JSON.stringify(await peer.getMcpSettings(profileId))).not.toContain("access_token");

    for (const principal of ["model", "plugin"] as const) {
      const other = await connect(principal);
      for (const method of ["begin", "complete", "status", "cancel", "signout"]) {
        const denied = parseRpcEnvelope(
          await other.sendFrame(
            encodeRpcRequest(`client.mcp.oauth.${method}`, `${principal}-${method}`, {
              profileId,
              serverId: "docs",
              pasted: "x",
            }),
          ),
        );
        expect(
          denied.kind === "response" && "error" in denied ? denied.error.code : undefined,
        ).toBe(-32001);
      }
    }

    await peer.clearMcpCredential(profileId, "docs");
    expect(fake.revocations.map((form) => form.get("token_type_hint"))).toEqual([
      "refresh_token",
      "access_token",
    ]);
    expect(await peer.getMcpOAuthStatus(profileId, "docs")).toEqual({ state: "none" });
    expect(await peer.getMcpCredentialStatus(profileId, "docs")).toBe(false);

    await peer.beginMcpOAuth(profileId, "docs");
    expect((await peer.getMcpOAuthStatus(profileId, "docs")).pending).toEqual({
      phase: "waiting",
    });
    expect((await peer.cancelMcpOAuth(profileId, "docs")).pending).toBeUndefined();
    await expect(peer.completeMcpOAuth(profileId, "docs", "late")).rejects.toThrow("expired");
  } finally {
    for (const client of clients.splice(0)) await client.close();
    await application?.close();
    await fake.close();
    rmSync(root, { recursive: true, force: true });
  }
});

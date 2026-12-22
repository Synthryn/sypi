import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { executionFrom } from "../../../helpers/service-provider-rpc.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

const files = (directory: string): string[] =>
  readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));

const server = (headers: readonly string[], extra: Record<string, unknown> = {}) => ({
  id: "hosted",
  name: "Hosted",
  enabled: true,
  transport: { kind: "remote" as const, url: "https://mcp.example.test/mcp", headers },
  ...extra,
});
it("a remote MCP server's header values stay in the vault, and follow the declared names", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-headers-"));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: {
      label: "Synthetic",
      credentialReference: "credential",
      modelReference: "model",
      selection: { accountId: "account", apiKey: "synthetic-key", model: "model" },
      fetcher: () => Promise.reject(new Error("MCP settings must not request a provider")),
    },
  });
  const user = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  let sequence = 0;
  const rpc = async (method: string, params: ControlObject) => {
    const reply = parseRpcEnvelope(
      await user.sendFrame(encodeRpcRequest(method, `hdr-${++sequence}`, params)),
    );
    if (reply.kind !== "response" || "error" in reply) throw new Error(`refused: ${method}`);
    return reply.result as ControlObject;
  };
  try {
    const peer = createRemoteProfilePeer(user);
    const profileId = executionFrom(await rpc("client.runtime.open", {}))["profileId"] as string;
    await peer.setMcpSettings(
      profileId,
      "profile",
      0,
      server(["X-Api-Key", "X-Team"], { timeoutSeconds: 30, tools: { exclude: ["drop"] } }),
    );
    const saved = (await peer.getMcpSettings(profileId)).servers["hosted"]?.definition;
    expect(saved).toMatchObject({
      timeoutSeconds: 30,
      tools: { exclude: ["drop"] },
      transport: { headers: ["X-Api-Key", "X-Team"] },
    });
    // Only declared names take a value; a transport-owned name cannot be declared at all.
    await expect(peer.setMcpHeaderValue(profileId, "hosted", "X-Other", "x")).rejects.toThrow(
      Error,
    );
    await expect(
      peer.setMcpSettings(profileId, "profile", 1, server(["Authorization"])),
    ).rejects.toThrow(Error);
    expect(await peer.getMcpHeaderStatus(profileId, "hosted", "X-Api-Key")).toBe(false);
    await peer.setMcpHeaderValue(profileId, "hosted", "X-Api-Key", "hdr-s3cr3t-value");
    await peer.setMcpHeaderValue(profileId, "hosted", "X-Team", "blue-team");
    expect(await peer.getMcpHeaderStatus(profileId, "hosted", "X-Api-Key")).toBe(true);
    // A header value is not a bearer token.
    expect(await peer.getMcpCredentialStatus(profileId, "hosted")).toBe(false);

    const holding = files(stateDirectory).filter((file) =>
      readFileSync(file).includes("hdr-s3cr3t-value"),
    );
    expect(holding.map((file) => file.slice(stateDirectory.length))).toEqual([
      "/mcp/auth/auth.json",
    ]);

    // An edit that stops declaring a header discards its value; the others stay.
    await peer.setMcpSettings(profileId, "profile", 1, server(["X-Team"]));
    expect(await peer.getMcpHeaderStatus(profileId, "hosted", "X-Team")).toBe(true);
    await peer.setMcpSettings(profileId, "profile", 2, server(["X-Api-Key", "X-Team"]));
    expect(await peer.getMcpHeaderStatus(profileId, "hosted", "X-Api-Key")).toBe(false);

    await peer.clearMcpHeaderValue(profileId, "hosted", "X-Team");
    expect(await peer.getMcpHeaderStatus(profileId, "hosted", "X-Team")).toBe(false);
    // Removing the server takes its stored values with it.
    await peer.setMcpHeaderValue(profileId, "hosted", "X-Team", "again-value");
    await peer.clearMcpSettings(profileId, "profile", 3, "hosted");
    await peer.setMcpSettings(profileId, "profile", 4, server(["X-Team"]));
    expect(await peer.getMcpHeaderStatus(profileId, "hosted", "X-Team")).toBe(false);
  } finally {
    await user.close();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
